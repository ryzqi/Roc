import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const api = await importTypeScriptModule('scripts/research/download-asset.ts', {platform: 'node'});
const content = Buffer.from('ok');
const digest = createHash('sha256').update(content).digest('hex');

async function fixture(t, handler) {
  const root = await mkdtemp('/private/tmp/roc-runtime-retry-');
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, {recursive: true, force: true});
  });
  return {root, target: join(root, 'asset'), url: `http://127.0.0.1:${server.address().port}/asset`};
}

function accelerateBackoff(t, onWait = () => {}) {
  t.mock.method(Math, 'random', () => 0.5);
  const schedule = globalThis.setTimeout;
  const waits = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if ([1500, 3000, 3500, 5000, 6000, 58_500].includes(delay)) {
      waits.push(delay);
      onWait();
      return schedule(callback, 0, ...args);
    }
    return schedule(callback, delay, ...args);
  });
  return waits;
}

function success(request, response) {
  const [,start,end] = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range);
  response.writeHead(206, {'Content-Range': `bytes ${start}-${end}/2`, ETag: '"pinned"'});
  response.end(content.subarray(Number(start), Number(end) + 1));
}

test('runtime asset probe and each resumable range get three retries with exponential jitter', async t => {
  const waits = accelerateBackoff(t);
  const calls = {probe: 0, chunk: 0};
  const f = await fixture(t, (request, response) => {
    const phase = request.headers.range === 'bytes=0-0' ? 'probe' : 'chunk';
    if (++calls[phase] <= 3) {response.writeHead(503); response.end(); return;}
    success(request, response);
  });
  await api.downloadVerified(f.url, digest, f.target, {expectedSize: 2});
  assert.deepEqual(calls, {probe: 4, chunk: 4});
  assert.deepEqual(waits, [1500, 3000, 6000, 1500, 3000, 6000]);
  assert.deepEqual(await readFile(f.target), content);
});

test('runtime asset range exhaustion stops after four attempts and preserves only resumable metadata', async t => {
  const waits = accelerateBackoff(t);
  let calls = 0;
  const f = await fixture(t, (_request, response) => {calls++; response.writeHead(504); response.end();});
  await assert.rejects(api.downloadRanges({url: f.url, size: 2, etag: '"pinned"'}, f.target, {workers: 1}),
    {statusCode: 504, code: 'research_download_http_status'});
  assert.equal(calls, 4);
  assert.deepEqual(waits, [1500, 3000, 6000]);
  await assert.rejects(readFile(f.target), {code: 'ENOENT'});
  assert.deepEqual(await readdir(`${f.target}.parts`), ['source.json']);
});

test('runtime asset requests honor Retry-After and cancellation stops a pending retry', async t => {
  const controller = new AbortController();
  let cancel = false, calls = 0;
  const waits = accelerateBackoff(t, () => {if (cancel) queueMicrotask(() => controller.abort());});
  const f = await fixture(t, (request, response) => {
    if (++calls === 1 || cancel) {response.writeHead(429, {'Retry-After': cancel ? '60' : '5'}); response.end(); return;}
    success(request, response);
  });
  await api.probe(f.url);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [3500, 1500]);
  cancel = true;
  await assert.rejects(api.probe(f.url, controller.signal), {code: 'research_download_cancelled'});
  assert.equal(calls, 3);
  assert.deepEqual(waits, [3500, 1500, 58_500]);
});

test('runtime asset malformed ranges and nontransient HTTP errors fail without retries', async t => {
  accelerateBackoff(t, () => assert.fail('terminal responses must not retry'));
  let calls = 0;
  const f = await fixture(t, (_request, response) => {
    calls++;
    response.writeHead(calls === 1 ? 416 : 206, calls === 1 ? {} : {'Content-Range': 'bytes 0-1/2'});
    response.end();
  });
  await assert.rejects(api.probe(f.url), {statusCode: 416});
  await assert.rejects(api.probe(f.url), /research_download_range_required/u);
  assert.equal(calls, 2);
});
