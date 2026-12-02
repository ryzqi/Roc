import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const supported = process.platform === 'darwin' && process.arch === 'arm64';

async function readLivePid(directory, signal) {
  while (true) {
    signal.throwIfAborted();
    try {
      const pid = Number(await readFile(join(directory, 'ready'), 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0) {
        process.kill(pid, 0);
        return pid;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(10, undefined, { signal });
  }
}

test('independent document stages coexist in real sandboxes and a reduced budget waits for process exit',
  { skip: !supported, timeout: 25_000 }, async () => {
    const runner = await importTypeScriptModule('src/main/plugins/research/process-runner.ts', {
      platform: 'node', tempDir: '.runtime/tmp'
    });
    const root = await mkdtemp('/private/tmp/roc-ovis-admission-');
    const inference = join(root, 'inference'), preparation = join(root, 'preparation'), finalization = join(root, 'finalization');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    const scope = { projectId: null, priority: 'user', resourceClass: 'parse' };
    // The permissions and process supervision match a real stage. Both commands only report their PID and sleep.
    const run = async (admission, directory, gpu, onAdmitted) => {
      const result = await runner.runResearchProcess({
        command: '/bin/bash', args: ['--noprofile', '--norc', '-c', 'echo $$ > ready; while [ ! -f finish ]; do /bin/sleep 0.05; done'],
        cwd: directory, readablePaths: ['/bin/sleep'], writablePaths: [directory], additionalExecutables: ['/bin/sleep'],
        environment: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000, signal, networkAccess: 'none',
        resourceLimits: { mode: 'monitored', cpuTimeMs: 5000, maxResidentBytes: 64 * 1024 ** 2 },
        writeLimits: [{ path: directory, maxFileBytes: 64, maxTotalBytes: 128, maxFiles: 2, maxEntries: 2 }],
        admission: { ...admission, resourceClass: gpu ? 'parse' : 'native-parse' }, allowGpuAcceleration: gpu, onAdmitted
      });
      assert.equal(result.exitCode, 0, result.stderr);
    };
    const tasks = [], nextStageRequested = Promise.withResolvers();
    let nextStageAdmitted = false;
    try {
      await Promise.all([inference, preparation, finalization].map(directory => mkdir(directory)));
      runner.setResearchProcessResourcePolicy({ background: false, pressure: false, allowOvisOverlap: true });
      tasks.push(runner.withOvisDocumentAdmission(scope, signal, admitted => run(admitted, inference, true)));
      tasks.push(runner.withOvisDocumentAdmission(scope, signal, async admitted => {
        await run(admitted, preparation, false);
        nextStageRequested.resolve();
        await run(admitted, finalization, false, () => { nextStageAdmitted = true; });
      }));
      const complete = Promise.all(tasks);
      void complete.catch(error => controller.abort(error));
      const [gpuPid, cpuPid] = await Promise.all([readLivePid(inference, signal), readLivePid(preparation, signal)]);
      assert.notEqual(gpuPid, cpuPid);
      process.kill(gpuPid, 0);
      process.kill(cpuPid, 0);
      runner.setResearchProcessResourcePolicy({ background: false, pressure: true });
      await writeFile(join(preparation, 'finish'), '');
      await Promise.race([nextStageRequested.promise, complete]);
      await nextTurn();
      assert.equal(nextStageAdmitted, false);
      await assert.rejects(access(join(finalization, 'ready')), { code: 'ENOENT' });
      process.kill(gpuPid, 0);
      await writeFile(join(inference, 'finish'), '');
      await readLivePid(finalization, signal);
      assert.throws(() => process.kill(gpuPid, 0), { code: 'ESRCH' });
      await writeFile(join(finalization, 'finish'), '');
      await complete;
    } finally {
      controller.abort();
      await Promise.allSettled(tasks);
      runner.setResearchProcessResourcePolicy({ background: false, pressure: false });
      await rm(root, { recursive: true, force: true });
    }
  });
