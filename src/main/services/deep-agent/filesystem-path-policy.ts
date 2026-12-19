import { ToolMessage } from '@langchain/core/messages';
import { isRecord } from '../../../shared/records';
import { createMiddleware } from 'langchain';

import {
  getRocFileToolPathField,
  normalizeRocFileToolPath,
  validateRocFileToolPath
} from './filesystem-tool-contract';

type ToolCallNormalizationResult<TRequest extends ToolCallRequest> =
  | { ok: true; path: string; request: TRequest }
  | { ok: false; error: string };

type ToolCallRequest = {
  toolCall: {
    args?: unknown;
    id?: string;
    name: string;
  };
};

export { normalizeRocFileToolPath, validateRocFileToolPath };

export function createRocFilesystemPathPolicyMiddleware() {
  return createMiddleware({
    name: 'RocFilesystemPathPolicyMiddleware',
    wrapToolCall: async (request, handler) => {
      const validation = normalizeFilesystemToolCall(request);
      if (validation.ok) {
        return await handler(validation.request);
      }
      return new ToolMessage({
        tool_call_id: request.toolCall.id ?? 'unknown-tool-call',
        name: request.toolCall.name,
        content: validation.error,
        status: 'error'
      });
    }
  });
}

export function normalizeFilesystemToolCall<TRequest extends ToolCallRequest>(
  request: TRequest
): ToolCallNormalizationResult<TRequest> {
  const pathField = getRocFileToolPathField(request.toolCall.name);
  if (pathField === null) {
    return { ok: true, path: '', request };
  }
  const path = isRecord(request.toolCall.args) ? request.toolCall.args[pathField] : undefined;
  const hint = pathField === 'path' ? '例如 path="/workspace/"。' : '例如 file_path="/workspace/notes.txt"。';
  if (typeof path !== 'string' || path.length === 0) {
    return { ok: false, error: '请填写 ' + pathField + '，使用 Roc 虚拟路径，' + hint };
  }
  const normalized = normalizeRocFileToolPath(path);
  if (!normalized.ok) {
    return {ok: false, error: normalized.error + ' 请修正 ' + pathField + '，' + hint};
  }
  return { ok: true, path, request };
}

