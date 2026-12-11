import {HumanMessage, type BaseMessage} from '@langchain/core/messages';
import {createMiddleware} from 'langchain';
import type {ResearchTaskContext} from '../../../shared/schemas/research-task-facts';
import {assembleResearchTaskContext} from './context/research-context-assembly';
import {isContextContract} from './context/context-contract';

/** Rebuild task data after checkpoint resume and compaction, before model invocation. */
export function createResearchTaskContextMiddleware(load: () => ResearchTaskContext | null | Promise<ResearchTaskContext | null>) {
  return createMiddleware({
    name: 'RocResearchTaskContextMiddleware',
    wrapModelCall: async (request, handler) => {
      const value = await load();
      const messages = request.messages.filter(message => !isResearchTaskData(message));
      if (value === null) return await handler(messages.length === request.messages.length ? request : {...request, messages});
      const taskContext = assembleResearchTaskContext(value);
      // Between tool rounds keep the same prefix while the current user turn and
      // verified ledger have not changed. Never insert inside an assistant/tool group.
      const anchor = messages.findLastIndex(message => HumanMessage.isInstance(message) && !isContextContract(message));
      const offset = anchor === -1 ? messages.length : anchor + 1;
      const data = new HumanMessage({
        additional_kwargs: {rocResearchTaskData: true},
        content: JSON.stringify({researchTaskContext: taskContext, authority: 'research_data_only',
          instruction: '以当前账本核对历史摘要，保留约束、用户纠正和反证。按 entryId 查 references 中的来源。unavailableFacts 不支持新结论。'})
      });
      return await handler({...request, messages: [...messages.slice(0, offset), data, ...messages.slice(offset)]});
    }
  });
}

function isResearchTaskData(message: BaseMessage): boolean {
  return HumanMessage.isInstance(message) && message.additional_kwargs.rocResearchTaskData === true;
}
