import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api;
before(async () => {api = await importTypeScriptModule('scripts/research/download-asset.ts', {platform: 'node'});});
const deferred = () => {let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve};};
async function scene(handler) {
  const root = await mkdtemp('/private/tmp/roc-download-lifecycle-');
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {root, target: join(root, 'asset'), url: `http://127.0.0.1:${server.address().port}/asset`,
    close: async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, {recursive: true, force: true});}};
}

async function expectClosed(closed) {
  let timer;
  try {
    await Promise.race([closed.promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('download left the HTTP response open')), 1000);
    })]);
  } finally {clearTimeout(timer);}
}

const httpFailures = [
  [401, 'research_download_access_denied'],
  [403, 'research_download_access_denied'],
  [404, 'research_download_missing'],
  [429, 'research_download_rate_limited'],
  [503, 'research_download_http_status'],
  [416, 'research_download_http_status']
];
for (const [status, code] of httpFailures) {
  test(`probe preserves HTTP ${status}, closes the response and creates no target`, async t => {
    t.mock.method(Math, 'random', () => 0.5);
    const schedule = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
      schedule(callback, [1500, 3000, 6000].includes(delay) ? 0 : delay, ...args));
    const closed = deferred();
    let requests = 0;
    const f = await scene((request, response) => {
      requests++;
      assert.equal(request.headers.range, 'bytes=0-0');
      response.on('close', closed.resolve);
      // Keep the body open so closure must come from the downloader.
      response.writeHead(status, {'Content-Length': 1024}); response.flushHeaders();
    });
    try {
      await assert.rejects(api.downloadVerified(f.url, 'a'.repeat(64), f.target), {
        message: `${code}:${status}`, code, statusCode: status
      });
      await expectClosed(closed);
      assert.equal(requests, status === 429 || status === 503 ? 4 : 1);
      assert.deepEqual(await readdir(f.root), []);
    } finally {await f.close();}
  });
}

for (const [label, status, headers, body, code] of [
  ['HTTP 200 ignoring Range', 200, {}, '', 'research_download_range_required'],
  ['missing Content-Range', 206, {}, '', 'research_download_range_required'],
  ['wrong Content-Range', 206, {'Content-Range': 'bytes 0-1/2'}, '', 'research_download_range_required'],
  ['oversized probe body', 206, {'Content-Range': 'bytes 0-0/2'}, 'ab', 'research_download_size_invalid'],
  ['invalid redirect', 302, {}, '', 'research_download_incomplete']
]) {
  test(`probe rejects ${label} and closes the response without creating a target`, async () => {
    const closed = deferred();
    const f = await scene((_request, response) => {
      response.on('close', closed.resolve);
      response.writeHead(status, headers); response.flushHeaders();
      if (body) response.write(body);
    });
    try {
      await assert.rejects(api.downloadVerified(f.url, 'a'.repeat(64), f.target), {message: code});
      await expectClosed(closed);
      assert.deepEqual(await readdir(f.root), []);
    } finally {await f.close();}
  });
}

test('a redirected access denial closes both responses and creates no target', async () => {
  const redirectClosed = deferred(), deniedClosed = deferred();
  const f = await scene((request, response) => {
    if (request.url === '/asset') {
      response.on('close', redirectClosed.resolve);
      response.writeHead(302, {Location: '/denied'});
    } else {
      response.on('close', deniedClosed.resolve);
      response.writeHead(401);
    }
    response.flushHeaders();
  });
  try {
    await assert.rejects(api.downloadVerified(f.url, 'a'.repeat(64), f.target), {
      message: 'research_download_access_denied:401', code: 'research_download_access_denied', statusCode: 401
    });
    await Promise.all([expectClosed(redirectClosed), expectClosed(deniedClosed)]);
    assert.deepEqual(await readdir(f.root), []);
  } finally {await f.close();}
});

for (const [status, code] of httpFailures) {
  test(`chunks preserve HTTP ${status} with the appropriate retry policy and no target`, async () => {
    const closed = [], etag = '"pinned"';
    let requests = 0, delays = 0;
    const f = await scene((request, response) => {
      requests++;
      assert.equal(request.headers.range, 'bytes=0-1');
      assert.equal(request.headers['if-range'], etag);
      const completion = deferred(); closed.push(completion);
      response.on('close', completion.resolve);
      response.writeHead(status); response.flushHeaders();
    });
    try {
      await assert.rejects(api.downloadRanges({url: f.url, size: 2, etag}, f.target, {
        workers: 1, attempts: 2, delay: async () => {delays++; await expectClosed(closed.at(-1));}
      }), {message: `${code}:${status}`, code, statusCode: status});
      const retryable = status === 429 || status === 503;
      assert.equal(requests, retryable ? 2 : 1);
      assert.equal(delays, retryable ? 1 : 0);
      await Promise.all(closed.map(expectClosed));
      await assert.rejects(readFile(f.target), {code: 'ENOENT'});
      assert.deepEqual(await readdir(`${f.target}.parts`), ['source.json']);
    } finally {await f.close();}
  });
}

for (const status of [429, 503]) {
  test(`chunks can retry HTTP ${status} and complete with the pinned ETag`, async () => {
    const content = Buffer.from('ok'), etag = '"pinned"';
    let requests = 0;
    const f = await scene((request, response) => {
      assert.equal(request.headers['if-range'], etag);
      if (++requests === 1) {response.writeHead(status); response.end(); return;}
      response.writeHead(206, {'Content-Range': 'bytes 0-1/2', ETag: etag}); response.end(content);
    });
    try {
      await api.downloadRanges({url: f.url, size: 2, etag}, f.target, {workers: 1, attempts: 2, delay: async () => {}});
      assert.equal(requests, 2);
      assert.deepEqual(await readFile(f.target), content);
    } finally {await f.close();}
  });
}

for (const [label, status, headers] of [
  ['HTTP 200 after If-Range', 200, {'Content-Range': 'bytes 0-1/2', ETag: '"pinned"'}],
  ['changed ETag', 206, {'Content-Range': 'bytes 0-1/2', ETag: '"changed"'}],
  ['missing ETag', 206, {'Content-Range': 'bytes 0-1/2'}],
  ['changed range', 206, {'Content-Range': 'bytes 0-1/3', ETag: '"pinned"'}],
  ['encoded range', 206, {'Content-Range': 'bytes 0-1/2', ETag: '"pinned"', 'Content-Encoding': 'gzip'}]
]) {
  test(`chunks still reject ${label} without retrying or assembling a target`, async () => {
    const closed = deferred();
    let requests = 0;
    const f = await scene((request, response) => {
      requests++;
      assert.equal(request.headers['if-range'], '"pinned"');
      response.on('close', closed.resolve);
      response.writeHead(status, headers); response.flushHeaders();
    });
    try {
      await assert.rejects(api.downloadRanges({url: f.url, size: 2, etag: '"pinned"'}, f.target, {
        workers: 1, attempts: 2, delay: async () => assert.fail('source changes must not retry')
      }), {message: 'research_download_source_changed'});
      assert.equal(requests, 1);
      await expectClosed(closed);
      await assert.rejects(readFile(f.target), {code: 'ENOENT'});
      assert.deepEqual(await readdir(`${f.target}.parts`), ['source.json']);
    } finally {await f.close();}
  });
}

test('a failed range joins every worker before the caller can clean its files', async () => {
  const waiting = deferred(), first = deferred(), second = deferred();
  let delays = 0;
  const f = await scene((request, response) => {
    const range = request.headers.range.replace('=', ' ');
    response.writeHead(206, {'Content-Range': `${range}/2`}); response.end();
  });
  let settled = false;
  try {
    const result = api.downloadRanges({url: f.url, size: 2, etag: null}, f.target, {chunkSize: 1, workers: 2, attempts: 2,
      delay: () => {const gate = ++delays === 1 ? first : second; if (delays === 2) waiting.resolve(); return gate.promise;}
    }).then(() => {settled = true; return null;}, error => {settled = true; return error;});
    await waiting.promise;
    first.resolve();
    // Let the first worker exhaust its attempts while the second still owns work.
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(settled, false, 'returned with a pending download worker');
    second.resolve();
    assert.match((await result).message, /research_download_chunk_incomplete/);
  } finally {first.resolve(); second.resolve(); await f.close();}
});

test('verified downloads report bounded byte progress and cancellation never assembles a target', async () => {
  const content = Buffer.from('an independently hashed download');
  const f = await scene((request, response) => {
    const [,start,end] = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range);
    response.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${content.length}`});
    response.end(content.subarray(Number(start), Number(end) + 1));
  });
  try {
    const progress = [];
    await api.downloadVerified(f.url, createHash('sha256').update(content).digest('hex'), f.target,
      {expectedSize: content.length, onProgress: value => progress.push(value)});
    assert.deepEqual(await readFile(f.target), content);
    assert.deepEqual(progress.at(-1), {bytesDone: content.length, bytesTotal: content.length});
    assert.ok(progress.every((p,i) => p.bytesDone <= content.length && (!i || p.bytesDone >= progress[i - 1].bytesDone)));
    const controller = new AbortController(), cancelled = join(f.root, 'cancelled');
    await assert.rejects(api.downloadRanges({url: f.url, size: content.length, etag: null}, cancelled,
      {signal: controller.signal, chunkSize: 4, workers: 2, onProgress: () => controller.abort()}), /research_download_cancelled/);
    await nextTurn();
    await assert.rejects(readFile(cancelled), {code: 'ENOENT'});
  } finally {await f.close();}
});
