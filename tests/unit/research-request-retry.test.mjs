import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {ResearchHttpError, retryResearchRequest, readResearchResponseBytes} =
  await importTypeScriptModule('src/main/plugins/research/research-request-retry.ts', {platform: 'node'});
const next = () => new Promise(resolve => setImmediate(resolve));
const options = () => ({signal: new AbortController().signal, timeoutMs: 100});
function clock(t, random = 0.5) {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => random);
}

test('research transport retries transient statuses and network errors before domain mapping', async t => {
  clock(t, 0);
  const failures = [
    ...[408, 425, 429, 500, 503, 599].map(status => new ResearchHttpError(status, new Headers(), 'domain_http_failed')),
    new TypeError('fetch failed'),
    new TypeError('terminated', {cause: {code: 'ECONNRESET'}})
  ];
  for (const failure of failures) {
    let calls = 0;
    const pending = retryResearchRequest(async () => {
      if (++calls === 1) throw failure;
      return 'recovered';
    }, options());
    await next();
    assert.equal(calls, 1);
    t.mock.timers.tick(1000);
    await next();
    assert.equal(await pending, 'recovered');
    assert.equal(calls, 2);
  }
});

test('research transport has one initial attempt and three exponential jitter backoffs', async t => {
  clock(t);
  let calls = 0;
  const error = new ResearchHttpError(503, new Headers(), 'unavailable');
  const failure = assert.rejects(retryResearchRequest(async () => {calls++; throw error;}, options()), value => value === error);
  await next();
  for (const [delay, count] of [[1500, 2], [3000, 3], [6000, 4]]) {
    t.mock.timers.tick(delay - 1);
    await next();
    assert.equal(calls, count - 1);
    t.mock.timers.tick(1);
    await next();
    assert.equal(calls, count);
  }
  await failure;
  t.mock.timers.tick(60_000);
  await next();
  assert.equal(calls, 4);
});

test('research transport preserves Retry-After as a minimum wait and cancellation interrupts it', async t => {
  clock(t, 0);
  const parent = new AbortController(), reason = new Error('stop-research-retry');
  let calls = 0;
  const run = signal => retryResearchRequest(async () => {
    if (++calls === 1) throw new ResearchHttpError(429, new Headers({'retry-after': '10'}), 'rate_limited');
    return 'ready';
  }, {...options(), signal});
  const pending = run(parent.signal);
  await next();
  t.mock.timers.tick(9000);
  await next();
  assert.equal(calls, 1);
  t.mock.timers.tick(999);
  await next();
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await next();
  assert.equal(await pending, 'ready');
  calls = 0;
  const cancelled = assert.rejects(run(parent.signal), value => value === reason);
  await next();
  parent.abort(reason);
  await cancelled;
  t.mock.timers.tick(20_000);
  await next();
  assert.equal(calls, 1);
});

test('research transport stops on authentication, input, parse, empty and unknown errors', async t => {
  clock(t);
  const failures = [
    ...[400, 401, 403, 404, 412, 422].map(status => new ResearchHttpError(status, new Headers(), 'invalid')),
    new SyntaxError('JSON contained timeout text'), new TypeError('invalid URL'),
    new Error('research_response_invalid'), new Error('research_response_empty')
  ];
  for (const error of failures) {
    let calls = 0;
    await assert.rejects(retryResearchRequest(async () => {calls++; throw error;}, options()), value => value === error);
    assert.equal(calls, 1);
  }
});

test('each research attempt has a fresh timeout even when a transport ignores abort', async t => {
  clock(t, 0);
  const signals = [], releases = [];
  const pending = retryResearchRequest(signal => {
    signals.push(signal);
    return new Promise(resolve => releases.push(resolve));
  }, options()).catch(error => error);
  await next();
  for (const delay of [1000, 2000, 4000]) {
    t.mock.timers.tick(100);
    await next();
    assert.equal(signals.at(-1).aborted, true);
    t.mock.timers.tick(delay);
    await next();
    assert.equal(signals.at(-1).aborted, false);
  }
  t.mock.timers.tick(100);
  await next();
  assert.equal((await pending).name, 'TimeoutError');
  assert.equal(signals.length, 4);
  assert.equal(new Set(signals).size, 4);
  for (const release of releases) release('late');
  await next();
});

test('stalled research bodies are cancelled before retry and late output is never published', async t => {
  clock(t, 0);
  let calls = 0, cancelled = 0;
  const pending = retryResearchRequest(signal => {
    const response = ++calls === 1
      ? new Response(new ReadableStream({cancel() {cancelled++;}}))
      : new Response('complete');
    return readResearchResponseBytes(response, signal, {maxBytes: 100, missingBody: 'missing', tooLarge: 'large'});
  }, options());
  await next();
  t.mock.timers.tick(100);
  await next();
  assert.equal(cancelled, 1);
  t.mock.timers.tick(1000);
  await next();
  assert.equal((await pending).toString(), 'complete');
  assert.equal(calls, 2);
});

test('research caller abort preserves its reason in flight and prevents pre-aborted requests', async () => {
  const parent = new AbortController(), reason = {code: 'caller_stopped'};
  let calls = 0;
  const operation = () => {calls++; return new Promise(() => {});};
  const failure = assert.rejects(retryResearchRequest(operation, {...options(), signal: parent.signal}), error => error === reason);
  await next();
  parent.abort(reason);
  await failure;
  await assert.rejects(retryResearchRequest(operation, {...options(), signal: parent.signal}), error => error === reason);
  assert.equal(calls, 1);
});
