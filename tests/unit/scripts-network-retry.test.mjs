import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter, getEventListeners} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import https from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {download as downloadOvis} from '../../scripts/prepare-ovis-evaluation-corpus.mjs';
import {download as downloadRipgrep, syncArchitecture} from '../../scripts/fetch-ripgrep.mjs';

const [vendor, archiveApi] = await Promise.all([
  importTypeScriptModule('scripts/builtin-skills/vendor.ts', {platform: 'node'}),
  importTypeScriptModule('src/main/services/builtin-skills/archive.ts', {platform: 'node'})
]);
const immediate = () => new Promise(resolve => setImmediate(resolve));
const content = Buffer.from('complete');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const url = 'https://huggingface.co/fixture';

function temporaryRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'roc-script-retry-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function fastBackoff(t, onWait = () => {}) {
  t.mock.method(Math, 'random', () => 0.5);
  const schedule = globalThis.setTimeout;
  const waits = [];
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms < 90_000) {waits.push(ms); onWait(ms); return schedule(callback, 0, ...args);}
    return schedule(callback, ms, ...args);
  });
  return waits;
}

function pendingTimers(t) {
  const active = new Set();
  const schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    const timer = schedule(() => {active.delete(timer); callback(...args);}, ms);
    active.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => {active.delete(timer); return cancel(timer);});
  return active;
}

function mockHttps(t, handler) {
  const attempts = [];
  t.mock.method(https, 'get', (target, options, onResponse) => {
    const request = new EventEmitter();
    request.destroyed = false;
    request.destroy = () => {request.destroyed = true; return request;};
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = {};
    const attempt = {url: target.href, signal: options.signal, request, response};
    attempts.push(attempt);
    queueMicrotask(() => handler(attempt, () => onResponse(response), attempts.length));
    return request;
  });
  return attempts;
}

function mockReads(t, transport, handler) {
  if (transport === 'fetch') {
    const attempts = [];
    t.mock.method(globalThis, 'fetch', async (target, options) => {
      const attempt = {url: String(target), signal: options.signal, method: options.method};
      attempts.push(attempt);
      return handler(attempt, attempts.length);
    });
    return attempts;
  }
  return mockHttps(t, (attempt, respond, index) => {
    const reply = handler(attempt, index);
    attempt.response.statusCode = reply.status ?? 200;
    attempt.response.headers = reply.headers ?? {};
    respond();
    if (!attempt.response.destroyed && !reply.pending) {
      attempt.response.complete = true;
      attempt.response.end(reply.bytes ?? content);
    }
  });
}

function read(transport, signal) {
  return transport === 'fetch' ? downloadRipgrep(url, signal) : downloadOvis(url, 128, signal).then(result => result.bytes);
}

function assertDisposed(attempts) {
  assert.equal(new Set(attempts.map(attempt => attempt.signal)).size, attempts.length);
  for (const attempt of attempts) {
    assert.equal(attempt.signal.aborted, true);
    assert.equal(getEventListeners(attempt.signal, 'abort').length, 0);
    if (attempt.request) {
      assert.equal(attempt.request.destroyed, true);
      assert.equal(attempt.response.destroyed, true);
    }
  }
}

test('vendor retries a transient commit GET four times with exponential jitter and no final wait', async t => {
  const root = mkdtempSync(join(tmpdir(), 'roc-vendor-retry-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const waits = fastBackoff(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {calls++; return new Response('discard', {status: 503});});
  await assert.rejects(vendor.main(['--source=nature-skills'], root));
  assert.equal(calls, 4);
  assert.deepEqual(waits, [1500, 3000, 6000]);
});

test('ripgrep CLI exhausts four transient GET attempts before any extraction or installation', () => {
  const preload = `
    let calls = 0;
    const waits = [];
    Math.random = () => 0.5;
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms < 10000) {waits.push(ms); return schedule(fn, 0, ...args);}
      return schedule(fn, ms, ...args);
    };
    globalThis.fetch = async () => {calls++; return new Response('discard', {status: 503});};
    process.on('exit', () => process.stdout.write(JSON.stringify({calls, waits}) + '\\n'));
  `;
  const run = spawnSync(process.execPath, [
    '--import', `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,
    fileURLToPath(new URL('../../scripts/fetch-ripgrep.mjs', import.meta.url)), '--arch', 'arm64'
  ], {encoding: 'utf8', timeout: 10_000, env: {...process.env, NODE_USE_ENV_PROXY: '1'}});
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), {calls: 4, waits: [1500, 3000, 6000]});
});

test('Ovis metadata GET exhausts four attempts with exponential jitter', async t => {
  const waits = fastBackoff(t);
  let calls = 0;
  t.mock.method(https, 'get', (_url, _options, onResponse) => {
    calls++;
    const request = new EventEmitter();
    request.destroy = () => request;
    queueMicrotask(() => {
      const response = new PassThrough();
      response.statusCode = 503;
      response.headers = {};
      onResponse(response);
      response.end('discard');
    });
    return request;
  });
  await assert.rejects(downloadOvis('https://huggingface.co/fixture', 32, new AbortController().signal), /ovis_corpus_http_503/u);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [1500, 3000, 6000]);
});

for (const transport of ['fetch', 'https']) {
  test(`${transport} retries only transient HTTP statuses and disposes every failed response`, async t => {
    for (const status of [408, 425, 429, 500, 502, 503, 504, 599]) {
      await t.test(String(status), async t => {
        const timers = pendingTimers(t);
        const waits = fastBackoff(t);
        let cancelledBodies = 0;
        const attempts = mockReads(t, transport, () => transport === 'fetch'
          ? new Response(new ReadableStream({cancel() {cancelledBodies++;}}), {status}) : {status});
        await assert.rejects(read(transport), {status});
        assert.equal(attempts.length, 4);
        assert.deepEqual(waits, [1500, 3000, 6000]);
        if (transport === 'fetch') assert.equal(cancelledBodies, 4);
        assertDisposed(attempts);
        assert.equal(timers.size, 0);
      });
    }
  });

  test(`${transport} treats auth, missing resources and malformed requests as terminal`, async t => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      await t.test(String(status), async t => {
        const waits = fastBackoff(t);
        const attempts = mockReads(t, transport, () => transport === 'fetch' ? new Response(null, {status}) : {status});
        await assert.rejects(read(transport), {status});
        assert.equal(attempts.length, 1);
        assert.deepEqual(waits, []);
        assertDisposed(attempts);
      });
    }
  });

  test(`${transport} honors delta/date Retry-After beyond the jitter cap and ignores malformed hints`, async t => {
    const now = Date.UTC(2026, 11, 7, 12);
    for (const [hint, expected] of [['12', 12_000], [new Date(now + 15_000).toUTCString(), 15_000], ['garbage', 1500], ['0', 1500]]) {
      await t.test(hint, async t => {
        t.mock.timers.enable({apis: ['Date'], now});
        const waits = fastBackoff(t);
        const attempts = mockReads(t, transport, (_attempt, index) => {
          const status = index === 1 ? 429 : 200;
          const headers = {'retry-after': hint};
          return transport === 'fetch' ? new Response(content, {status, headers}) : {status, headers};
        });
        assert.deepEqual(await read(transport), content);
        assert.equal(attempts.length, 2);
        assert.deepEqual(waits, [expected]);
        assertDisposed(attempts);
      });
    }
  });

  test(`${transport} cancellation before dispatch and during backoff preserves the original reason`, async t => {
    for (const preflight of [true, false]) {
      await t.test(preflight ? 'preflight' : 'backoff', async t => {
        const controller = new AbortController();
        const reason = new Error('stop acquisition');
        const timers = pendingTimers(t);
        const waits = fastBackoff(t, () => queueMicrotask(() => controller.abort(reason)));
        const attempts = mockReads(t, transport, () => transport === 'fetch' ? new Response(null, {status: 503}) : {status: 503});
        if (preflight) controller.abort(reason);
        await assert.rejects(read(transport, controller.signal), error => error === reason);
        assert.equal(attempts.length, preflight ? 0 : 1);
        assert.deepEqual(waits, preflight ? [] : [1500]);
        assertDisposed(attempts);
        assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
        assert.equal(timers.size, 0);
      });
    }
  });

  test(`${transport} cancellation releases an incomplete body without replay`, async t => {
    const controller = new AbortController();
    const reason = {code: 'caller-stopped'};
    const timers = pendingTimers(t);
    const waits = fastBackoff(t);
    let cancelledBodies = 0;
    const attempts = mockReads(t, transport, () => transport === 'fetch'
      ? new Response(new ReadableStream({start(stream) {stream.enqueue(content);}, cancel() {cancelledBodies++;}}))
      : {pending: true});
    const result = read(transport, controller.signal);
    await immediate();
    controller.abort(reason);
    await assert.rejects(result, error => error === reason);
    await immediate();
    assert.equal(attempts.length, 1);
    assert.deepEqual(waits, []);
    if (transport === 'fetch') assert.equal(cancelledBodies, 1);
    assertDisposed(attempts);
    assert.equal(timers.size, 0);
  });

  test(`${transport} gives a timed out body a fresh deadline and releases timers after recovery`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    t.mock.method(Math, 'random', () => 0.5);
    const timers = pendingTimers(t);
    let cancelledBodies = 0;
    const attempts = mockReads(t, transport, (_attempt, index) => transport === 'fetch'
      ? index === 1 ? new Response(new ReadableStream({cancel() {cancelledBodies++;}})) : new Response(content)
      : index === 1 ? {pending: true} : {});
    const result = read(transport);
    await immediate();
    t.mock.timers.tick((transport === 'fetch' ? 300_000 : 90_000) - 1);
    await immediate();
    assert.equal(attempts.length, 1);
    t.mock.timers.tick(1);
    await immediate();
    assert.equal(attempts[0].signal.reason.name, 'TimeoutError');
    t.mock.timers.tick(1499);
    await immediate();
    assert.equal(attempts.length, 1);
    t.mock.timers.tick(1);
    assert.deepEqual(await result, content);
    if (transport === 'fetch') assert.equal(cancelledBodies, 1);
    assert.equal(attempts.length, 2);
    assertDisposed(attempts);
    assert.equal(timers.size, 0);
  });
}

test('fetch restarts a disconnected body without appending bytes from the failed attempt', async t => {
  const waits = fastBackoff(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls > 1) return new Response(content);
    let pulls = 0;
    return new Response(new ReadableStream({pull(stream) {
      if (++pulls === 1) stream.enqueue(Buffer.from('partial'));
      else stream.error(new TypeError('terminated', {cause: Object.assign(new Error('socket closed'), {code: 'UND_ERR_SOCKET'})}));
    }}));
  });
  assert.deepEqual(await downloadRipgrep(url), content);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [1500]);
});

test('fetch retries transient connection failures but fails immediately on cancellation or TLS/configuration errors', async t => {
  const cases = [
    [new TypeError('fetch failed', {cause: Object.assign(new Error('reset'), {code: 'ECONNRESET'})}), 4],
    [Object.assign(new Error('lookup'), {code: 'EAI_AGAIN'}), 4],
    [new TypeError('fetch failed', {cause: Object.assign(new Error('certificate invalid'), {code: 'CERT_HAS_EXPIRED'})}), 1],
    [new TypeError('invalid URL'), 1],
    [new DOMException('cancelled', 'AbortError'), 1],
    [new Error('schema says network is invalid'), 1]
  ];
  for (const [error, expected] of cases) {
    await t.test(error.message, async t => {
      const waits = fastBackoff(t);
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async () => {calls++; throw error;});
      await assert.rejects(downloadRipgrep(url), value => value === error);
      assert.equal(calls, expected);
      assert.deepEqual(waits, expected === 4 ? [1500, 3000, 6000] : []);
    });
  }
});

test('Ovis redirects and disconnected bodies share a single four-attempt budget and dispose all hops', async t => {
  const waits = fastBackoff(t);
  let bodies = 0;
  const attempts = mockHttps(t, ({url: target, response}, respond) => {
    if (!target.endsWith('/resolved')) {
      response.statusCode = 302;
      response.headers.location = '/resolved';
      respond();
    } else {
      respond();
      if (++bodies < 4) {response.write('partial'); response.emit('aborted');}
      else {response.complete = true; response.end(content);}
    }
  });
  assert.deepEqual((await downloadOvis(url, 128, new AbortController().signal)).bytes, content);
  assert.equal(attempts.length, 8);
  assert.equal(bodies, 4);
  assert.deepEqual(waits, [1500, 3000, 6000]);
  for (const attempt of attempts) {
    assert.equal(attempt.request.destroyed, true);
    assert.equal(attempt.response.destroyed, true);
  }
  assert.equal(new Set(attempts.map(attempt => attempt.signal)).size, 4);
});

test('Ovis disposes headers delivered after cancellation without consuming or replaying the response', async t => {
  const controller = new AbortController();
  const reason = new Error('stop before headers');
  const waits = fastBackoff(t);
  const attempts = mockHttps(t, (_attempt, respond) => {
    controller.abort(reason);
    respond();
  });
  t.after(() => {for (const attempt of attempts) attempt.response.destroy();});
  await assert.rejects(downloadOvis(url, 128, controller.signal), error => error === reason);
  await immediate();
  assert.equal(attempts.length, 1);
  assert.deepEqual(waits, []);
  assertDisposed(attempts);
  assert.equal(attempts[0].response.listenerCount('data'), 0);
});

test('Ovis URL/redirect trust, byte limits and content validation remain terminal', async t => {
  for (const kind of ['untrusted', 'redirect-untrusted', 'redirect-missing', 'redirect-loop', 'too-large']) {
    await t.test(kind, async t => {
      const waits = fastBackoff(t);
      const attempts = mockHttps(t, ({response}, respond) => {
        if (kind.startsWith('redirect')) {
          response.statusCode = 302;
          if (kind !== 'redirect-missing') response.headers.location = kind === 'redirect-untrusted' ? 'https://example.invalid/file' : '/loop';
        }
        respond();
        if (!response.destroyed) {response.complete = true; response.end(Buffer.alloc(129));}
      });
      await assert.rejects(downloadOvis(kind === 'untrusted' ? 'http://huggingface.co/file' : url, 128, new AbortController().signal), /ovis_corpus_(url_untrusted|redirect_missing|redirect_limit|response_too_large)/u);
      assert.equal(attempts.length, kind === 'untrusted' ? 0 : kind === 'redirect-loop' ? 9 : 1);
      assert.deepEqual(waits, []);
      for (const attempt of attempts) assert.equal(attempt.request.destroyed && attempt.response.destroyed, true);
    });
  }
});

test('vendor retries only the pinned archive read and writes one verified snapshot/catalog', async t => {
  const root = temporaryRoot(t);
  const checkout = join(root, 'upstream', 'top', 'skills', 'demo');
  mkdirSync(checkout, {recursive: true});
  writeFileSync(join(checkout, 'SKILL.md'), '---\nname: demo\ndescription: Demo.\n---\n# Demo\n');
  const archive = archiveApi.createTarGz(join(root, 'upstream'));
  const commit = '1234567890abcdef1234567890abcdef12345678';
  const waits = fastBackoff(t);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push({url: target, signal: options.signal});
    assert.deepEqual(readdirSync(join(root, 'resources', 'builtin-skills')), []);
    if (calls.length === 1) return Response.json({sha: commit});
    return calls.length === 2 ? new Response('discard', {status: 429, headers: {'Retry-After': '12'}}) : new Response(archive);
  });
  await vendor.main(['--source=nature-skills'], root);
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/commits\/main$/u);
  assert.equal(calls[1].url, calls[2].url);
  assert.ok(calls[1].url.includes(commit));
  assert.deepEqual(waits, [12_000]);
  const output = join(root, 'resources', 'builtin-skills');
  assert.deepEqual(readdirSync(output).sort(), ['catalog.json', 'nature-skills.tar.gz']);
  const catalog = JSON.parse(readFileSync(join(output, 'catalog.json'), 'utf8'));
  assert.equal(catalog.sources.length, 1);
  assert.equal(catalog.sources[0].commit, commit);
  assert.equal(catalog.sources[0].snapshot.sha256, digest(readFileSync(join(output, 'nature-skills.tar.gz'))));
  assertDisposed(calls);
});

test('vendor never retries JSON/schema validation, archive extraction or snapshot layout failures', async t => {
  for (const kind of ['json', 'schema-null', 'schema-sha', 'archive', 'layout']) {
    await t.test(kind, async t => {
      const root = temporaryRoot(t);
      const waits = fastBackoff(t);
      let calls = 0;
      const tempBefore = new Set(readdirSync(tmpdir()).filter(name => name.startsWith('roc-builtin-nature-skills-')));
      const empty = join(root, 'upstream');
      mkdirSync(empty);
      t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        if (kind === 'json') return new Response('{broken');
        if (kind === 'schema-null') return Response.json(null);
        if (kind === 'schema-sha') return Response.json({sha: 3});
        return calls === 1 ? Response.json({sha: 'pinned'}) : new Response(kind === 'archive' ? 'broken' : archiveApi.createTarGz(empty));
      });
      await assert.rejects(vendor.main(['--source=nature-skills'], root));
      assert.equal(calls, kind === 'archive' || kind === 'layout' ? 2 : 1);
      assert.deepEqual(waits, []);
      assert.deepEqual(readdirSync(join(root, 'resources', 'builtin-skills')), []);
      assert.deepEqual(readdirSync(tmpdir()).filter(name => name.startsWith('roc-builtin-nature-skills-') && !tempBefore.has(name)), []);
    });
  }
});

test('vendor cancellation removes temporary checkout and CLI signal handlers without publishing', async t => {
  const root = temporaryRoot(t);
  const controller = new AbortController();
  const reason = new Error('stop archive');
  const listeners = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
  const tempBefore = new Set(readdirSync(tmpdir()).filter(name => name.startsWith('roc-builtin-nature-skills-')));
  let calls = 0, cancelled = 0;
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? Response.json({sha: 'pinned'})
    : new Response(new ReadableStream({cancel() {cancelled++;}})));
  const result = vendor.main(['--source=nature-skills'], root, controller.signal);
  await immediate();
  assert.equal(calls, 2);
  controller.abort(reason);
  await assert.rejects(result, value => value === reason);
  await immediate();
  assert.equal(cancelled, 1);
  assert.deepEqual(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal)), listeners);
  assert.deepEqual(readdirSync(join(root, 'resources', 'builtin-skills')), []);
  assert.deepEqual(readdirSync(tmpdir()).filter(name => name.startsWith('roc-builtin-nature-skills-') && !tempBefore.has(name)), []);
});

test('ripgrep checksum/size/extraction/install failures never replay a successful download', async t => {
  for (const kind of ['checksum', 'size', 'extract', 'binary', 'install']) {
    await t.test(kind, async t => {
      const root = temporaryRoot(t);
      const source = join(root, 'source');
      mkdirSync(source);
      writeFileSync(join(source, 'rg'), content);
      const archive = kind === 'extract' ? Buffer.from('invalid gzip') : archiveApi.createTarGz(source);
      const waits = fastBackoff(t);
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async () => {calls++; return new Response(archive);});
      const destination = join(root, 'destination');
      mkdirSync(destination);
      const entry = {url, asset: 'asset.tar.gz', platformDir: 'darwin-arm64',
        archiveSha256: kind === 'checksum' ? 'invalid' : digest(archive),
        archiveSize: archive.length + (kind === 'size' ? 1 : 0),
        binarySha256: kind === 'binary' ? 'invalid' : digest(content)};
      await assert.rejects(syncArchitecture('arm64', entry, destination));
      assert.equal(calls, 1);
      assert.deepEqual(waits, []);
      assert.equal(existsSync(join(destination, 'darwin-arm64', 'rg')), false);
    });
  }
});
