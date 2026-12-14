import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const [{ redactErrorText }, { RocDomainError, toRocError }, { normalizeFailure }, { createLogRecord }] =
  await Promise.all([
    'src/main/services/error-redaction.ts',
    'src/main/services/errors.ts',
    'src/main/services/failure.ts',
    'src/main/services/log-record.ts'
  ].map(entry => importTypeScriptModule(entry, { platform: 'node' })));

const credentialPrefixes = ['sk-', 'nvapi-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_',
  'xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-'];
const science = 'Task-specific dialogs use task-oriented transition systems and risk-aware, mask-based analysis.';
const secret = 'sk-' + 'redaction-boundary-fixture';
const original = `${science} secret_${secret}`;
const expected = `${science} secret_[REDACTED]`;

test('provider credentials redact after punctuation, whitespace and underscore separators', () => {
  for (const prefix of credentialPrefixes.flatMap(value => [value, value.toUpperCase()])) {
    const credential = `${prefix}fixture_12-34.test`;
    for (const separator of ['', ' ', '(', 'secret_', 'label__']) {
      assert.equal(redactErrorText(`${separator}${credential};`), `${separator}[REDACTED];`,
        `provider prefix ${prefix}, separator ${separator}`);
    }
  }
});

test('provider prefix matching preserves scientific compounds and preceding letters or digits', () => {
  assert.equal(redactErrorText(science), science);
  for (const prefix of credentialPrefixes) {
    for (const preceding of ['a', 'Z', '0', '9']) {
      const text = `${preceding}${prefix}fixture`;
      assert.equal(redactErrorText(text), text);
    }
  }
});

test('provider prefixes require a credential suffix and retain surrounding separators', () => {
  for (const prefix of credentialPrefixes) {
    assert.equal(redactErrorText(`(${prefix});`), `(${prefix});`);
    assert.equal(redactErrorText(`(${prefix}fixture_12-34.test);`), '([REDACTED]);');
  }
  assert.equal(redactErrorText(redactErrorText(original)), expected);
});

test('Basic authentication redacts credentials while preserving ordinary scientific prose', () => {
  const prose = 'The basic unit of knowledge uses Basic concepts and basic unit tests.';
  assert.equal(redactErrorText(prose), prose);
  for (const scheme of ['Basic', 'basic', 'BASIC']) {
    for (const credentials of ['YTpi', 'dXNlcjpwYXNz', 'OnBhc3N3b3Jk']) {
      assert.equal(redactErrorText(`${scheme} ${credentials}`), '[REDACTED]');
    }
    for (const field of ['Authorization:', 'authorization=', 'Proxy-Authorization:']) {
      assert.equal(redactErrorText(`${field} ${scheme} invalid`), `${field} [REDACTED]`);
      assert.equal(redactErrorText(`${field} ${scheme} fixture-stack`), `${field} [REDACTED]`);
    }
  }
});

test('IPC domain errors redact underscore-separated credentials in messages and recovery guidance', () => {
  const result = toRocError(new RocDomainError({ code: 'fixture', message: original,
    category: 'validation', retryable: false, userAction: original }));
  assert.equal(result.message, expected);
  assert.equal(result.userAction, expected);
});

test('normalized failures redact underscore-separated credentials in diagnostics and causes', () => {
  const result = normalizeFailure({ code: 'fixture', message: original, retryable: false,
    suggestion: original, causes: [{ message: original }], diagnostic: { badKeys: [original] } });
  assert.equal(result.message, expected);
  assert.equal(result.suggestion, expected);
  assert.equal(result.causes[0].message, expected);
  assert.deepEqual(result.diagnostic.badKeys, [expected]);
});

test('log records redact underscore-separated credentials in text, errors and nested metadata', () => {
  const result = createLogRecord({ level: 'error', message: original,
    error: { code: 'fixture', message: original }, metadata: { detail: [original] } });
  assert.equal(result.message, expected);
  assert.equal(result.error.message, expected);
  assert.deepEqual(result.metadata.detail, [expected]);
});

test('streamed tool input and failure events redact underscore-separated credentials', async () => {
  const { adaptDeepAgentRun } = await importTypeScriptModule(
    'src/main/services/deep-agent/deep-agent-stream-adapter.ts', { platform: 'node', tempDir: '.runtime/tmp' }
  );
  async function* values(items) { yield* items; }
  const run = adaptDeepAgentRun({ messages: values([]), subagents: values([]),
    toolCalls: values([{ callId: 'fixture-call', name: 'fixture_tool', input: { detail: original },
      output: Promise.resolve(undefined), status: Promise.resolve('error'), error: Promise.resolve(original) }]),
    output: Promise.resolve({ messages: [{ role: 'assistant', content: 'done' }] }), interrupted: false
  }, { projectToolOutput: ({ output }) => output });
  const events = [];
  for await (const event of run.events) events.push(event);
  assert.deepEqual(events.map(event => event.type), ['tool_call_started', 'tool_call_failed']);
  for (const event of events) assert.deepEqual(event.input, { detail: expected });
  assert.equal(events[1].error, expected);
  assert.equal(await run.output, 'done');
});
