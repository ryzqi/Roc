import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const api=await importTypeScriptModule('src/main/plugins/research/embedding-client.ts',{platform:'node'});
after(()=>api.dispose?.());
const config={id:'fixture',name:'fixture',baseUrl:'https://fixture.invalid/v1',model:'fixture',dimensions:3,enabled:true};
const input={config,apiKey:'fixture-key',texts:['first document','second document']};

for (const stalledAt of ['headers', 'body']) {
  test(`embedding retries a stalled ${stalledAt} with a fresh deadline for every attempt`, { timeout: 1_000 }, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(Math, 'random', () => 0);
    const abortedAttempts = [];
    let cancelledBodies = 0;
    const client = new api.OpenAICompatibleEmbeddingClient(async (_url, request) => {
      const aborted = new Promise(resolve => {
        request.signal.addEventListener('abort', () => resolve(request.signal.reason), { once: true });
      });
      abortedAttempts.push(aborted);
      if (stalledAt === 'headers') return await aborted.then(reason => { throw reason; });
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); },
        cancel() { cancelledBodies++; }
      }));
    }, 20);
    const failure = assert.rejects(client.embed(input), { message: 'embedding_provider_timeout' });
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(abortedAttempts.length, attempt + 1);
      await abortedAttempts[attempt];
      await new Promise(resolve => setImmediate(resolve));
      if (attempt < 3) t.mock.timers.tick(1_000 * 2 ** attempt);
    }
    await failure;
    if (stalledAt === 'body') assert.equal(cancelledBodies, 4);
  });
}

test('embedding retains terminal HTTP 400 when the optional error body times out', {timeout: 1_000}, async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0);
  const attempts = [];
  let cancelledBodies = 0;
  const client = new api.OpenAICompatibleEmbeddingClient(async (_url, request) => {
    attempts.push(new Promise(resolve => request.signal.addEventListener('abort', resolve, {once: true})));
    return new Response(new ReadableStream({cancel() {cancelledBodies++;}}), {status: 400});
  }, 20);
  const result = client.embed(input).then(value => ({value}), error => ({error}));
  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
    if (attempts[attempt]) await attempts[attempt];
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(8_000);
  }
  const outcome = await result;
  assert.equal(attempts.length, 1, 'a known bad request must not become a retryable body timeout');
  assert.equal(outcome.error?.message, 'embedding_provider_http_400');
  assert.equal(cancelledBodies, 1);
});

test('external cancellation preserves caller reason and does not wait for the provider deadline',{timeout:500},async()=>{
  const controller=new AbortController(),reason=new Error('caller-cancelled');
  const client=new api.OpenAICompatibleEmbeddingClient(async()=>new Response(new ReadableStream({
    start(){setTimeout(()=>controller.abort(reason),10);}
  })),5000);
  await assert.rejects(()=>client.embed({...input,signal:controller.signal}),error=>error===reason);
});

test('external cancellation of embedding headers is never retried',{timeout:500},async()=>{
  const controller=new AbortController(),reason=new Error('external-request-cancelled');
  let calls=0;
  const client=new api.OpenAICompatibleEmbeddingClient(async(_url,init)=>{
    calls++;
    return await new Promise((_resolve,reject)=>{
      init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
      controller.abort(reason);
    });
  },5000);
  await assert.rejects(()=>client.embed({...input,signal:controller.signal}),error=>error===reason);
  assert.equal(calls,1);
});

test('bounded provider budget accepts a slow successful response and does not retry it',async()=>{
  let calls=0;
  const client=new api.OpenAICompatibleEmbeddingClient(async()=>{
    calls++;
    await new Promise(resolve=>setTimeout(resolve,30));
    return Response.json({data:[{index:0,embedding:[1,2,3]},{index:1,embedding:[3,2,1]}]});
  },100);
  assert.deepEqual(await client.embed(input),[[1,2,3],[3,2,1]]);
  assert.equal(calls,1);
});

test('SDK transport preserves configured endpoints, input bytes and vector order', async () => {
  for (const baseUrl of ['https://fixture.invalid/v1/', 'https://fixture.invalid/v1/embeddings/']) {
    const texts = ['first\nline', '第二段'];
    const client = new api.OpenAICompatibleEmbeddingClient(async (url, init) => {
      assert.equal(url, 'https://fixture.invalid/v1/embeddings');
      assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
        authorization: 'Bearer fixture-key', 'content-type': 'application/json'
      });
      assert.deepEqual(JSON.parse(init.body), {model: 'fixture', input: texts, encoding_format: 'float'});
      return new Response(JSON.stringify({data: [{index: 1, embedding: [3, 2, 1]}, {index: 0, embedding: [1, 2, 3]}]}));
    });
    assert.deepEqual(await client.embed({...input, config: {...config, baseUrl}, texts}), [[1, 2, 3], [3, 2, 1]]);
  }
});

test('SDK transport rejects duplicate indices and extra rows before indexing', async () => {
  for (const [indices, code] of [
    [[0, 0], 'embedding_provider_index_invalid'],
    [[0, 1, 2], 'embedding_provider_count_mismatch']
  ]) {
    const client = new api.OpenAICompatibleEmbeddingClient(async () =>
      Response.json({data: indices.map(index => ({index, embedding: [1, 2, 3]}))}));
    await assert.rejects(() => client.embed(input), {message: code});
  }
});

test('SDK transport stops reading an oversized provider body', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let cancelled = false;
  const client = new api.OpenAICompatibleEmbeddingClient(async () =>
    new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); },
      cancel() { cancelled = true; }
    })));
  await assert.rejects(() => client.embed(input), {message: 'embedding_provider_response_too_large'});
  assert.equal(cancelled, true);
});
