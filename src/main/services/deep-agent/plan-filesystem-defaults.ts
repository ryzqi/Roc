import { createMiddleware } from 'langchain';

import { isRecord } from '../../../shared/records';
import { getRocFileToolPathField, ROC_PLAN_DEFAULT_DIRECTORY_PATH } from './filesystem-tool-contract';

type ToolCallRequest = {
  toolCall: {
    args?: unknown;
    name: string;
  };
};

export function createRocPlanFilesystemDefaultPathMiddleware() {
  return createMiddleware({
    name: 'RocPlanFilesystemDefaultPathMiddleware',
    wrapToolCall: async (request, handler) => {
      return await handler(normalizePlanFilesystemDefaultPath(request));
    }
  });
}

function normalizePlanFilesystemDefaultPath<TRequest extends ToolCallRequest>(request: TRequest): TRequest {
  if (getRocFileToolPathField(request.toolCall.name) !== 'path') {
    return request;
  }

  const args = request.toolCall.args;
  if (args === undefined) {
    if (request.toolCall.name !== 'ls') {
      return request;
    }
    return withToolCallArgs(request, { path: ROC_PLAN_DEFAULT_DIRECTORY_PATH });
  }

  if (!isRecord(args)) {
    return request;
  }

  const path = args.path;
  if (path !== undefined && path !== '/') {
    return request;
  }

  return withToolCallArgs(request, {
    ...args,
    path: ROC_PLAN_DEFAULT_DIRECTORY_PATH
  });
}

function withToolCallArgs<TRequest extends ToolCallRequest>(
  request: TRequest,
  args: Record<string, unknown>
): TRequest {
  return {
    ...request,
    toolCall: {
      ...request.toolCall,
      args
    }
  } as TRequest;
}
