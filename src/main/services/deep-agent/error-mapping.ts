import { RocDomainError } from '../errors';
import {
  classifyProviderRequestFailure,
  isRetryableProviderHttpStatus,
  readHttpStatusFromMessage,
  providerRequestTimeoutMessage
} from '../provider-request-retry';
import { redact } from './redaction';
import { normalizeFailure, type FailureDetails, type RocFailure } from '../failure';
import { isRecord } from '../../../shared/records';
import { readProviderRetryAfterMs } from '../provider-request-retry';

const KNOWN_TRIGGER_KEYS = new Set(['type', 'description', 'cronExpression', 'nextRunAt']);
const KNOWN_PROPOSE_TOP_LEVEL_KEYS = new Set(['goal', 'trigger', 'workspacePath']);
const PROPOSE_TOOL_NAME = 'propose_background_task';
const PROPOSE_SCHEMA_SUGGESTION =
  'propose_background_task 模型只填写 goal 和 trigger；workspacePath、allowedActions、forbiddenActions、notificationPolicy、enabledCapabilities 由 runtime 设置。';

export function toRunFailure(error: unknown): RocFailure {
  const chain = errorChain(error);
  // Unknown effects dominate a nested provider/storage error: retrying can repeat a write.
  const effect = chain.find(item => errorCode(item).startsWith('agent_tool_effect_'));
  const fault = effect ?? chain.find(item => readInfrastructureFailure(item) !== null);
  const domain = chain.find(item => item instanceof RocDomainError) as RocDomainError | undefined;
  const failure = fault === undefined ? readRunFailure(domain ?? error) : readInfrastructureFailure(fault)!;
  if (domain !== undefined) {
    failure.domainCategory = domain.category;
    failure.suggestion = domain.userAction ?? failure.suggestion;
  }
  if (failure.code === 'provider_http_error') {
    failure.httpStatus ??= readHttpStatusFromMessage(failure.message) ?? undefined;
    failure.retryable = failure.retryable && failure.httpStatus !== undefined && isRetryableProviderHttpStatus(failure.httpStatus);
  }
  const causes = chain.filter(item => item !== error).map(item => ({
    code: errorCode(item) || undefined,
    message: typeof item.message === 'string' ? item.message : 'Unknown cause'
  }));
  return normalizeFailure({ ...failure,
    ...(causes.length === 0 ? {} : { causes, causeCode: causes.find(cause => cause.code !== undefined)?.code ?? failure.causeCode }),
    ...(failure.retryAfterMs === undefined ? { retryAfterMs: readProviderRetryAfterMs(error) ?? undefined } : {})
  });
}

function readRunFailure(error: unknown): FailureDetails {
  if (error instanceof RocDomainError) {
    return {
      code: error.code,
      message: redact(error.message),
      retryable: error.retryable,
      domainCategory: error.category,
      suggestion: error.userAction
    };
  }
  if (isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string' && typeof error.retryable === 'boolean') {
    return { ...error } as FailureDetails;
  }
  if (error instanceof Error) {
    if (/^(run_harness_revision_changed|tool_call_loop_detected|agent_run_missing_conclusion)$/.test(error.message)) {
      return { code: error.message, message: '运行已停止：' + error.message, retryable: false };
    }
    const contextCapacityFailure = readContextCapacityFailure(error);
    if (contextCapacityFailure !== null) {
      return contextCapacityFailure;
    }
    const recursionFailure = readGraphRecursionFailure(error);
    if (recursionFailure !== null) {
      return recursionFailure;
    }
    const toolFailure = readToolFailure(error);
    if (toolFailure !== null) {
      return toolFailure;
    }
  }
  const classification = classifyProviderRequestFailure(error);
  if (classification.kind === 'abort') {
    return {
      code: 'chat_run_cancelled',
      message: '当前运行已取消。',
      retryable: false
    };
  }
  if (classification.kind === 'http') {
    return {
      code: 'provider_http_error',
      message: `Provider 返回 HTTP ${classification.status}。`,
      retryable: isRetryableProviderHttpStatus(classification.status),
      httpStatus: classification.status
    };
  }
  if (error instanceof Error) {
    if (classification.kind === 'timeout') {
      return {
        code: 'provider_request_timeout',
        message: providerRequestTimeoutMessage,
        retryable: true
      };
    }
    if (classification.kind === 'network') {
      return {
        code: 'provider_network_error',
        message: `Provider 网络请求失败：${redact(error.message)}`,
        retryable: true
      };
    }
    if (classification.kind === 'stream_idle') {
      return {
        code: 'provider_stream_idle',
        message: 'Provider 流在限定时间内没有返回新数据，已中止当前模型请求。',
        retryable: true
      };
    }
    if (classification.kind === 'stream_terminated') {
      return {
        code: 'provider_stream_terminated',
        message: 'Provider 在模型流完成前终止了请求。',
        retryable: true
      };
    }
    return {
      code: 'internal_error',
      message: redact(error.message),
      retryable: false
    };
  }
  return {
    code: 'internal_error',
    message: '运行发生内部错误。',
    retryable: false
  };
}

function readContextCapacityFailure(error: Error): FailureDetails | null {
  if (error.message === 'context_contract_required_data_lost') {
    return {
      code: 'context_contract_required_data_lost',
      message: '上下文压缩无法保留必要约束或证据，已停止本轮执行。请缩小任务范围后重试。',
      retryable: false
    };
  }
  if (error.message === 'context_window_exceeded') {
    return {
      code: 'context_window_exceeded',
      message: '上下文压缩后仍超过模型输入容量，已停止本轮执行。',
      retryable: false
    };
  }
  if (error.message === 'context_capacity_profile_invalid') {
    return {
      code: 'context_capacity_profile_invalid',
      message: '模型上下文窗口无法容纳系统、工具、输出和安全预留，已停止本轮执行。',
      retryable: false
    };
  }
  if (error.message === 'agent_context_capacity_missing') {
    return {
      code: 'agent_context_capacity_missing',
      message: '运行快照缺少模型上下文容量，已停止本轮执行。',
      retryable: false
    };
  }
  return null;
}

function readGraphRecursionFailure(error: Error): FailureDetails | null {
  // LangChain decorates the error with a non-typed `lc_error_code`; read it through one narrow
  // typed view instead of Reflect, so the shape is declared where it is used.
  const langChainError = error as Error & { lc_error_code?: unknown };
  if (error.name !== 'GraphRecursionError' && langChainError.lc_error_code !== 'GRAPH_RECURSION_LIMIT') {
    return null;
  }
  return {
    code: 'graph_recursion_limit_reached',
    message: '本轮执行图步数已达到 LangGraph 递归上限，已停止本轮执行。',
    retryable: false
  };
}

function readToolFailure(error: Error): FailureDetails | null {
  const message = redact(error.message);
  const toolSchemaFailure = readToolSchemaFailure(message);
  if (toolSchemaFailure !== null) {
    return toolSchemaFailure;
  }
  if (message.startsWith('web_read 请求超时。')) {
    return {
      code: 'web_read_timeout',
      message,
      retryable: true
    };
  }
  if (message.startsWith('web_read 已取消。')) {
    return {
      code: 'web_read_aborted',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 拒绝包含 credentials')) {
    return {
      code: 'web_read_url_credentials',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 只允许公开网络地址')) {
    return {
      code: 'web_read_private_url',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 响应超过本地大小上限')) {
    return {
      code: 'web_read_response_too_large',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 请求失败：HTTP ')) {
    const status = readHttpStatusFromMessage(message);
    return {
      code: 'web_read_http_error',
      message,
      retryable: status === null ? true : status === 429 || status >= 500
    };
  }
  if (message.startsWith('web_read 未返回可读正文。')) {
    return {
      code: 'web_read_empty_response',
      message,
      retryable: true
    };
  }
  if (message.startsWith('web_read url 不能为空。')) {
    return {
      code: 'web_read_url_empty',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 只支持合法的 HTTP/HTTPS URL。')) {
    return {
      code: 'web_read_url_invalid',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read timeoutSeconds 必须是 1 到 180 之间的整数。')) {
    return {
      code: 'web_read_timeout_invalid',
      message,
      retryable: false
    };
  }
  if (message.startsWith('web_read 请求失败')) {
    return {
      code: 'web_read_request_failed',
      message,
      retryable: true
    };
  }
  if (message.startsWith('web_search 不可用')) {
    return {
      code: 'web_search_unavailable',
      message,
      retryable: true
    };
  }
  if (message.startsWith('web_search 当前不可用。')) {
    return {
      code: 'web_search_unavailable',
      message,
      retryable: true
    };
  }
  return null;
}

function readToolSchemaFailure(message: string): FailureDetails | null {
  if (!message.startsWith('Error invoking tool ')) {
    return null;
  }
  if (!/did not match expected schema|Received tool input did not match expected schema|Invalid input/iu.test(message)) {
    return null;
  }

  const toolName = readInvokedToolName(message);
  const schemaPath = readSchemaPath(message);
  const badKeys = readBadKeys(message);
  const failure: FailureDetails = {
    code: 'tool_input_schema_invalid',
    diagnostic: {
      toolName,
      schemaPath,
      badKeys
    },
    message: `任务工具参数不符合 schema：${toolName} 的输入不符合工具契约。`,
    retryable: false
  };
  if (toolName === PROPOSE_TOOL_NAME) {
    failure.suggestion = PROPOSE_SCHEMA_SUGGESTION;
  }
  return failure;
}

function readInvokedToolName(message: string): string {
  const match = /^Error invoking tool ['"]([^'"]+)['"]/u.exec(message);
  if (match === null) {
    return '工具';
  }
  return match[1];
}

function readSchemaPath(message: string): string | undefined {
  const match = /\bat\s+([A-Za-z0-9_.]+)\b/u.exec(message);
  return match?.[1];
}

function readBadKeys(message: string): string[] {
  const kwargsMatch = /\bkwargs\s+(\{[\s\S]*?\})\s+with error:/u.exec(message);
  if (kwargsMatch === null) {
    return [];
  }
  const topLevelKeys = readTopLevelObjectKeys(kwargsMatch[1]);
  const badTopLevelKeys = topLevelKeys.filter((key) => !KNOWN_PROPOSE_TOP_LEVEL_KEYS.has(key));
  const triggerKeys = readTriggerKeys(kwargsMatch[1]);
  const badTriggerKeys = triggerKeys.filter((key) => !KNOWN_TRIGGER_KEYS.has(key)).map((key) => `trigger.${key}`);
  const badKeys = [...badTopLevelKeys, ...badTriggerKeys];
  return [...new Set(badKeys)].slice(0, 5);
}

function readTriggerKeys(kwargsText: string): string[] {
  const triggerMatch = /['"]trigger['"]\s*:\s*\{([\s\S]*?)\}/u.exec(kwargsText);
  if (triggerMatch === null) {
    return [];
  }
  return readObjectKeys(triggerMatch[1]);
}

function readObjectKeys(objectText: string): string[] {
  return [...objectText.matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*:/gu)].map((match) => match[1]);
}

function readTopLevelObjectKeys(objectText: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < objectText.length; index += 1) {
    const char = objectText[index];
    const previous = index === 0 ? '' : objectText[index - 1];
    if ((char === "'" || char === '"') && previous !== '\\') {
      if (quote === null) {
        quote = char;
        const keyMatch = /^['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*:/u.exec(objectText.slice(index));
        if (depth === 1 && keyMatch !== null) {
          keys.push(keyMatch[1]);
        }
      } else if (quote === char) {
        quote = null;
      }
      continue;
    }
    if (quote !== null) {
      continue;
    }
    if (char === '{') {
      depth += 1;
      continue;
    }
    if (char === '}') {
      depth -= 1;
    }
  }
  return keys;
}

/** Bounded traversal handles middleware wrappers, AggregateError and circular causes. */
function errorChain(error: unknown): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const pending = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0 && result.length < 8) {
    const item = pending.shift();
    if (!isRecord(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (item.cause !== undefined) pending.push(item.cause);
    if (item instanceof AggregateError) pending.push(...item.errors.slice(0, 8));
  }
  return result;
}

function errorCode(error: Record<string, unknown>): string {
  if (typeof error.code === 'string') return error.code;
  if (typeof error.message !== 'string') return '';
  return /^(SQLITE_[A-Z_]+|agent_(?:tool_effect|checkpoint)_[a-z_]+)(?=[:\s]|$)/u.exec(error.message)?.[1] ?? '';
}

function readInfrastructureFailure(error: Record<string, unknown>): FailureDetails | null {
  const code = errorCode(error);
  const message = typeof error.message === 'string' ? error.message : code;
  if (code.startsWith('agent_tool_effect_')) return { code, message, retryable: false, causeCode: code };
  if (code.startsWith('agent_checkpoint_')) return { code, message, retryable: false, causeCode: code,
    suggestion: '请检查本地检查点与日志，确认数据完整后再继续。' };
  if (code.startsWith('SQLITE_')) {
    const busy = /^SQLITE_(BUSY|LOCKED)(_|$)/u.test(code);
    const corrupt = /^SQLITE_(CORRUPT|NOTADB)(_|$)/u.test(code);
    return { code: busy ? 'storage_busy' : corrupt ? 'storage_corrupt' : 'storage_io_error', message,
      category: 'storage', retryable: busy, causeCode: code,
      suggestion: busy ? '数据库忙。请等待当前操作结束后重试；系统不会自动重放整个运行。' :
        '请检查磁盘空间、文件权限和本地日志；保留原始数据后修复存储。' };
  }
  if (/^(ENOSPC|EDQUOT|EIO|EROFS|EACCES|EPERM|EMFILE|ENFILE)$/u.test(code)) {
    return { code: 'storage_io_error', message, category: 'storage', retryable: false, causeCode: code,
      suggestion: '请检查磁盘空间、文件权限和本地日志。' };
  }
  if (/^process_|^agent_worker_|^research_worker_/u.test(code)) {
    return { code, message, category: 'process', retryable: false, causeCode: code };
  }
  return null;
}
