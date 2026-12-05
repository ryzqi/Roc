import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const bundleOptions = { platform: 'node', tempDir: join(repositoryRoot, '.runtime/tmp') };
const { toRunFailure } = await importTypeScriptModule(
  'src/main/services/deep-agent/error-mapping.ts', bundleOptions
);
const { toRecoveryDecision } = await importTypeScriptModule(
  'src/main/plugins/agent/recovery-policy.ts', bundleOptions
);

function decide(failure, overrides = {}) {
  return toRecoveryDecision({
    failure,
    attempt: 1,
    firstFailureAtMs: 100,
    nowMs: 200,
    ...overrides
  });
}

test('SQLite busy stays a storage failure and never retries the whole agent run', () => {
  const error = Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' });
  const failure = toRunFailure(error);

  assert.equal(failure.code, 'storage_busy');
  assert.equal(failure.category, 'storage');
  assert.equal(failure.causeCode, 'SQLITE_BUSY');
  assert.equal(failure.retryable, true);
  assert.equal(decide(failure).action, 'fail');
});

test('nested unknown tool effects take precedence and request reconciliation', () => {
  const effect = Object.assign(new Error('effect outcome unknown'), { code: 'agent_tool_effect_unknown' });
  const error = new AggregateError([effect], 'Agent execution failed');
  const failure = toRunFailure(error);

  assert.equal(failure.code, 'agent_tool_effect_unknown');
  assert.equal(failure.category, 'tool_effect');
  assert.equal(failure.recoveryAction, 'reconcile');
  assert.equal(decide(failure).action, 'reconcile');
});

test('causes are retained with credentials redacted', () => {
  const cause = Object.assign(new Error('Authorization: Bearer hidden-token'), { code: 'ECONNRESET' });
  const failure = toRunFailure(new Error('fetch failed', { cause }));

  assert.equal(failure.category, 'network');
  assert.equal(failure.causeCode, 'ECONNRESET');
  assert.equal(failure.causes.length, 1);
  assert.doesNotMatch(failure.causes[0].message, /hidden-token/u);
  assert.match(failure.causes[0].message, /REDACTED/u);
});

test('provider retry-after is retained and extends the retry delay', () => {
  const error = Object.assign(new Error('Service unavailable'), {
    status: 503,
    response: { headers: { 'retry-after': '2' } }
  });
  const failure = toRunFailure(error);
  const decision = decide(failure);

  assert.equal(failure.httpStatus, 503);
  assert.equal(failure.retryAfterMs, 2000);
  assert.equal(decision.action, 'recover');
  assert.ok(decision.delayMs >= 2000);
});

test('retry strategy must declare the matching HTTP condition', () => {
  const failure = {
    code: 'provider_http_error', message: 'Provider returned HTTP 429',
    httpStatus: 429, retryable: true
  };
  const decision = decide(failure, {
    strategy: {
      maxAttempts: 3,
      baseDelayMs: 10,
      conditions: new Set(['http_5xx']),
      useCheckpointResume: false
    }
  });

  assert.equal(decision.action, 'fail');
  assert.equal(decision.reason, 'non_transient');
});

test('retry-after that would exceed the recovery budget fails without scheduling a retry', () => {
  const decision = decide({
    code: 'provider_http_error', message: 'Provider returned HTTP 503',
    httpStatus: 503, retryable: true, retryAfterMs: 600000
  });

  assert.equal(decision.action, 'fail');
  assert.equal(decision.reason, 'time_exhausted');
});
