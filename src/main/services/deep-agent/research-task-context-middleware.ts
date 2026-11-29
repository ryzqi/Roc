import {HumanMessage} from '@langchain/core/messages';
import {createMiddleware} from 'langchain';
import type {ResearchTaskContext} from '../../../shared/schemas/research-task-facts';
import {assembleResearchTaskContext} from './context/research-context-assembly';

/** Rebuild task data after checkpoint resume and compaction, before model invocation. */
export function createResearchTaskContextMiddleware(load: () => ResearchTaskContext | null | Promise<ResearchTaskContext | null>) {
  return createMiddleware({
    name: 'RocResearchTaskContextMiddleware',
    wrapModelCall: async (request, handler) => {
      const value = await load();
      if (value === null) return await handler(request);
      const taskContext = assembleResearchTaskContext(value);
      return await handler({...request, messages: [...request.messages, new HumanMessage({
        additional_kwargs: {rocResearchTaskData: true},
        content: JSON.stringify({researchTaskContext: taskContext, authority: 'research_data_only',
          instruction: '以当前账本核对历史摘要，保留约束、用户纠正和反证。unavailableFacts 不支持新结论。'})
      })]});
    }
  });
}
