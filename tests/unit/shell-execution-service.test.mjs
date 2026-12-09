import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {setTimeout as delay} from 'node:timers/promises';

let root, api;
before(async () => {
  root = await mkdtemp(join(process.cwd(), '.runtime', 'shell-artifact-'));
  const outfile = join(root, 'api.mjs');
  await build({stdin: {contents: `
    export {ShellExecutionService} from './src/main/services/shell-execution-service';
    export {MacOsIsolatedEnvironment} from './src/main/services/execution-environment';
    export {shellExecutionResultSchema} from './src/shared/schemas/ipc-workspace';
    export {setFault, getClosed, getOpened} from 'artifact-fs-test';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm',
    logLevel: 'silent', plugins: [{name: 'artifact-faults', setup(build) {
      build.onResolve({filter: /^(node:fs|artifact-fs-test)$/}, args => {
        if (args.path === 'artifact-fs-test' || /shell-(execution-service|output-artifact)\.ts$/.test(args.importer)) {
          return {path: 'artifact-fs-test', namespace: 'faults'};
        }
      });
      build.onLoad({filter: /.*/, namespace: 'faults'}, () => ({loader: 'js', contents: `
        import * as fs from 'node:fs';
        export * from 'node:fs';
        let fault, closed = 0, opened = 0;
        export function setFault(value) { fault = value; closed = 0; opened = 0; }
        export function getClosed() { return closed; }
        export function getOpened() { return opened; }
        function failure(code) { return Object.assign(new Error(code + ': artifact unavailable'), {code}); }
        export function createWriteStream(path, options) {
          if (fault === 'create') throw failure('EMFILE');
          return fs.createWriteStream(path, {...options, fs: {...fs,
            open(...args) {
              const callback = args.pop();
              fs.open(...args, (error, fd) => { if (!error) opened++; callback(error, fd); });
            },
            write(...args) {
              if (fault === 'write') return queueMicrotask(() => args.at(-1)(failure('ENOSPC')));
              fs.write(...args);
            },
            writev(...args) {
              if (fault === 'write') return queueMicrotask(() => args.at(-1)(failure('ENOSPC')));
              fs.writev(...args);
            },
            close(fd, callback) {
              const close = () => fs.close(fd, error => { closed++; callback(error ?? (fault === 'close' ? failure('EIO') : null)); });
              if (fault === 'slow_close') setTimeout(close, 20); else close();
            }
          }});
        }
        export function rmSync(...args) { if (fault === 'cleanup') throw failure('EACCES'); return fs.rmSync(...args); }
        export function writeFileSync(...args) { if (fault === 'write') throw failure('ENOSPC'); return fs.writeFileSync(...args); }
      `}));
    }}]});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => { if (root) await rm(root, {recursive: true, force: true}); });

async function fixture(fault) {
  api.setFault(fault);
  const directory = await mkdtemp(join(root, 'case-'));
  const teeDir = join(directory, 'tee');
  const service = new api.ShellExecutionService({}, {getExecutionMetadata: () => ({teeDir})}, {});
  return {directory, teeDir, service};
}

const largeCommand = "printf '%100000s' x; printf problem >&2; exit 7";

for (const fault of ['create', 'write', 'close']) {
  test(`artifact ${fault} failure preserves bounded command output and exit status`, {timeout: 5000}, async () => {
    const {directory, teeDir, service} = await fixture(fault);
    const result = await service.executeAsync({command: largeCommand, cwd: directory, source: 'terminal'});
    assert.equal(result.exitCode, 7);
    assert.ok(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 64 * 1024);
    assert.ok(result.stdout.length > 0);
    assert.equal(result.truncated, true);
    assert.equal(result.teePath, undefined);
    assert.match(result.artifactError, /EMFILE|ENOSPC|EIO/);
    assert.deepEqual(api.shellExecutionResultSchema.parse(result), result, 'IPC retains artifact diagnostic');
    assert.deepEqual(await readdir(teeDir), []);
    assert.equal(api.getOpened(), api.getClosed());
  });
}

test('artifact directory creation failure does not prevent shell execution', async () => {
  const {directory, teeDir, service} = await fixture();
  await writeFile(teeDir, 'not a directory');
  const result = await service.executeAsync({command: 'printf safe', cwd: directory, source: 'terminal'});
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'safe');
  assert.equal(result.truncated, false);
  assert.match(result.artifactError, /EEXIST|ENOTDIR/);
  assert.equal(await readFile(teeDir, 'utf8'), 'not a directory');
});

test('artifact cleanup failure is returned independently of successful shell output', async () => {
  const {directory, service} = await fixture('cleanup');
  const result = await service.executeAsync({command: 'printf safe', cwd: directory, source: 'terminal'});
  assert.equal(result.stdout, 'safe');
  assert.equal(result.exitCode, 0);
  assert.equal(result.teePath, undefined);
  assert.match(result.artifactError, /EACCES/);
  assert.equal(api.getClosed(), 1);
});

test('truncated output returns a flushed artifact; ordinary output removes it before returning', async () => {
  const {directory, teeDir, service} = await fixture('slow_close');
  const result = await service.executeAsync({command: largeCommand, cwd: directory, source: 'terminal'});
  assert.equal(result.exitCode, 7);
  assert.equal(result.truncated, true);
  assert.equal(result.artifactError, undefined);
  const artifact = await readFile(result.teePath, 'utf8');
  assert.ok(artifact.includes('x'));
  assert.ok(artifact.includes('problem'));
  assert.equal(api.getClosed(), 1, 'the advertised artifact must already be closed');
  const next = await service.executeAsync({command: 'printf ordinary', cwd: directory, source: 'terminal'});
  assert.equal(next.stdout, 'ordinary');
  assert.equal(next.truncated, false);
  assert.equal(next.teePath, undefined);
  assert.equal((await readdir(teeDir)).length, 1);
  assert.equal(api.getClosed(), 2);
});

test('synchronous terminal output keeps its result when artifact persistence fails', async () => {
  const {directory, service} = await fixture('write');
  const result = service.execute({command: "printf '%100000s' x", cwd: directory, source: 'terminal'});
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.byteLength(result.stdout), 64 * 1024);
  assert.equal(result.truncated, true);
  assert.equal(result.teePath, undefined);
  assert.match(result.artifactError, /ENOSPC/);
});

test('spawn failure and deadline still close artifact resources despite write errors', async () => {
  const {directory, teeDir, service} = await fixture('write');
  const failed = await service.execFileAsync('/nonexistent/roc-shell', [], directory);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /ENOENT/);
  assert.equal(api.getOpened(), api.getClosed());
  await assert.rejects(service.execFileAsync('/bin/zsh', ['-f', '-c', 'printf ready; sleep 30'], directory, {}, undefined, false,
    {maxDurationMs: 30, maxOutputBytes: 1024, captureArtifact: true}), /shell_execution_deadline_exceeded/);
  assert.equal(api.getOpened(), api.getClosed());
  assert.deepEqual(await readdir(teeDir), []);
});

test('cancellation kills the child process group even when artifact capture fails', {timeout: 5000}, async () => {
  const {directory, teeDir, service} = await fixture('write');
  const controller = new AbortController();
  const pending = service.executeAsync({source: 'terminal', cwd: directory, signal: controller.signal,
    command: 'sleep 30 & worker=$!; printf "%s" "$worker" > child.pid; printf ready; wait'});
  const stopped = assert.rejects(pending, /shell_execution_aborted/);
  try {
    let pid;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { pid = Number(await readFile(join(directory, 'child.pid'), 'utf8')); if (pid > 0) break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await delay(5);
    }
    assert.ok(pid > 0, 'real child must start before cancellation');
    controller.abort();
    await stopped;
    assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH');
    assert.equal(api.getOpened(), api.getClosed());
    assert.deepEqual(await readdir(teeDir), []);
  } finally { controller.abort(); await stopped; }
});


test('unlimited command execution creates no deadline timer and still responds to cancellation', async () => {
  const {directory, service} = await fixture();
  const originalSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  globalThis.setTimeout = (callback, milliseconds, ...args) => {scheduled.push(milliseconds); return originalSetTimeout(callback, milliseconds, ...args);};
  try {
    const host = await service.execFileAsync('/bin/zsh', ['-f', '-c', 'printf host'], directory, {}, undefined, false,
      {maxDurationMs: null, maxOutputBytes: 1024, captureArtifact: false});
    assert.equal(host.stdout, 'host');
    assert.equal(scheduled.includes(30000), false); assert.equal(scheduled.includes(120000), false);
    if (process.platform === 'darwin') {
      const environment = new api.MacOsIsolatedEnvironment(directory, 'isolated_read');
      try {
        scheduled.length = 0;
        const sandbox = await environment.execute({file: '/bin/zsh', args: ['-f', '-c', 'printf sandbox'], timeoutMs: null});
        assert.equal(sandbox.stdout, 'sandbox');
        assert.equal(scheduled.includes(30000), false); assert.equal(scheduled.includes(120000), false);
        const controller = new AbortController();
        const pending = environment.execute({file: '/bin/zsh', args: ['-f', '-c', 'sleep 30'], timeoutMs: null, signal: controller.signal});
        controller.abort(); await assert.rejects(pending, /isolated_environment_aborted/);
      } finally {environment.dispose();}
    }
  } finally {globalThis.setTimeout = originalSetTimeout;}
});
