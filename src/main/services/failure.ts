import type { RocErrorCategory } from '../../shared/types';
import { redactErrorText } from './error-redaction';

export type FailureCategory = 'validation' | 'authentication' | 'rate_limit' | 'network' | 'provider' |
  'storage' | 'tool_effect' | 'process' | 'checkpoint' | 'internal' | 'cancelled';
export type RecoveryAction = 'none' | 'retry' | 'checkpoint_resume' | 'reconcile' | 'user_action';
export type FailureDetails = {
  code: string;
  message: string;
  retryable: boolean;
  suggestion?: string;
  diagnostic?: { badKeys?: string[]; schemaPath?: string; toolName?: string };
  category?: FailureCategory;
  recoveryAction?: RecoveryAction;
  domainCategory?: RocErrorCategory;
  httpStatus?: number;
  retryAfterMs?: number;
  causeCode?: string;
  causes?: ReadonlyArray<{ code?: string; message: string }>;
};
export type RocFailure = FailureDetails & { category: FailureCategory; recoveryAction: RecoveryAction };

/** Normalize once at failure boundaries. Never retain raw causes or credentials in a failure. */
export function normalizeFailure(input: FailureDetails): RocFailure {
  const category = failureCategory(input);
  const unsafeRetry = ['validation', 'authentication', 'tool_effect', 'checkpoint', 'internal', 'cancelled', 'process'].includes(category);
  const retryable = input.retryable && !unsafeRetry;
  const recoveryAction: RecoveryAction = category === 'tool_effect' ? 'reconcile' :
    category === 'storage' || category === 'authentication' || category === 'validation' ? 'user_action' :
    !retryable ? 'none' : input.code === 'provider_stream_terminated' || input.code === 'provider_stream_idle' ?
      'checkpoint_resume' : category === 'provider' || category === 'rate_limit' || category === 'network' ? 'retry' : 'none';
  const diagnostic = input.diagnostic;
  return {
    code: redactErrorText(input.code), message: redactErrorText(input.message), retryable, category, recoveryAction,
    ...(input.suggestion === undefined ? {} : { suggestion: redactErrorText(input.suggestion) }),
    ...(input.domainCategory === undefined ? {} : { domainCategory: input.domainCategory }),
    ...(input.httpStatus === undefined ? {} : { httpStatus: input.httpStatus }),
    ...(input.retryAfterMs === undefined || !Number.isFinite(input.retryAfterMs) || input.retryAfterMs < 0
      ? {} : { retryAfterMs: input.retryAfterMs }),
    ...(input.causeCode === undefined ? {} : { causeCode: redactErrorText(input.causeCode) }),
    ...(input.causes === undefined ? {} : { causes: input.causes.slice(0, 6).map(cause => ({
      message: redactErrorText(cause.message).slice(0, 2048),
      ...(cause.code === undefined ? {} : { code: redactErrorText(cause.code) })
    })) }),
    ...(diagnostic === undefined ? {} : { diagnostic: {
      ...(diagnostic.toolName === undefined ? {} : { toolName: redactErrorText(diagnostic.toolName) }),
      ...(diagnostic.schemaPath === undefined ? {} : { schemaPath: redactErrorText(diagnostic.schemaPath) }),
      ...(diagnostic.badKeys === undefined ? {} : { badKeys: diagnostic.badKeys.map(redactErrorText) })
    } })
  };
}

function failureCategory(input: FailureDetails): FailureCategory {
  if (input.code.startsWith('agent_tool_effect_')) return 'tool_effect';
  if (input.code.startsWith('agent_checkpoint_')) return 'checkpoint';
  if (input.code.startsWith('storage_')) return 'storage';
  if (input.code === 'chat_run_cancelled') return 'cancelled';
  if (input.httpStatus === 401 || input.httpStatus === 403) return 'authentication';
  if (input.httpStatus === 429) return 'rate_limit';
  if (input.code === 'tool_input_schema_invalid') return 'validation';
  if (input.code.startsWith('provider_')) return input.code === 'provider_http_error' || input.code === 'provider_empty_response'
    ? 'provider' : /network|timeout|stream/.test(input.code) ? 'network' : 'internal';
  if (input.code.startsWith('process_')) return 'process';
  if (input.category !== undefined) return input.category;
  if (input.domainCategory === 'validation' || input.domainCategory === 'not_found' || input.domainCategory === 'conflict') return 'validation';
  if (input.domainCategory === 'permission') return 'authentication';
  if (input.domainCategory === 'external' || input.domainCategory === 'degraded') return 'provider';
  if (input.code.startsWith('web_read_') || input.code.startsWith('web_search_')) return input.retryable ? 'network' : 'validation';
  return 'internal';
}
