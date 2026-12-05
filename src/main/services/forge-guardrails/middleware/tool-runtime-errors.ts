import { ToolInputParsingException } from '@langchain/core/tools';
import { isGraphBubbleUp } from '@langchain/langgraph';
import { toolErrorMiddleware, ToolInvocationError } from 'langchain';
import { toRunFailure } from '../../deep-agent/error-mapping';
import { redact } from '../../deep-agent/redaction';
import { RocDomainError } from '../../errors';
import { unwrapMiddlewareError } from './middleware-error';

// Search Platform owns search retries and provider fallback, including quota accounting.
export const NETWORK_RETRY_TOOL_NAMES = ['web_read'] as const;
const networkToolNames = new Set<string>(NETWORK_RETRY_TOOL_NAMES);

export function createToolRuntimeErrorMiddleware() {
  const middleware = toolErrorMiddleware({
    onError: (error, request) => {
      const toolError = unwrapMiddlewareError(error);
      if (isGraphBubbleUp(toolError) || isAbortError(toolError) || networkToolNames.has(request.toolCall.name)) {
        return undefined;
      }
      return redact(formatToolRuntimeError(toolError));
    }
  });
  const wrap = middleware.wrapToolCall!;
  return {
    ...middleware,
    wrapToolCall: ((request, handler) => {
      if (request.toolCall.id !== undefined) return wrap(request, handler);
      // Keep Roc's fallback correlation ID for feedback without changing the executed call.
      const toolCall = { ...request.toolCall, id: `unknown_${request.toolCall.name}` };
      return wrap({ ...request, toolCall }, () => handler(request));
    }) satisfies typeof wrap
  };
}

export function shouldRetryNetworkToolError(error: Error): boolean {
  const toolError = unwrapMiddlewareError(error);
  if (isGraphBubbleUp(toolError) || isAbortError(toolError)) {
    return false;
  }
  return toRunFailure(toolError).retryable;
}

export function handleNetworkToolRetryFailure(error: Error): string {
  if (!shouldRetryNetworkToolError(error)) {
    throw error;
  }
  return toRunFailure(unwrapMiddlewareError(error)).message;
}

function formatToolRuntimeError(error: unknown): string {
  // LangChain wraps schema failures with raw arguments and a stack trace.
  // Use only the recognized parsing error's details for model correction.
  const parsingError = error instanceof ToolInputParsingException ? error
    : ToolInvocationError.isInstance(error) && error.toolError instanceof ToolInputParsingException ? error.toolError
      : null;
  if (parsingError !== null) {
    return `[ToolRuntimeError] Invalid tool arguments: ${parsingError.message}\n` +
      'Check the tool schema and correct required fields, value types, and allowed values before calling the tool again.';
  }
  if (error instanceof RocDomainError) {
    return formatRocToolError(error);
  }
  if (error instanceof Error) {
    return `[ToolRuntimeError] ${error.name}: ${error.message}`;
  }
  return `[ToolRuntimeError] ${String(error)}`;
}

function formatRocToolError(error: RocDomainError): string {
  if (error.userAction === undefined) {
    return `[RocToolError] ${error.code}: ${error.message}`;
  }
  return `[RocToolError] ${error.code}: ${error.message}\n${error.userAction}`;
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'AbortError' || error.message.startsWith('AbortError') || error.message.startsWith('Cancel');
}
