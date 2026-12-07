import assert from 'node:assert/strict';
import {test} from 'node:test';
import {HumanMessage} from '@langchain/core/messages';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const api = await importTypeScriptModule('src/main/services/langchain-model-factory.ts', {
  platform: 'node', external: ['@langchain/*', 'p-retry'], tempDir: '.runtime/test-bundles'
});
const factory = new api.LangChainModelFactory({}, {getProviderSecret: async () => 'fixture-key'});
const immediate = () => new Promise(resolve => setImmediate(resolve));

function provider(type, modelId = 'fixture-model') {
  return {id: 'fixture', name: 'Fixture', type, enabled: true, endpoint: 'https://fixture.invalid/v1',
    credentialRef: 'secret:fixture', models: [{id: modelId, enabled: true, options: {}}]};
}

function streamingBody(anthropic) {
  if (!anthropic) return 'data: ' + JSON.stringify({id: 'fixture', object: 'chat.completion.chunk', model: 'fixture-model',
    choices: [{index: 0, delta: {role: 'assistant', content: 'ready'}, finish_reason: 'stop'}]}) + '\n\ndata: [DONE]\n\n';
  const message = {id: 'fixture', type: 'message', role: 'assistant', model: 'fixture-model',
    content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 1, output_tokens: 0}};
  return [
    {type: 'message_start', message},
    {type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}},
    {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: 'ready'}},
    {type: 'content_block_stop', index: 0},
    {type: 'message_delta', delta: {stop_reason: 'end_turn', stop_sequence: null}, usage: {output_tokens: 1}},
    {type: 'message_stop'}
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function successResponse(request, anthropic) {
  if (request.stream) return new Response(streamingBody(anthropic), {headers: {'content-type': 'text/event-stream'}});
  const payload = anthropic ? {id: 'fixture', type: 'message', role: 'assistant', model: 'fixture-model',
    content: [{type: 'text', text: 'ready'}], stop_reason: 'end_turn', stop_sequence: null,
    usage: {input_tokens: 1, output_tokens: 1}} : {id: 'fixture', object: 'chat.completion', model: 'fixture-model',
    choices: [{index: 0, message: {role: 'assistant', content: 'ready'}, finish_reason: 'stop'}]};
  return Response.json(payload);
}

async function advanceRetries(t, count) {
  await immediate();
  assert.equal(count(), 1);
  for (const [index, delay] of [1_500, 3_000, 6_000].entries()) {
    t.mock.timers.tick(delay - 1);
    await immediate();
    assert.equal(count(), index + 1);
    t.mock.timers.tick(1);
    await immediate();
    assert.equal(count(), index + 2);
  }
}

for (const type of ['openai_compatible', 'openrouter', 'nvidia', 'llama_cpp', 'anthropic_compatible']) {
  for (const streaming of [false, true]) {
    test(`${type} invoke streaming=${streaming} retries three HTTP 503s before success`, async t => {
      t.mock.timers.enable({apis: ['setTimeout']});
      t.mock.method(Math, 'random', () => 0.5);
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async (_input, init) => {
        if (++calls <= 3) return Response.json({error: {type: 'overloaded_error', message: 'temporarily unavailable'}}, {status: 503});
        return successResponse(JSON.parse(init.body), type === 'anthropic_compatible');
      });
      const {model} = await factory.createModelForProvider(provider(type), 'fixture-model', {streaming});
      // Tokenizer assets are unrelated network traffic; keep this fixture at the model HTTP seam.
      if (model.completions) t.mock.method(model.completions, 'getNumTokens', async () => 1);
      const result = model.invoke('Reply ready.');
      await advanceRetries(t, () => calls);
      const message = await result;
      assert.match(JSON.stringify(message.content), /ready/u);
      assert.equal(calls, 4);
    });
  }
}

test('public streaming recovers before output and never replays a partial stream', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls <= 3) throw new TypeError('fetch failed');
    let reads = 0;
    const bytes = new TextEncoder().encode('data: ' + JSON.stringify({id: 'fixture', object: 'chat.completion.chunk',
      model: 'fixture-model', choices: [{index: 0, delta: {role: 'assistant', content: 'partial'}, finish_reason: null}]}) + '\n\n');
    return new Response(new ReadableStream({pull(controller) {
      if (++reads === 1) controller.enqueue(bytes);
      else controller.error(new TypeError('terminated'));
    }}, {highWaterMark: 0}), {headers: {'content-type': 'text/event-stream'}});
  });
  const {model} = await factory.createModelForProvider(provider('openai_compatible'), 'fixture-model');
  const output = [];
  const result = (async () => {
    for await (const chunk of await model.stream('Reply ready.')) output.push(chunk.content);
  })();
  const rejected = assert.rejects(result, error => error.code === 'provider_stream_terminated' || /terminated/u.test(error.message));
  await advanceRetries(t, () => calls);
  await rejected;
  assert.deepEqual(output.filter(Boolean), ['partial']);
  assert.equal(calls, 4);
});

for (const recovers of [true, false]) {
  test(`Responses streaming invoke retries before its first chunk, recovers=${recovers}`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    t.mock.method(Math, 'random', () => 0.5);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.match(String(url), /\/responses$/u);
      assert.equal(JSON.parse(init.body).stream, true);
      if (++calls <= 3 || !recovers) return Response.json({error: {message: 'busy'}}, {status: 503});
      const event = {type: 'response.output_text.delta', sequence_number: 0, item_id: 'fixture-message',
        output_index: 0, content_index: 0, delta: 'ready'};
      return new Response(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        {headers: {'content-type': 'text/event-stream'}});
    });
    const {model} = await factory.createModelForProvider(provider('openai_compatible', 'gpt-5.4-pro'), 'gpt-5.4-pro');
    const pending = model.invoke('Reply ready.').then(message => ({message}), error => ({error}));
    await advanceRetries(t, () => calls);
    const outcome = await pending;
    if (recovers) assert.match(JSON.stringify(outcome.message?.content), /ready/u);
    else assert.equal(outcome.error?.status, 503);
    assert.equal(calls, 4);
  });
}

for (const firstEvent of [
  {type: 'response.created', sequence_number: 0, response: {id: 'fixture-response'}},
  {type: 'response.output_text.delta', sequence_number: 0, item_id: 'fixture-message',
    output_index: 0, content_index: 0, delta: 'partial'}
]) {
  for (const mode of ['invoke', 'stream']) {
    test(`Responses ${mode} never replays after ${firstEvent.type}`, async t => {
      t.mock.timers.enable({apis: ['setTimeout']});
      t.mock.method(Math, 'random', () => 0.5);
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        let reads = 0;
        return new Response(new ReadableStream({pull(controller) {
          if (++reads === 1) controller.enqueue(new TextEncoder().encode(
            `event: ${firstEvent.type}\ndata: ${JSON.stringify(firstEvent)}\n\n`));
          else controller.error(new TypeError('terminated'));
        }}, {highWaterMark: 0}), {headers: {'content-type': 'text/event-stream'}});
      });
      const {model} = await factory.createModelForProvider(provider('openai_compatible', 'gpt-5.4-pro'), 'gpt-5.4-pro');
      const output = [];
      const pending = mode === 'invoke'
        ? model.invoke('Reply ready.', {callbacks: [{handleLLMNewToken: token => {output.push(token);}}]})
        : (async () => {
          for await (const chunk of await model.stream('Reply ready.')) output.push(chunk.content);
        })();
      const rejected = assert.rejects(pending,
        error => error.code === 'provider_stream_terminated' || /terminated/u.test(error.message));
      await immediate();
      for (const delay of [1_500, 3_000, 6_000]) {t.mock.timers.tick(delay); await immediate();}
      await rejected;
      assert.ok(output.length > 0, 'the first chunk must have reached the consumer or token callback');
      if (firstEvent.type === 'response.output_text.delta') assert.match(JSON.stringify(output), /partial/u);
      assert.equal(calls, 1);
    });
  }
}

test('Anthropic native model events retry the handshake and retain event streaming', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    if (++calls <= 3) return Response.json({error: {type: 'overloaded_error', message: 'temporarily unavailable'}}, {status: 529});
    return successResponse(JSON.parse(init.body), true);
  });
  const {model} = await factory.createModelForProvider(provider('anthropic_compatible'), 'fixture-model');
  const result = (async () => {
    const events = [];
    for await (const event of model._streamChatModelEvents([new HumanMessage('Reply ready.')], {})) events.push(event);
    return events;
  })();
  await advanceRetries(t, () => calls);
  assert.match(JSON.stringify(await result), /ready/u);
});

test('models stop on authentication failure or caller cancellation during backoff', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let calls = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({error: {message: 'unauthorized'}}, {status: 401});
  });
  const {model} = await factory.createModelForProvider(provider('openai_compatible'), 'fixture-model', {streaming: false});
  await assert.rejects(model.invoke('Reply ready.'), error => error.status === 401);
  assert.equal(calls, 1);
  fetchMock.mock.mockImplementation(async () => {
    calls++;
    throw new TypeError('fetch failed');
  });
  const controller = new AbortController();
  const result = model.invoke('Reply ready.', {signal: controller.signal});
  const rejected = assert.rejects(result);
  await immediate();
  assert.equal(calls, 2);
  controller.abort();
  await rejected;
  t.mock.timers.tick(20_000);
  await immediate();
  assert.equal(calls, 2);
});
