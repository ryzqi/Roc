import { AIMessage, RemoveMessage, type BaseMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import { rescueToolCall, rescueToolCallBlocks, type RescueToolCandidate } from '../rescue-parser';
import { readModelOutputCompletion } from '../../model-output-completion';
import {toolGroupMiddlewareStateSchema} from '../../deep-agent/tools/groups';

type TextBlock = {
  type?: string;
  text?: unknown;
};

export function createRescueParsingMiddleware(opts: {
  availableTools: () => RescueToolCandidate[];
  selectToolNames?: (messages: readonly BaseMessage[], state?: unknown) => ReadonlySet<string> | undefined;
}) {
  return createMiddleware({
    name: 'ForgeRescueParsingMiddleware',
    stateSchema: toolGroupMiddlewareStateSchema,
    afterModel: (state) => {
      const messages = state.messages;
      if (messages.length === 0) {
        return undefined;
      }
      const last = messages[messages.length - 1];
      if (!AIMessage.isInstance(last)) {
        return undefined;
      }
      // A repaired JSON object can still contain silently truncated arguments.
      // The output-integrity middleware owns feedback and bounded correction.
      if (readModelOutputCompletion(last.response_metadata, last.additional_kwargs) === 'truncated') return undefined;
      if (last.tool_calls !== undefined && last.tool_calls.length > 0) {
        return undefined;
      }
      if (last.id === undefined) {
        return undefined;
      }

      const names = opts.selectToolNames?.(messages, state);
      const availableTools = opts.availableTools().filter(tool => names?.has(typeof tool === 'string' ? tool : tool.name) ?? true);
      const blockResult = rescueToolCallBlocks(last.content, availableTools);
      const result =
        blockResult.toolCalls.length > 0
          ? blockResult
          : rescueToolCall(typeof last.content === 'string' ? last.content : extractTextFromBlocks(last.content), availableTools);
      if (result.toolCalls.length === 0) {
        return undefined;
      }

      const additional_kwargs: Record<string, unknown> = {
        ...last.additional_kwargs,
        forge_rescue: { strategy: result.strategy }
      };
      if (result.reasoningText !== null) {
        additional_kwargs.forge_reasoning_text = result.reasoningText;
      }

      const rebuilt = new AIMessage({
        id: last.id,
        content: '',
        tool_calls: result.toolCalls.map((toolCall, index) => ({
          name: toolCall.tool,
          args: toolCall.args,
          id: toolCall.id ?? `call_rescued_${last.id}_${index}`,
          type: 'tool_call' as const
        })),
        additional_kwargs,
        response_metadata: stripOutputVersion(last.response_metadata),
        usage_metadata: last.usage_metadata
      });

      return {
        messages: [new RemoveMessage({ id: last.id }), rebuilt]
      };
    }
  });
}

function extractTextFromBlocks(content: BaseMessage['content']): string {
  if (!Array.isArray(content)) {
    return '';
  }
  const chunks: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      chunks.push(block);
      continue;
    }
    if (typeof block !== 'object' || block === null) {
      continue;
    }
    const textBlock = block as TextBlock;
    if ((textBlock.type === undefined || textBlock.type === 'text') && typeof textBlock.text === 'string') {
      chunks.push(textBlock.text);
    }
  }
  return chunks.join('\n');
}

function stripOutputVersion(responseMetadata: AIMessage['response_metadata']): AIMessage['response_metadata'] {
  const { output_version: _outputVersion, ...rest } = responseMetadata as Record<string, unknown>;
  return rest;
}
