import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let HuggingFaceDownloader, ZenodoTransport, hfDownloadReceiptSchema;
before(async () => {
  const options = {platform: 'node', tempDir: '.runtime/tmp'};
  [{HuggingFaceDownloader}, {ZenodoTransport}, {hfDownloadReceiptSchema}] = await Promise.all([
    importTypeScriptModule('src/main/plugins/research/huggingface-downloader.ts', options),
    importTypeScriptModule('src/main/plugins/research/zenodo-transport.ts', options),
    importTypeScriptModule('src/shared/schemas/research-huggingface-downloads.ts', options)
  ]);
});

const immediate = () => new Promise(resolve => setImmediate(resolve));
async function flush() {for (let step = 0; step < 10; step++) await immediate();}
async function until(predicate) {
  for (let step = 0; step < 2000 && !predicate(); step++) await immediate();
  assert.ok(predicate(), 'expected request or cleanup did not occur');
  await flush();
}
function timers(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-07T00:00:00Z')});
  t.mock.method(Math, 'random', () => 0.5);
}
function governor() {
  const state = {active: 0, failures: []};
  return Object.assign(state, {
    async acquire(_host, signal) {signal.throwIfAborted(); state.active++; return () => {state.active--;};},
    failure(_host, retryAfterMs) {state.failures.push(retryAfterMs);}, responseLimits() {}, success() {}
  });
}
function failedResponse(status, cancel, retryAfter = '0') {
  return new Response(new ReadableStream({cancel}), {status, headers: {'retry-after': retryAfter}});
}
const bytes = Buffer.from('isolated test bytes');
async function downloadScene(fetcher) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-retry-hf-'));
  const policy = governor();
  const file = {path: 'file.bin', size: bytes.length,
    blobId: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), lfs: null};
  const progress = {receipt: {observation: {request: {kind: 'dataset', repo: 'fixture/download', revision: 'a'.repeat(40)}},
    request: {maxBytes: bytes.length}, lastRecordedTransferredBytes: 0, verifiedBytes: 0, requests: [], files: []}, save() {}};
  return {directory, policy, progress,
    run: (signal = new AbortController().signal) => new HuggingFaceDownloader(policy, fetcher)
      .download(file, 0, directory, progress, signal, () => {}),
    dispose: () => rm(directory, {recursive: true, force: true})};
}

test('HF retries 408/425/429 with jitter, cleans failed bodies, and commits only verified bytes', async t => {
  timers(t);
  let calls = 0, cancelled = 0;
  const f = await downloadScene(async () => ++calls <= 3 ? failedResponse([408, 425, 429][calls - 1],
    () => {cancelled++; throw new Error('cancel failed');}) : new Response(bytes));
  try {
    const result = f.run();
    await until(() => cancelled === 1);
    for (const [index, delayMs] of [1500, 3000, 6000].entries()) {
      t.mock.timers.tick(delayMs - 1); await flush(); assert.equal(calls, index + 1);
      t.mock.timers.tick(1); await until(() => calls === index + 2 && f.policy.active === 0);
    }
    await result;
    assert.equal(cancelled, 3);
    assert.equal(f.progress.receipt.requests.length, 4);
    assert.equal(f.progress.receipt.lastRecordedTransferredBytes, bytes.length);
    assert.deepEqual(await readdir(f.directory), ['file-0']);
    assert.deepEqual(await readFile(join(f.directory, 'file-0')), bytes);
  } finally {await f.dispose();}
});

test('HF retries network and timeout before bytes; a broken partial stream is never replayed', async t => {
  timers(t);
  let calls = 0;
  const f = await downloadScene(async () => {
    calls++;
    if (calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) throw new DOMException('request timed out', 'TimeoutError');
    return new Response(bytes);
  });
  try {
    const result = f.run();
    await until(() => calls === 1 && f.policy.active === 0);
    t.mock.timers.tick(1500); await until(() => calls === 2 && f.policy.active === 0);
    t.mock.timers.tick(3000); await result;
    assert.equal(calls, 3); assert.equal(f.policy.active, 0);
  } finally {await f.dispose();}
  let partialCalls = 0, chunks = 0;
  const partial = await downloadScene(async () => {
    partialCalls++;
    return new Response(new ReadableStream({pull(controller) {
      if (chunks++ === 0) controller.enqueue(bytes.subarray(0, 5));
      else controller.error(new TypeError('fetch failed: signed URL must stay private'));
    }}));
  });
  try {
    await assert.rejects(partial.run(), /fetch failed/);
    assert.equal(partialCalls, 1);
    assert.equal(partial.progress.receipt.lastRecordedTransferredBytes, 5);
    assert.equal(partial.progress.receipt.requests[0].errorCode, 'research_hf_download_transport_failed');
    assert.doesNotMatch(JSON.stringify(partial.progress.receipt), /signed URL/);
    assert.deepEqual(await readdir(partial.directory), []);
  } finally {await partial.dispose();}
});

test('HF Retry-After is a minimum and cancellation interrupts backoff and a stalled body', async t => {
  timers(t);
  let calls = 0, cancelled = 0;
  const f = await downloadScene(async () => ++calls === 1 ? failedResponse(503, () => {cancelled++;},
    new Date(Date.now() + 5000).toUTCString()) : new Response(bytes));
  try {
    const result = f.run();
    await until(() => cancelled === 1);
    t.mock.timers.tick(3500); await flush();
    t.mock.timers.tick(1499); await flush(); assert.equal(calls, 1);
    t.mock.timers.tick(1); await result; assert.equal(calls, 2);
    assert.equal(f.progress.receipt.requests[0].retryAfterMs, 5000);
  } finally {await f.dispose();}
  for (const stalledBody of [false, true]) {
    let reached = false, bodyCancelled = false;
    const stopped = await downloadScene(async () => {
      reached = true;
      return stalledBody ? new Response(new ReadableStream({cancel() {bodyCancelled = true; return new Promise(() => {});}})) :
        failedResponse(429, () => {bodyCancelled = true;}, '120');
    });
    const controller = new AbortController(), reason = new Error('caller stopped');
    try {
      const rejected = assert.rejects(stopped.run(controller.signal), error => error === reason);
      await until(() => reached && (stalledBody || bodyCancelled));
      controller.abort(reason); await rejected;
      t.mock.timers.tick(120000); await flush();
      assert.equal(stopped.progress.receipt.requests.length, 1); assert.equal(bodyCancelled, true);
      assert.equal(stopped.policy.active, 0); assert.deepEqual(await readdir(stopped.directory), []);
    } finally {await stopped.dispose();}
  }
});

test('HF receipt schema can persist the full four-attempt redirect budget', () => {
  const receipt = {filePath: 'file.bin', host: 'huggingface.co', startedAt: '2026-12-07T00:00:00.000Z',
    endedAt: null, status: 503, retryAfterMs: null, errorCode: 'research_hf_download_http_503'};
  assert.equal(hfDownloadReceiptSchema.shape.requests.parse(Array.from({length: 20 * 6 * 4}, () => receipt)).length, 480);
  assert.equal(hfDownloadReceiptSchema.shape.requests.safeParse(Array.from({length: 481}, () => receipt)).success, false);
});

function zenodo(fetcher, policy = governor()) {
  return {transport: new ZenodoTransport({get: async () => 'isolated-credential'}, fetcher, policy), policy};
}
const request = (transport, method = 'GET', signal = new AbortController().signal, body) =>
  transport.request('sandbox', 'deposit/depositions/1', method, 200, signal, body);

test('Zenodo reads and immutable PUT retry at most four times and cancel failed response bodies', async t => {
  timers(t);
  for (const method of ['GET', 'PUT']) {
    let calls = 0, cancelled = 0;
    const {transport, policy} = zenodo(async (_url, init) => {
      calls++; assert.equal(init.method, method);
      if (method === 'PUT') assert.equal(init.body, '{"metadata":{}}');
      return failedResponse([408, 425, 429, 599][calls - 1], () => {cancelled++; return new Promise(() => {});});
    });
    const rejected = assert.rejects(request(transport, method, undefined, method === 'PUT' ? '{"metadata":{}}' : undefined),
      error => error.status === 599 && error.attempted && !error.message.includes('isolated-credential'));
    await until(() => cancelled === 1);
    for (const [index, delayMs] of [1500, 3000, 6000].entries()) {
      t.mock.timers.tick(delayMs); await until(() => cancelled === index + 2);
    }
    await rejected; assert.equal(calls, 4); assert.equal(policy.active, 0);
  }
});

test('Zenodo retries network and stalled-response timeout; cancels timed-out body before retry', async t => {
  timers(t);
  let calls = 0, cancelled = 0;
  const {transport, policy} = zenodo(async () => {
    calls++;
    if (calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) return new Response(new ReadableStream({cancel() {cancelled++;}}));
    return Response.json({ok: true});
  });
  const result = request(transport);
  await until(() => calls === 1 && policy.active === 0);
  t.mock.timers.tick(1500); await until(() => calls === 2);
  t.mock.timers.tick(30000); await until(() => cancelled === 1 && policy.active === 0);
  t.mock.timers.tick(3000); assert.deepEqual(await result, {ok: true});
  assert.equal(calls, 3); assert.equal(policy.active, 0);
});

test('Zenodo unsafe POST and consumed stream PUT never replay transient or uncertain failures', async () => {
  for (const method of ['POST', 'PUT']) {
    for (const failure of [408, 425, 429, 503, 'network', 'timeout']) {
      let calls = 0, cancelled = 0;
      const {transport, policy} = zenodo(async () => {
        calls++;
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure === 'timeout') throw new DOMException('request timed out', 'TimeoutError');
        return failedResponse(failure, () => {cancelled++;}, '120');
      });
      const body = method === 'POST' ? '{}' : new ReadableStream({start(controller) {controller.close();}});
      await assert.rejects(request(transport, method, undefined, body), error => error.attempted);
      assert.equal(calls, 1); assert.equal(cancelled, typeof failure === 'number' ? 1 : 0); assert.equal(policy.active, 0);
    }
  }
});

test('Zenodo Retry-After is respected and abort during backoff retains attempted uncertainty', async t => {
  timers(t);
  let calls = 0;
  const {transport} = zenodo(async () => ++calls === 1 ? failedResponse(429, () => {}, '5') : Response.json({ok: true}));
  const result = request(transport);
  await until(() => calls === 1);
  t.mock.timers.tick(3500); await flush();
  t.mock.timers.tick(1499); await flush(); assert.equal(calls, 1);
  t.mock.timers.tick(1); assert.deepEqual(await result, {ok: true});
  let stoppedCalls = 0;
  const stopped = zenodo(async () => {stoppedCalls++; return failedResponse(503, () => {}, '120');});
  const controller = new AbortController();
  const rejected = assert.rejects(request(stopped.transport, 'GET', controller.signal),
    error => error.code === 'research_zenodo_transport_unknown' && error.attempted);
  await until(() => stoppedCalls === 1);
  controller.abort(); await rejected;
  t.mock.timers.tick(120000); await flush(); assert.equal(stoppedCalls, 1); assert.equal(stopped.policy.active, 0);
});

test('Zenodo cancellation before dispatch retains a known unattempted outcome', async () => {
  let calls = 0;
  const {transport, policy} = zenodo(async () => {calls++; return Response.json({ok: true});});
  const controller = new AbortController();
  controller.abort(new Error('caller stopped'));
  await assert.rejects(request(transport, 'POST', controller.signal, '{}'),
    error => error.code === 'research_zenodo_transport_unknown' && error.attempted === false);
  assert.equal(calls, 0);
  assert.equal(policy.active, 0);
});
