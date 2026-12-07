import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const bundleOptions = {platform: 'node', external: ['p-retry'], tempDir: '.runtime/test-bundles'};
const {listRemoteModels} = await importTypeScriptModule('src/main/services/remote-model-catalog.ts', bundleOptions);
const {probeNvidiaTtfb} = await importTypeScriptModule('src/main/services/langchain-nvidia-probe.ts', bundleOptions);
const immediate = () => new Promise(resolve => setImmediate(resolve));
const probeInput = {provider: {type: 'nvidia', endpoint: 'https://fixture.invalid/v1'}, modelId: 'fixture-model',
  modelOptions: {}, prompt: 'Reply OK.', apiKey: 'fixture-key', logService: null};

test('model catalog retries HTTP, transport and body failures with Retry-After and fresh deadlines', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  const signals = [];
  const pending = listRemoteModels({endpoint: 'https://fixture.invalid/v1', apiKey: null,
    fetchImpl: async (_url, init) => {
      signals.push(init.signal);
      if (signals.length === 1) return new Response('busy', {status: 503, headers: {'Retry-After': '5'}});
      if (signals.length === 2) throw new TypeError('fetch failed');
      if (signals.length === 3) return new Response(new ReadableStream({start(controller) {
        controller.error(new TypeError('connection error'));
      }}));
      return Response.json({data: [{id: 'ready'}]});
    }});
  await immediate();
  for (const [index, delay] of [5_000, 3_000, 6_000].entries()) {
    if (index === 0) {t.mock.timers.tick(3_500); await immediate();}
    t.mock.timers.tick((index === 0 ? 1_500 : delay) - 1);
    await immediate();
    assert.equal(signals.length, index + 1);
    t.mock.timers.tick(1);
    await immediate();
    assert.equal(signals.length, index + 2);
  }
  assert.deepEqual((await pending).models, [{id: 'ready', ownedBy: null}]);
  assert.equal(new Set(signals).size, 4);
});

test('model catalog keeps terminal HTTP/schema failures and caller cancellation terminal', async t => {
  for (const response of [new Response('bad request', {status: 400}), new Response('unauthorized', {status: 401}),
    new Response('missing', {status: 404}), new Response('{'), Response.json({unknown: []})]) {
    let calls = 0;
    await assert.rejects(listRemoteModels({endpoint: 'https://fixture.invalid/v1', apiKey: null,
      fetchImpl: async () => {calls++; return response;}}), error => error.retryable === false);
    assert.equal(calls, 1);
  }
  t.mock.timers.enable({apis: ['setTimeout']});
  const controller = new AbortController(), reason = new Error('catalog cancelled');
  let calls = 0;
  const pending = listRemoteModels({endpoint: 'https://fixture.invalid/v1', apiKey: null, signal: controller.signal,
    fetchImpl: async () => {calls++; return new Response('busy', {status: 429, headers: {'Retry-After': '60'}});}});
  const rejected = assert.rejects(pending, error => error === reason);
  await immediate();
  controller.abort(reason);
  await rejected;
  t.mock.timers.tick(120_000);
  await immediate();
  assert.equal(calls, 1);
});

test('NVIDIA direct probe retries three transient failures and closes its successful stream', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0, cancelled = 0;
  const signals = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    signals.push(init.signal);
    if (++calls <= 3) return new Response('busy', {status: 504});
    return new Response(new ReadableStream({start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n'));
    }, cancel() {cancelled++;}}), {headers: {'Content-Type': 'text/event-stream'}});
  });
  const pending = probeNvidiaTtfb(probeInput);
  await immediate();
  for (const [index, delay] of [1_500, 3_000, 6_000].entries()) {
    assert.equal(calls, index + 1);
    t.mock.timers.tick(delay);
    await immediate();
  }
  assert.equal(typeof (await pending).latencyMs, 'number');
  assert.equal(calls, 4);
  assert.equal(new Set(signals).size, 4);
  assert.equal(cancelled, 1);
});

test('NVIDIA probe gives each attempt a fresh deadline and stops after three retries', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    return await new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true});
    });
  });
  const pending = probeNvidiaTtfb({...probeInput, options: {timeoutMs: 25}});
  const rejected = assert.rejects(pending, error => error.code === 'provider_request_timeout');
  await immediate();
  for (const [index, backoff] of [1_500, 3_000, 6_000, 0].entries()) {
    assert.equal(calls, index + 1);
    t.mock.timers.tick(25);
    await immediate();
    if (backoff) {t.mock.timers.tick(backoff); await immediate();}
  }
  await rejected;
  assert.equal(calls, 4);
});

for (const bodyFailure of ['timeout', 'network']) {
  test(`NVIDIA probe retains HTTP 401 when its error body fails with ${bodyFailure}`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    t.mock.method(Math, 'random', () => 0.5);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      return new Response(new ReadableStream({start(controller) {
        controller.enqueue(new TextEncoder().encode('unauthorized'));
        if (bodyFailure === 'network') controller.error(new TypeError('connection error'));
        else init.signal.addEventListener('abort', () => controller.error(init.signal.reason), {once: true});
      }}), {status: 401});
    });
    const pending = probeNvidiaTtfb({...probeInput, options: {timeoutMs: 25}}).catch(error => error);
    await immediate();
    for (const backoff of [1_500, 3_000, 6_000, 0]) {
      if (bodyFailure === 'timeout') {t.mock.timers.tick(25); await immediate();}
      if (backoff) {t.mock.timers.tick(backoff); await immediate();}
    }
    const error = await pending;
    assert.equal(error.code, 'provider_http_error');
    assert.equal(error.retryable, false);
    assert.equal(error.cause?.status, 401);
    assert.match(error.message, /HTTP 401/u);
    t.mock.timers.tick(20_000);
    await immediate();
    assert.equal(calls, 1);
  });
}

test('NVIDIA probe preserves caller cancellation while reading an HTTP error body', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const controller = new AbortController(), reason = new Error('probe cancelled');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    return new Response(new ReadableStream({start(body) {
      init.signal.addEventListener('abort', () => body.error(init.signal.reason), {once: true});
    }}), {status: 401});
  });
  const pending = probeNvidiaTtfb({...probeInput, options: {signal: controller.signal}});
  const rejected = assert.rejects(pending, error => error === reason);
  await immediate();
  controller.abort(reason);
  await rejected;
  t.mock.timers.tick(60_000);
  await immediate();
  assert.equal(calls, 1);
});
