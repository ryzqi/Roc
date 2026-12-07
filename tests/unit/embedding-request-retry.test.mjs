import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const api = await importTypeScriptModule('src/main/plugins/research/embedding-client.ts', { platform: 'node' });
after(() => api.dispose?.());

const config = {
  id: 'fixture', name: 'fixture', baseUrl: 'https://fixture.invalid/v1',
  model: 'fixture', dimensions: 3, enabled: true
};
const input = { config, apiKey: 'fixture-key', texts: ['document'] };
const vectors = [[1, 2, 3]];
const success = () => Response.json({ data: [{ index: 0, embedding: vectors[0] }] });
const nextImmediate = () => new Promise(resolve => setImmediate(resolve));

test('embedding recovers from HTTP 504 after three exponential backoffs with jitter', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async () => {
    calls++;
    return calls < 4 ? new Response(null, { status: 504 }) : success();
  });
  const result = client.embed(input).catch(error => error);

  await nextImmediate();
  assert.equal(calls, 1);
  for (const [delayMs, expectedCalls] of [[1_500, 2], [3_000, 3], [6_000, 4]]) {
    t.mock.timers.tick(delayMs - 1);
    await nextImmediate();
    assert.equal(calls, expectedCalls - 1);
    t.mock.timers.tick(1);
    await nextImmediate();
    assert.equal(calls, expectedCalls);
  }
  assert.deepEqual(await result, vectors);
});

test('embedding stops after the initial request and three failed retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async () => {
    calls++;
    return new Response(null, { status: 504 });
  });
  const failure = assert.rejects(client.embed(input), { message: 'embedding_provider_http_504' });

  await nextImmediate();
  for (const [delayMs, expectedCalls] of [[1_000, 2], [2_000, 3], [4_000, 4]]) {
    t.mock.timers.tick(delayMs);
    await nextImmediate();
    assert.equal(calls, expectedCalls);
  }
  await failure;
  t.mock.timers.tick(20_000);
  await nextImmediate();
  assert.equal(calls, 4);
});

test('embedding preserves Retry-After through its SDK transport wrapper', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async () => ++calls === 1
    ? new Response(null, {status: 429, headers: {'Retry-After': '5'}}) : success());
  const result = client.embed(input);
  await nextImmediate();
  t.mock.timers.tick(3_500);
  await nextImmediate();
  t.mock.timers.tick(1_499);
  await nextImmediate();
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await nextImmediate();
  assert.deepEqual(await result, vectors);
  assert.equal(calls, 2);
});

test('embedding retries transient HTTP and network failures', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  const failures = [
    ...[408, 425, 429, 500, 503, 599].map(status => () => new Response(null, { status })),
    () => { throw new TypeError('fetch failed'); },
    () => { throw new TypeError('terminated', { cause: { code: 'ECONNRESET' } }); }
  ];
  for (const fail of failures) {
    let calls = 0;
    const client = new api.OpenAICompatibleEmbeddingClient(async () => ++calls === 1 ? fail() : success());
    const result = client.embed(input).catch(error => error);
    await nextImmediate();
    assert.equal(calls, 1);
    t.mock.timers.tick(1_000);
    await nextImmediate();
    assert.equal(calls, 2);
    assert.deepEqual(await result, vectors);
  }
});

test('embedding does not retry authentication, input limits, or invalid responses', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cases = [
    ...[400, 401, 403, 404, 422].map(status => ({
      response: () => Response.json({ error: { message: 'invalid request' } }, { status }),
      code: `embedding_provider_http_${status}`
    })),
    {
      response: () => Response.json({ error: { code: 'context_length_exceeded' } }, { status: 400 }),
      code: 'embedding_provider_input_limit'
    },
    { response: () => new Response(null, { status: 413 }), code: 'embedding_provider_input_limit' },
    { response: () => new Response('invalid json'), code: 'embedding_provider_response_invalid' },
    { response: () => Response.json({}), code: 'embedding_provider_response_invalid' },
    { response: () => Response.json({ data: [] }), code: 'embedding_provider_count_mismatch' },
    {
      response: () => Response.json({ data: [{ index: 0, embedding: [1] }] }),
      code: 'embedding_provider_dimensions_mismatch'
    },
    {
      response: () => Response.json({ data: [{ index: 1, embedding: [1, 2, 3] }] }),
      code: 'embedding_provider_index_invalid'
    }
  ];
  for (const { response, code } of cases) {
    let calls = 0, settled = false;
    const client = new api.OpenAICompatibleEmbeddingClient(async () => { calls++; return response(); });
    const result = client.embed(input).then(
      value => { settled = true; return value; },
      error => { settled = true; return error; }
    );
    await nextImmediate();
    assert.equal(settled, true, code);
    assert.equal(calls, 1, code);
    assert.equal((await result).message, code);
  }
});

test('embedding cancellation during backoff preserves the caller reason and stops retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController(), reason = new Error('cancel-embedding-backoff');
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async () => {
    calls++;
    return new Response(null, { status: 504 });
  });
  const failure = assert.rejects(client.embed({ ...input, signal: controller.signal }), error => error === reason);
  await nextImmediate();
  assert.equal(calls, 1);
  controller.abort(reason);
  await failure;
  t.mock.timers.tick(20_000);
  await nextImmediate();
  assert.equal(calls, 1);
});

test('embedding never sends a pre-aborted request', async () => {
  const reason = new Error('embedding-already-cancelled');
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async () => { calls++; return success(); });
  await assert.rejects(client.embed({ ...input, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(calls, 0);
});

test('dimension probes use the same transient retry policy', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  let calls = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async (_url, request) => {
    assert.deepEqual(JSON.parse(request.body).input, ['dimension probe']);
    return ++calls === 1 ? new Response(null, { status: 503 }) : success();
  });
  const result = client.probeDimensions({
    baseUrl: config.baseUrl, model: config.model, apiKey: input.apiKey
  }).catch(error => error);
  await nextImmediate();
  t.mock.timers.tick(1_000);
  await nextImmediate();
  assert.equal(await result, 3);
  assert.equal(calls, 2);
});
