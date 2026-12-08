import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, readdir, realpath, rm, access, writeFile, mkdir, symlink, link, rename, lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {before, test} from 'node:test';
import {promisify} from 'node:util';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {caller, compactReceipt, controlledToolchain, controlledOvisToolchain, hash, ovisModel, pageAsset, pdfBytes} from './fixtures/document-parse-cache.mjs';

let ResearchToolchain;
before(async () => {
  ({ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts',
    {platform: 'node', tempDir: '.runtime/tmp'}));
});
async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'roc-parse-cache-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  return {root, modelsRoot: join(root, 'models')};
}
async function cacheEntry(modelsRoot) {
  const root = join(modelsRoot, 'parse-cache/v1');
  const entries = (await readdir(root)).filter(name => /^[a-f0-9]{64}-[a-f0-9]{64}$/u.test(name));
  assert.equal(entries.length, 1);
  return join(root, entries[0]);
}
function joined(t, signal) {
  const waiting = Promise.withResolvers(), add = signal.addEventListener.bind(signal);
  t.mock.method(signal, 'addEventListener', (event, listener, options) => {
    add(event, listener, options);
    if (event === 'abort') waiting.resolve();
  });
  return waiting.promise;
}

function pausedParser(t) {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  return {entered: entered.promise, resume: () => resume.resolve(), produce: async (input, operation) => {
    entered.resolve(input);
    await resume.promise;
    return compactReceipt(input, operation);
  }};
}

test('library receipt then project document reuse a complete parse across sequential callers', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const a = await caller(root, 'library'), b = await caller(root, 'index');
  const receipt = await tools.parseDocumentReceipt(a.input);
  const parsed = await tools.parseDocument(b.input);
  assert.equal(parsed.sourceHash, receipt.sourceHash);
  assert.equal(parsed.content, 'Verified result.');
  assert.equal(calls.length, 1, 'unchanged PDF must not enter the worker twice');
  assert.deepEqual(await readFile(join(b.input.outputDir, 'pages/page-1.png')), pageAsset);
});

test('downstream embedding failure and removed job do not discard the successful parse checkpoint', async t => {
  const {root, modelsRoot} = await fixture(t), first = controlledToolchain(ResearchToolchain, modelsRoot);
  const a = await caller(root, 'index-attempt-1');
  await assert.rejects((async () => {
    await first.tools.parseDocumentReceipt(a.input);
    throw new Error('research_embedding_cancelled');
  })(), /research_embedding_cancelled/);
  await rm(a.input.projectRoot, {recursive: true});
  const restarted = controlledToolchain(ResearchToolchain, modelsRoot), b = await caller(root, 'index-retry');
  assert.equal((await restarted.tools.parseDocument(b.input)).content, 'Verified result.');
  assert.equal(first.calls.length + restarted.calls.length, 1, 'new toolchain must load the durable result');
});

test('permanent deletion purges every identity and interrupted source tree for only the selected hash', async t => {
  const {root, modelsRoot} = await fixture(t), {tools} = controlledToolchain(ResearchToolchain, modelsRoot);
  const a = await caller(root, 'first');
  await tools.parseDocumentReceipt(a.input);
  tools.identity = async () => hash('another parser');
  await tools.parseDocumentReceipt((await caller(root, 'variant')).input);
  await tools.parseDocumentReceipt((await caller(root, 'unrelated', {bytes: 'unrelated PDF'})).input);
  const cacheRoot = join(modelsRoot, 'parse-cache/v1'), sourceHash = a.input.expectedSourceHash;
  const staging = join(cacheRoot, `.${sourceHash}-${hash('interrupted')}-partial`);
  await mkdir(staging); await writeFile(join(staging, 'source.pdf'), 'partial snapshot');
  const matching = (await readdir(cacheRoot)).filter(name => name.startsWith(sourceHash + '-'));
  assert.equal(matching.length, 2);
  await writeFile(join(cacheRoot, matching[0], '.parse-cache.json'), 'corrupt receipt');
  const deletion = await tools.beginDocumentParseCacheDeletion('delete-paper', [sourceHash]);
  await deletion.purge([sourceHash]);
  const remaining = await readdir(cacheRoot);
  assert.equal(remaining.length, 1);
  assert.ok(remaining[0].startsWith(hash('unrelated PDF') + '-'));
  await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'blocked')).input), /research_parse_cache_deleted/);
  deletion.release();
  await tools.parseDocumentReceipt((await caller(root, 'intentional-reimport')).input);
});

test('deletion cancels relevant cache users, waits for proven worker exit and prevents late publication', async t => {
  const {root, modelsRoot} = await fixture(t);
  const entered = Promise.withResolvers(), aborted = Promise.withResolvers(), exit = Promise.withResolvers();
  t.after(() => exit.resolve());
  const first = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
    entered.resolve(input);
    await new Promise(resolve => input.signal.addEventListener('abort', resolve, {once: true}));
    aborted.resolve(); await exit.promise; input.signal.throwIfAborted();
  });
  const a = await caller(root, 'active');
  const rejected = assert.rejects(first.tools.parseDocumentReceipt(a.input), /research_parse_cache_deleted/);
  const worker = await entered.promise;
  const other = controlledToolchain(ResearchToolchain, modelsRoot);
  let drained = false;
  const pending = other.tools.beginDocumentParseCacheDeletion('delete-active', [a.input.expectedSourceHash])
    .then(value => {drained = true; return value;});
  await aborted.promise;
  assert.equal(drained, false); await access(worker.sourcePath);
  await other.tools.parseDocumentReceipt((await caller(root, 'other', {bytes: 'unrelated PDF'})).input);
  exit.resolve();
  const deletion = await pending;
  await rejected; await deletion.purge([a.input.expectedSourceHash]);
  await assert.rejects(access(worker.projectRoot), {code: 'ENOENT'});
  assert.equal((await readdir(join(modelsRoot, 'parse-cache/v1'))).length, 1);
  deletion.release();
});

test('unproven worker exit blocks deletion without erasing live private files', async t => {
  const {root, modelsRoot} = await fixture(t);
  const failure = Object.assign(new Error('worker exit unknown'), {code: 'research_process_kill_failed'});
  const {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
    await compactReceipt(input); throw failure;
  });
  await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'active')).input), /worker exit unknown/);
  await assert.rejects(tools.beginDocumentParseCacheDeletion('blocked-delete', [hash('controlled PDF source')]), /worker exit unknown/);
  await access(calls[0].sourcePath);
});

test('omitted expected hash is pinned before model lookup so guarded A cannot parse changed B', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const {input} = await caller(root, 'changed-at-identity', {expectedSourceHash: undefined});
  tools.identity = async () => {await writeFile(input.sourcePath, 'different source after guard'); return hash('parser');};
  await assert.rejects(tools.parseDocumentReceipt(input), /research_document_source_changed/);
  assert.equal(calls.length, 0);
});

test('requests that start hashing during deletion cannot publish after the fence releases', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const other = controlledToolchain(ResearchToolchain, modelsRoot);
  const deletion = await other.tools.beginDocumentParseCacheDeletion('delete-hashing', [hash('controlled PDF source')]);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const cacheRoot = tools.parseCache.root.bind(tools.parseCache);
  t.mock.method(tools.parseCache, 'root', async () => {entered.resolve(); await resume.promise; return cacheRoot();});
  const a = await caller(root, 'pending-hash', {expectedSourceHash: undefined});
  const rejected = assert.rejects(tools.parseDocumentReceipt(a.input), /research_parse_cache_deleted/);
  await entered.promise;
  await deletion.purge([hash('controlled PDF source')]);
  deletion.release(); resume.resolve();
  await rejected;
  assert.equal(calls.length, 0);
});

test('same-boot host loss retains private source trees until durable worker reservation can be recovered', async t => {
  const {root, modelsRoot} = await fixture(t);
  const child = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import {importTypeScriptModule} from './scripts/lib/bundle-ts.mjs';
    import {caller, controlledToolchain} from './tests/unit/fixtures/document-parse-cache.mjs';
    const {ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts', {platform: 'node', tempDir: '.runtime/tmp'});
    const {tools} = controlledToolchain(ResearchToolchain, process.argv[2], async input => {
      console.log(input.projectRoot); process.exit(0);
    });
    await tools.parseDocumentReceipt((await caller(process.argv[1], 'lost-host')).input);
  `, root, modelsRoot], {timeout: 30_000});
  const staging = child.stdout.trim();
  const {tools} = controlledToolchain(ResearchToolchain, modelsRoot);
  const deletion = await tools.beginDocumentParseCacheDeletion('crash-delete', [hash('controlled PDF source')]);
  await assert.rejects(deletion.purge([hash('controlled PDF source')]), /research_ovis_previous_operation_unresolved/);
  assert.equal(await readFile(join(staging, 'source.pdf'), 'utf8'), 'controlled PDF source');
  const marker = (await readdir(staging)).find(name => name.startsWith('.ovis-in-use-'));
  assert.ok(marker);
  // Simulate the existing guard's different-OS-boot recovery, never a missing-PID heuristic.
  await rename(join(staging, marker), join(staging, '.ovis-in-use-11111111-1111-1111-1111-111111111111'));
  await deletion.purge([hash('controlled PDF source')]);
  await assert.rejects(access(staging), {code: 'ENOENT'});
  deletion.release();
});

test('the validation worker can write only its separate job, never parser evidence', async t => {
  const {root, modelsRoot} = await fixture(t), {tools} = controlledToolchain(ResearchToolchain, modelsRoot);
  const job = tools.job;
  tools.job = async (input, operation) => {
    if (operation.operation === 'collect_document_publication') {
      assert.ok(!operation.parseOutputDir.startsWith(input.jobDir + '/'), 'collector writable root contains parser output');
    }
    return job(input, operation);
  };
  await tools.parseDocumentReceipt((await caller(root, 'library')).input);
});

test('cache publication binds the validation worker receipt and verifies its completed transfer', async t => {
  for (const kind of ['wrong binding', 'changed transfer']) await t.test(kind, async t => {
    const {root, modelsRoot} = await fixture(t), {tools} = controlledToolchain(ResearchToolchain, modelsRoot);
    const job = tools.job;
    tools.job = async (input, operation) => {
      const result = await job(input, operation);
      if (operation.operation === 'collect_document_publication') {
        if (kind === 'wrong binding') result.sourceHash = hash('wrong validation source');
        else await writeFile(join(input.outputDir, result.artifact.path), '{}');
      }
      return result;
    };
    await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'first')).input), /research_document_publication_(binding_invalid|artifact_changed)/);
    assert.deepEqual(await readdir(join(modelsRoot, 'parse-cache/v1')), []);
  });
});

test('a job may be the authorized project root', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const {input} = await caller(root, 'root-job');
  await tools.parseDocumentReceipt({...input, jobDir: input.projectRoot});
  await tools.parseDocumentReceipt((await caller(root, 'second-job')).input);
  assert.equal(calls.length, 1);
});

test('unproven worker exit retains private files and prevents a replacement worker for that key', async t => {
  const {root, modelsRoot} = await fixture(t);
  const error = Object.assign(new Error('worker exit unknown'), {code: 'research_process_kill_failed'});
  const first = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
    await compactReceipt(input);
    throw new Error('cleanup failed', {cause: error});
  });
  await assert.rejects(first.tools.parseDocumentReceipt((await caller(root, 'failed')).input), /cleanup failed/);
  await access(first.calls[0].sourcePath);
  const second = controlledToolchain(ResearchToolchain, modelsRoot);
  await assert.rejects(second.tools.parseDocumentReceipt((await caller(root, 'retry')).input), /cleanup failed/);
  assert.equal(second.calls.length, 0);
});

test('a corrupted receipt fingerprint cannot be returned by parseDocumentReceipt', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const receipt = await tools.parseDocumentReceipt((await caller(root, 'first')).input);
  const marker = join(await cacheEntry(modelsRoot), '.parse-cache.json');
  const metadata = JSON.parse(await readFile(marker));
  (metadata.record ?? metadata).receipt.parserFingerprint = hash('corrupt fingerprint');
  await writeFile(marker, JSON.stringify(metadata));
  const next = await tools.parseDocumentReceipt((await caller(root, 'second')).input);
  assert.equal(next.parserFingerprint, receipt.parserFingerprint);
  assert.equal(calls.length, 2);
});

test('concurrent toolchain instances share one worker but return independently owned files and receipts', async t => {
  const {root, modelsRoot} = await fixture(t), parser = pausedParser(t);
  const first = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const second = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const a = await caller(root, 'a'), b = await caller(root, 'b');
  const aResult = first.tools.parseDocumentReceipt(a.input);
  await parser.entered;
  const waiting = joined(t, b.controller.signal), bResult = second.tools.parseDocumentReceipt(b.input);
  await waiting;
  parser.resume();
  const [left, right] = await Promise.all([aResult, bResult]);
  assert.equal(first.calls.length + second.calls.length, 1);
  assert.notDeepEqual(left.outputIdentity, right.outputIdentity);
  const asset = 'pages/page-1.png';
  assert.notEqual((await lstat(join(a.input.outputDir, asset))).ino, (await lstat(join(b.input.outputDir, asset))).ino);
  await writeFile(join(a.input.outputDir, asset), 'caller-owned mutation');
  assert.deepEqual(await readFile(join(b.input.outputDir, asset)), pageAsset);
  await first.tools.parseDocumentReceipt((await caller(root, 'later')).input);
  assert.equal(first.calls.length + second.calls.length, 1);
});

test('an initiating subscriber can cancel and remove its job while another subscriber finishes and caches', async t => {
  const {root, modelsRoot} = await fixture(t), parser = pausedParser(t);
  const first = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const second = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const a = await caller(root, 'cancel'), b = await caller(root, 'continue');
  const aResult = first.tools.parseDocumentReceipt(a.input);
  const rejected = assert.rejects(aResult, /subscriber left/);
  const worker = await parser.entered;
  const waiting = joined(t, b.controller.signal), bResult = second.tools.parseDocumentReceipt(b.input);
  await waiting;
  a.controller.abort(new Error('subscriber left'));
  await rejected;
  await rm(a.input.projectRoot, {recursive: true});
  assert.equal(worker.signal.aborted, false);
  parser.resume();
  await bResult;
  await second.tools.parseDocumentReceipt((await caller(root, 'later')).input);
  assert.equal(first.calls.length + second.calls.length, 1);
});

test('last cancellation waits for worker exit; concurrent retries coalesce only after shutdown', async t => {
  const {root, modelsRoot} = await fixture(t);
  const entered = Promise.withResolvers(), aborted = Promise.withResolvers(), exit = Promise.withResolvers();
  t.after(() => exit.resolve());
  const first = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
    entered.resolve(input);
    await new Promise(resolve => input.signal.addEventListener('abort', resolve, {once: true}));
    aborted.resolve();
    await exit.promise;
    input.signal.throwIfAborted();
  });
  const a = await caller(root, 'cancel');
  let settled = false;
  const rejected = assert.rejects(first.tools.parseDocumentReceipt(a.input).finally(() => {settled = true;}), /stop parse/);
  const worker = await entered.promise;
  a.controller.abort(new Error('stop parse'));
  await aborted.promise;
  assert.equal(settled, false);
  await access(worker.sourcePath);
  const retry = controlledToolchain(ResearchToolchain, modelsRoot), b = await caller(root, 'retry-b'), c = await caller(root, 'retry-c');
  const waitB = joined(t, b.controller.signal), waitC = joined(t, c.controller.signal);
  const bResult = retry.tools.parseDocumentReceipt(b.input), cResult = retry.tools.parseDocumentReceipt(c.input);
  await Promise.all([waitB, waitC]);
  assert.equal(retry.calls.length, 0);
  exit.resolve();
  await Promise.all([rejected, bResult, cResult]);
  await assert.rejects(access(worker.projectRoot), {code: 'ENOENT'});
  assert.equal(retry.calls.length, 1);
});

test('cancelling delivery of a cache hit removes partial caller output and preserves the checkpoint', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  await tools.parseDocumentReceipt((await caller(root, 'first')).input);
  const a = await caller(root, 'cancel-copy');
  t.mock.method(a.controller.signal, 'throwIfAborted', () => {
    if (existsSync(join(a.input.outputDir, 'artifacts/document.md'))) a.controller.abort(new Error('cancel copy'));
    AbortSignal.prototype.throwIfAborted.call(a.controller.signal);
  });
  await assert.rejects(tools.parseDocumentReceipt(a.input), /cancel copy/);
  await assert.rejects(access(a.input.outputDir), {code: 'ENOENT'});
  await tools.parseDocumentReceipt((await caller(root, 'retry')).input);
  assert.equal(calls.length, 1);
});

test('source hash is independently verified before a hit and again after parsing', async t => {
  const {root, modelsRoot} = await fixture(t), parser = pausedParser(t);
  const {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const a = await caller(root, 'changed-during-parse'), request = tools.parseDocumentReceipt(a.input);
  const rejected = assert.rejects(request, /research_document_source_changed/);
  await parser.entered;
  await writeFile(a.input.sourcePath, 'changed bytes');
  parser.resume();
  await rejected;
  await assert.rejects(access(a.input.outputDir), {code: 'ENOENT'});
  const wrong = await caller(root, 'wrong-hash', {bytes: 'other bytes', expectedSourceHash: a.input.expectedSourceHash});
  await assert.rejects(tools.parseDocumentReceipt(wrong.input), /research_document_source_changed/);
  await tools.parseDocumentReceipt((await caller(root, 'original')).input);
  assert.equal(calls.length, 1, 'subscriber source changes cannot poison the privately frozen successful parse');
});

test('omitted hash and equivalent page selection still reuse verified content', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const a = await caller(root, 'first', {expectedSourceHash: undefined,
    options: {tier: 'compact', device: 'cpu', pageRange: '1, 1'}});
  const b = await caller(root, 'second', {options: {tier: 'compact', device: 'cpu', pageRange: '1-1'}});
  assert.equal((await tools.parseDocumentReceipt(a.input)).sourceHash, b.input.expectedSourceHash);
  await tools.parseDocumentReceipt(b.input);
  assert.equal(calls.length, 1);
});

test('changed source, parser, page selection, device and model availability each invalidate reuse', async t => {
  for (const variant of ['source', 'parser', 'pages', 'device', 'model']) {
    await t.test(variant, async t => {
      const {root, modelsRoot} = await fixture(t), first = controlledToolchain(ResearchToolchain, modelsRoot);
      await first.tools.parseDocumentReceipt((await caller(root, 'first')).input);
      const next = controlledToolchain(ResearchToolchain, modelsRoot);
      const changes = {};
      if (variant === 'source') changes.bytes = 'changed PDF bytes';
      if (variant === 'parser') next.tools.identity = async () => hash('parser-v2');
      if (variant === 'pages') changes.options = {tier: 'compact', device: 'cpu', pageRange: '1'};
      if (variant === 'device') changes.options = {tier: 'compact', device: 'coreml', pageRange: ''};
      let leases = 0;
      if (variant === 'model') {
        next.tools.models.tryRequireCompact = async () => {leases++; return {files: {}, manifest: hash('model-v2')};};
        next.tools.models.releaseCompact = () => {leases--;};
      }
      const b = await caller(root, 'second', changes);
      await next.tools.parseDocumentReceipt(b.input);
      assert.equal(first.calls.length + next.calls.length, 2);
      assert.equal(leases, 0);
    });
  }
});

test('explicit force bypasses both completed and in-flight results without poisoning the checkpoint', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  await tools.parseDocumentReceipt((await caller(root, 'first')).input);
  const parser = pausedParser(t), forced = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const a = await caller(root, 'forced-a', {force: true}), b = await caller(root, 'forced-b', {force: true});
  const aResult = forced.tools.parseDocumentReceipt(a.input), rejected = assert.rejects(aResult, /cancel forced/);
  await parser.entered;
  const bResult = forced.tools.parseDocumentReceipt(b.input);
  a.controller.abort(new Error('cancel forced'));
  parser.resume();
  await Promise.all([rejected, bResult]);
  assert.equal(forced.calls.length, 2);
  await tools.parseDocumentReceipt((await caller(root, 'later')).input);
  assert.equal(calls.length, 1);
});

test('a new Node process reuses the persisted result with no parser invocation', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const a = await caller(root, 'before-restart');
  await tools.parseDocumentReceipt(a.input);
  await rm(a.input.projectRoot, {recursive: true});
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {importTypeScriptModule} from './scripts/lib/bundle-ts.mjs';
    import {caller, controlledToolchain} from './tests/unit/fixtures/document-parse-cache.mjs';
    const {ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts', {platform: 'node', tempDir: '.runtime/tmp'});
    const {tools, calls} = controlledToolchain(ResearchToolchain, process.argv[2], () => {throw new Error('must not parse after restart');});
    const {input} = await caller(process.argv[1], 'after-restart');
    assert.equal((await tools.parseDocument(input)).content, 'Verified result.');
    assert.equal(calls.length, 0);
    console.log('restart reuse verified');
  `, root, modelsRoot], {timeout: 30_000});
  assert.equal(result.stdout.trim(), 'restart reuse verified');
  assert.equal(calls.length, 1);
});

test('corrupt, missing or incomplete persisted artifacts rebuild before either public API can reuse them', async t => {
  const corruptions = {
    'missing marker': entry => rm(join(entry, '.parse-cache.json')),
    'truncated metadata': entry => writeFile(join(entry, '.parse-cache.json'), '{'),
    'missing markdown': entry => rm(join(entry, 'artifacts/document.md')),
    'missing asset': entry => rm(join(entry, 'pages/page-1.png')),
    'altered asset': entry => writeFile(join(entry, 'pages/page-1.png'), 'tampered'),
    'altered structured document': entry => writeFile(join(entry, 'artifacts/structured.json'), '{}'),
    'unlisted file': entry => writeFile(join(entry, 'unlisted.txt'), 'unsealed content'),
    'wrong receipt inode': async entry => {
      const path = join(entry, '.parse-cache.json'), sealed = JSON.parse(await readFile(path));
      sealed.record.receipt.outputIdentity.ino++;
      sealed.sha256 = hash(JSON.stringify(sealed.record));
      await writeFile(path, JSON.stringify(sealed));
    },
    'asset symlink': async (entry, root) => {
      const outside = join(root, 'sentinel'); await writeFile(outside, 'keep');
      await rm(join(entry, 'pages/page-1.png'));
      await symlink(outside, join(entry, 'pages/page-1.png'));
    },
    'asset hardlink': async (entry, root) => {
      const outside = join(root, 'sentinel'); await writeFile(outside, 'keep');
      await rm(join(entry, 'pages/page-1.png'));
      await link(outside, join(entry, 'pages/page-1.png'));
    }
  };
  for (const [name, corrupt] of Object.entries(corruptions)) await t.test(name, async t => {
    const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
    await tools.parseDocumentReceipt((await caller(root, 'first')).input);
    await corrupt(await cacheEntry(modelsRoot), root);
    const b = await caller(root, 'retry');
    assert.equal((await tools.parseDocument(b.input)).content, 'Verified result.');
    assert.equal(calls.length, 2);
    assert.deepEqual(await readFile(join(b.input.outputDir, 'pages/page-1.png')), pageAsset);
    if (existsSync(join(root, 'sentinel'))) assert.equal(await readFile(join(root, 'sentinel'), 'utf8'), 'keep');
  });
});

test('incomplete parser output and invalid scientific evidence cannot publish a cache record', async t => {
  for (const kind of ['missing asset', 'invalid structured content', 'invalid asset', 'extra symlink']) await t.test(kind, async t => {
    const {root, modelsRoot} = await fixture(t);
    const first = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
      const receipt = await compactReceipt(input);
      if (kind === 'missing asset') await rm(join(input.outputDir, 'pages/page-1.png'));
      if (kind === 'invalid asset') await writeFile(join(input.outputDir, 'pages/page-1.png'), 'not PNG');
      if (kind === 'invalid structured content') {
        const bytes = JSON.stringify({content: 'not a complete document'});
        await writeFile(join(input.outputDir, receipt.artifact.path), bytes);
        receipt.artifact = {...receipt.artifact, sha256: hash(bytes), bytes: Buffer.byteLength(bytes)};
      }
      if (kind === 'extra symlink') await symlink(input.sourcePath, join(input.outputDir, 'unexpected'));
      return receipt;
    });
    await assert.rejects(first.tools.parseDocumentReceipt((await caller(root, 'incomplete')).input));
    assert.deepEqual(await readdir(join(modelsRoot, 'parse-cache/v1')), []);
    const retry = controlledToolchain(ResearchToolchain, modelsRoot);
    await retry.tools.parseDocumentReceipt((await caller(root, 'retry')).input);
    assert.equal(retry.calls.length, 1);
  });
});

test('caller output is never overwritten and replacement caller directories are rejected', async t => {
  const {root, modelsRoot} = await fixture(t), parser = pausedParser(t);
  const {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot, parser.produce);
  const a = await caller(root, 'replaced');
  const result = tools.parseDocumentReceipt(a.input), rejected = assert.rejects(result, /research_parse_cache_directory_changed/);
  await parser.entered;
  await rename(a.input.jobDir, a.input.jobDir + '-old');
  await mkdir(a.input.jobDir);
  await writeFile(join(a.input.jobDir, 'sentinel'), 'keep');
  parser.resume();
  await rejected;
  assert.equal(await readFile(join(a.input.jobDir, 'sentinel'), 'utf8'), 'keep');
  const b = await caller(root, 'existing-output');
  await mkdir(b.input.outputDir);
  await writeFile(join(b.input.outputDir, 'sentinel'), 'keep');
  await assert.rejects(tools.parseDocumentReceipt(b.input), {code: 'EEXIST'});
  assert.equal(await readFile(join(b.input.outputDir, 'sentinel'), 'utf8'), 'keep');
  await tools.parseDocumentReceipt((await caller(root, 'fresh-output')).input);
  assert.equal(calls.length, 1);
});

test('unsafe cache roots and entry symlinks fail closed without touching their targets', async t => {
  for (const kind of ['root', 'entry']) await t.test(kind, async t => {
    const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
    const outside = join(root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'sentinel'), 'keep');
    if (kind === 'root') await symlink(outside, modelsRoot);
    else {
      await tools.parseDocumentReceipt((await caller(root, 'first')).input);
      const entry = await cacheEntry(modelsRoot);
      await rm(entry, {recursive: true}); await symlink(outside, entry);
    }
    await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'unsafe')).input), /research_parse_cache_(root_invalid|directory_changed)/);
    assert.equal(calls.length, kind === 'root' ? 0 : 1);
    assert.equal(await readFile(join(outside, 'sentinel'), 'utf8'), 'keep');
  });
});

test('interrupted private generations are never treated as completed cache entries', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  const partial = join(modelsRoot, 'parse-cache/v1/.interrupted-job');
  await mkdir(partial, {recursive: true}); await writeFile(join(partial, '.parse-cache.json'), 'partial');
  await tools.parseDocumentReceipt((await caller(root, 'first')).input);
  await tools.parseDocumentReceipt((await caller(root, 'second')).input);
  assert.equal(calls.length, 1);
  assert.equal(await readFile(join(partial, '.parse-cache.json'), 'utf8'), 'partial');
});

test('a model installation changing during reservation fails without caching the wrong identity', async t => {
  const {root, modelsRoot} = await fixture(t), {tools, calls} = controlledToolchain(ResearchToolchain, modelsRoot);
  let acquired = 0, released = 0;
  tools.models.tryRequireCompact = async () => ({files: {}, manifest: hash('model-' + ++acquired)});
  tools.models.releaseCompact = () => {released++;};
  await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'first')).input), /research_model_manifest_mismatch/);
  assert.equal(calls.length, 0);
  assert.equal(released, acquired);
  assert.deepEqual(await readdir(join(modelsRoot, 'parse-cache/v1')), []);
});

test('the private source snapshot is reverified after parsing before publishing a checkpoint', async t => {
  const {root, modelsRoot} = await fixture(t);
  const {tools} = controlledToolchain(ResearchToolchain, modelsRoot, async input => {
    const receipt = await compactReceipt(input);
    await writeFile(input.sourcePath, 'mutated private snapshot after parse');
    return receipt;
  });
  await assert.rejects(tools.parseDocumentReceipt((await caller(root, 'snapshot')).input), /research_document_source_changed/);
  assert.deepEqual(await readdir(join(modelsRoot, 'parse-cache/v1')), []);
});

test('complete Ovis PDFs reuse sealed raw evidence across callers and process restart, and rebuild after corruption', async t => {
  const {root, modelsRoot} = await fixture(t), bytes = await pdfBytes();
  const {tools, calls} = controlledOvisToolchain(ResearchToolchain, modelsRoot);
  const options = {tier: 'complete', device: 'cpu', pageRange: ''};
  const a = await caller(root, 'library', {bytes, options}), b = await caller(root, 'index', {bytes, options});
  const receipt = await tools.parseDocumentReceipt(a.input);
  const parsed = await tools.parseDocument(b.input);
  assert.equal(receipt.engine, 'ovisocr3-mlx');
  assert.equal(parsed.content, 'Measured Ovis content.');
  assert.equal(calls.length, 1);
  assert.deepEqual(await readFile(join(a.input.outputDir, 'manifest.json')), await readFile(join(b.input.outputDir, 'manifest.json')));
  const child = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {readFile} from 'node:fs/promises';
    import {importTypeScriptModule} from './scripts/lib/bundle-ts.mjs';
    import {caller, controlledOvisToolchain} from './tests/unit/fixtures/document-parse-cache.mjs';
    const {ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts', {platform: 'node', tempDir: '.runtime/tmp'});
    const {tools, calls} = controlledOvisToolchain(ResearchToolchain, process.argv[2]);
    tools.parseCompleteDocument = () => {throw new Error('must not infer after restart');};
    const {input} = await caller(process.argv[1], 'after-restart', {bytes: await readFile(process.argv[3]),
      options: {tier: 'complete', device: 'cpu', pageRange: ''}});
    assert.equal((await tools.parseDocument(input)).content, 'Measured Ovis content.');
    assert.equal(calls.length, 0);
    console.log('Ovis restart verified');
  `, root, modelsRoot, a.input.sourcePath], {timeout: 30_000});
  assert.equal(child.stdout.trim(), 'Ovis restart verified');
  await writeFile(join(await cacheEntry(modelsRoot), 'evidence/page-1.json'), '{}');
  await tools.parseDocumentReceipt((await caller(root, 'repair', {bytes, options})).input);
  assert.equal(calls.length, 2);
  const different = controlledOvisToolchain(ResearchToolchain, modelsRoot, {...ovisModel, installationReceiptSha256: 'c'.repeat(64)});
  await different.tools.parseDocumentReceipt((await caller(root, 'new-model', {bytes, options})).input);
  assert.equal(different.calls.length, 1);
  const compact = controlledToolchain(ResearchToolchain, modelsRoot);
  await compact.tools.parseDocumentReceipt((await caller(root, 'compact', {bytes})).input);
  assert.equal(compact.calls.length, 1, 'compact tier cannot consume Ovis evidence');
});
