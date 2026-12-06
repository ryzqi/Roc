import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {build} from 'esbuild';
import {fc, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import pin from '../../../resources/research-runtime/python-tools.lock.json' with {type: 'json'};
import {createResearchFixture, loadResearchTestApi} from '../fixtures/research-test-kit.mjs';
import {waitPythonPreparation} from '../fixtures/python-environment.mjs';

let download, reservations, runtime, audit, api;
before(async () => {
  [download, reservations, runtime, api] = await Promise.all([
    importTypeScriptModule('scripts/research/download-asset.ts', {platform: 'node'}),
    ...['ovis-operation-reservation', 'python-runtime-store'].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node'})),
    loadResearchTestApi()]);
  // Expose the private audit with a deterministic filesystem race, as the existing unit fixture does.
  const entry = 'src/main/plugins/research/ovis-package-installer.ts';
  const compiled = await build({stdin: {contents: `${(await readFile(entry, 'utf8')).replace('readdir, realpath}', 'readdir, realpath as filesystemRealpath}')}
import {rm as removeFixture} from 'node:fs/promises';
let disappearing;
async function realpath(path) {if (path === disappearing) {disappearing = undefined; await removeFixture(path, {recursive:true});} return filesystemRealpath(path);}
export function removeBeforeRealpath(path) {disappearing = path;}
export {audit};`, resolveDir: dirname(join(process.cwd(), entry)), loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
  audit = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
});
after(() => api?.dispose());
const hash = value => createHash('sha256').update(value).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 30}).map(xs => xs.join(''));
const exec = promisify(execFile);

asyncProperty(['ed4e7d0'], 'failed generated range downloads await every retry worker before exposing failure and verified downloads preserve exact bytes',
  [fc.integer({min: 2, max: 6}), fc.integer({min: 1, max: 32}), fc.uint8Array({minLength: 1, maxLength: 1000})],
  async (workers, chunkSize, raw) => {
    const root = await mkdtemp('/private/tmp/roc-property-download-'), bytes = Buffer.from(raw); let failing = true;
    const server = createServer((request, response) => {
      const [, start, end] = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range);
      response.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${failing ? workers * chunkSize : bytes.length}`});
      response.end(failing ? undefined : bytes.subarray(Number(start), Number(end) + 1));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const gates = Array.from({length: workers}, () => Promise.withResolvers()), entered = Promise.withResolvers();
    let delays = 0, settled = false;
    try {
      const url = `http://127.0.0.1:${server.address().port}/asset`, target = join(root, 'asset');
      const pending = download.downloadRanges({url, size: workers * chunkSize, etag: null}, target,
        {chunkSize, workers, attempts: 2, delay: () => {const gate = gates[delays++]; if (delays === workers) entered.resolve(); return gate.promise;}})
        .then(() => {settled = true; return null;}, error => {settled = true; return error;});
      await entered.promise;
      gates[0].resolve(); await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(settled, false, 'a pending worker still owns its range file');
      gates.slice(1).forEach(gate => gate.resolve()); assert.match((await pending).message, /chunk_incomplete/u);
      failing = false; const progress = [];
      const verified = join(root, 'verified');
      await download.downloadVerified(url, hash(bytes), verified, {expectedSize: bytes.length, onProgress: p => progress.push(p)});
      assert.deepEqual(await readFile(verified), bytes);
      assert.deepEqual(progress.at(-1), {bytesDone: bytes.length, bytesTotal: bytes.length});
      assert.ok(progress.every((p, index) => p.bytesDone <= bytes.length && (!index || p.bytesDone >= progress[index - 1].bytesDone)));
    } finally {gates.forEach(gate => gate.resolve()); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 20});

asyncProperty(['232149b'], 'durable Ovis use reservations remain until the final generated holder releases and same-boot crash markers block reuse',
  [fc.uuid().map(value => value.toUpperCase()), fc.uuid().map(value => value.toUpperCase()), fc.array(fc.integer({min: 0, max: 20}), {minLength: 1, maxLength: 20}), word],
  async (boot, nextBoot, order, user) => {
    fc.pre(boot !== nextBoot);
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-reservation-'));
    try {
      await writeFile(join(root, 'user'), user);
      const count = 1 + Math.max(...order) % 8;
      const holders = await Promise.all(Array.from({length: count}, () => reservations.acquireOvisOperationReservation(root, async () => boot)));
      const remaining = new Set(holders.map((_, i) => i));
      for (const index of [...order.map(i => i % count), ...remaining]) {
        holders[index].release(); holders[index].release(); remaining.delete(index);
        assert.equal((await readdir(root)).includes(`.ovis-in-use-${boot}`), remaining.size > 0);
      }
      await writeFile(join(root, `.ovis-in-use-${boot}`), '', {mode: 0o600});
      await assert.rejects(reservations.acquireOvisOperationReservation(root, async () => boot), /previous_operation_unresolved/u);
      const reboot = await reservations.acquireOvisOperationReservation(root, async () => nextBoot);
      assert.deepEqual((await readdir(root)).sort(), [`.ovis-in-use-${nextBoot}`, 'user'].sort());
      reboot.release(); assert.equal(await readFile(join(root, 'user'), 'utf8'), user);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 30});

asyncProperty(['4022b8e'], 'managed Python retries remove only their own generated attempts and reject escaping publication pointers',
  [word, fc.uuid(), fc.integer({min: 1, max: 5}), fc.constantFrom('legacy', 'escape', 'symlink')], async (text, liveId, retries, damage) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-runtime-'));
    try {
      const unknown = join(root, 'attempts/user-directory'), live = join(root, 'attempts', liveId);
      await mkdir(unknown, {recursive: true}); await mkdir(live); await mkdir(join(root, '.runtime-preparing'));
      await writeFile(join(unknown, 'user'), text); await writeFile(join(live, 'owner.json'), JSON.stringify({pid: process.pid, attemptId: liveId}));
      await mkdir(join(root, 'python')); await writeFile(join(root, 'python/user'), text);
      const targets = [], failure = new Error(`network_${text}`);
      const store = new runtime.ResearchPythonRuntimeStore(root, () => assert.fail('unexpected process'), async (_url, _sha, target) => {targets.push(target); throw failure;});
      for (let retry = 0; retry < retries; retry++) {
        await assert.rejects(store.prepare(pin.python.version, 'retry', new AbortController().signal), error => error === failure);
        assert.deepEqual((await readdir(join(root, 'attempts'))).sort(), [liveId, 'user-directory'].sort());
      }
      assert.equal(new Set(targets).size, retries); assert.equal(await readFile(join(unknown, 'user'), 'utf8'), text);
      assert.equal(await readFile(join(root, 'python/user'), 'utf8'), text);
      const pointer = join(root, `python-${pin.python.version}-${hash(JSON.stringify(pin))}.json`);
      if (damage === 'legacy') await writeFile(pointer, '{"schemaVersion":1}');
      else if (damage === 'escape') await symlink(`../../${text}.json`, pointer);
      else {await symlink(unknown, join(root, 'attempts', '11111111-1111-1111-1111-111111111111'));
        await symlink(`attempts/11111111-1111-1111-1111-111111111111/python-${pin.python.version}.json`, pointer);}
      await assert.rejects(store.prepare(pin.python.version, 'retry', new AbortController().signal), /runtime_receipt_invalid|runtime_directory_invalid/u);
      assert.equal(targets.length, retries);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['29ece5b'], 'package inventory audit tolerates generated uv temporary directories disappearing between stat and realpath',
  [word, fc.integer({min: 1, max: 5})], async (text, depth) => {
    const root = await mkdtemp('/private/tmp/roc-property-audit-'), attempt = join(root, 'attempt'), base = join(root, 'base');
    const temporary = join(attempt, ...Array.from({length: depth}, (_, i) => `nested${i}`), 'scratch/uv', `.tmp-${text}`);
    try {
      await mkdir(temporary, {recursive: true}); await mkdir(base); await writeFile(join(attempt, 'package'), text);
      audit.removeBeforeRealpath(temporary); await audit.audit(attempt, base);
      await assert.rejects(access(temporary), {code: 'ENOENT'}); assert.equal(await readFile(join(attempt, 'package'), 'utf8'), text);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['e46a5cf'], 'automatic Python preparation is explicit, records a system actor and retries generated failures without probing on reads',
  [fc.integer({min: 1, max: 6}), word], async (retries, text) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-auto-python-'));
    const f = createResearchFixture(api, 'experiment', root); let preparations = 0;
    const service = new api.ResearchPythonEnvironmentService(f.repository, join(root, 'managed-python'), {prepare: async () => {
      preparations++; throw new Error('research_python_runtime_download_failed');}});
    try {
      await writeFile(join(root, 'user'), text); const files = await readdir(root), ids = new Set();
      for (let retry = 0; retry < retries; retry++) {
        const before = preparations; service.list({projectId: f.project.id}); service.status({projectId: f.project.id});
        assert.equal(preparations, before); assert.deepEqual(await readdir(root), files);
        const operation = await service.prepareAutomatic(f.project.id); ids.add(operation.id);
        const state = await waitPythonPreparation(service, f.project.id, operation.id);
        assert.equal(state.operation.phase, 'failed'); assert.equal(state.operation.errorCode, 'research_python_runtime_download_failed');
        assert.deepEqual(state.operation.actor, {kind: 'system', id: 'roc-python-environment'}); assert.equal(state.environment, null);
      }
      assert.equal(ids.size, retries); assert.equal(preparations, retries); assert.equal(await readFile(join(root, 'user'), 'utf8'), text);
    } finally {await service.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 16});

asyncProperty(['3f6e0a1'], 'cancellation after generated native-file stat closes the descriptor without an uncaught stream error',
  [fc.uint8Array({minLength: 1, maxLength: 4096}), fc.constantFrom('metadata-abort', 'read-abort', 'read-error')], async (bytes, mode) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-native-'));
    try {
      await writeFile(join(root, 'native.dylib'), bytes);
      const result = await exec(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict'; import {open} from 'node:fs/promises'; import {join} from 'node:path'; import {pathToFileURL} from 'node:url';
const {captureNativeCode} = await import(pathToFileURL(process.argv[1]).href);
const probe = await open(join(process.argv[2], 'native.dylib')); const prototype = Object.getPrototypeOf(probe), stat = prototype.stat, read = prototype.read; await probe.close();
const controller = new AbortController(), reason = new Error('controlled_cancel'), io = Object.assign(new Error('read_failure'), {code:'EIO'}), mode = process.argv[3]; let opened;
prototype.stat = async function(...args) {opened=this; const value=await stat.apply(this,args); if(mode==='metadata-abort')controller.abort(reason); return value;};
prototype.read = async function(...args) {if(mode==='read-error')throw io; const value=await read.apply(this,args); if(mode==='read-abort')controller.abort(reason); return value;};
try {await assert.rejects(captureNativeCode([process.argv[2]],controller.signal), error => mode==='metadata-abort'?error===reason:mode==='read-error'?error===io:error.name==='AbortError'&&error.cause===reason); assert.equal(opened.fd,-1); await new Promise(resolve=>setImmediate(resolve)); console.log('caught');} finally {prototype.stat=stat;prototype.read=read;}
`, api.modulePath, root, mode], {timeout: 10000});
      assert.equal(result.stdout.trim(), 'caught'); assert.equal(result.stderr, '');
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 16});
