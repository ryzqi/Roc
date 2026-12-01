import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {build} from 'esbuild';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

test('supervised parser returns a bounded receipt for a valid result larger than stdout capacity', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64'
}, async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  const directory = await mkdtemp(resolve('.runtime/tmp/large-result-receipt-'));
  try {
    const root = join(directory, 'library'), job = join(root, 'job'), output = join(job, 'output');
    await mkdir(job, {recursive: true});
    const sourcePath = join(root, 'source.html'), cli = join(directory, 'research-job-cli.mjs');
    const source = '<html><body><p>' + 'evidence '.repeat(1024 * 1024) + '</p></body></html>';
    const expectedSourceHash = createHash('sha256').update(source).digest('hex');
    await writeFile(sourcePath, source);
    await build({entryPoints: ['src/main/plugins/research/research-job-cli.ts'], bundle: true, platform: 'node',
      format: 'esm', packages: 'external', outfile: cli, logLevel: 'silent'});
    const [{runResearchProcess}, {readDocumentParseResult}] = await Promise.all([
      'process-runner', 'document-result-receipt'
    ].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node', tempDir: directory})));
    const executable = createRequire(import.meta.url)('electron');
    const result = await runResearchProcess({command: executable, args: [cli], cwd: job,
      readablePaths: [directory, resolve('package.json'), resolve('node_modules'), executable, resolve(dirname(executable), '..')],
      writablePaths: [job], environment: {ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin:/usr/sbin:/sbin'},
      networkAccess: 'none', allowGpuAcceleration: false, timeoutMs: 60000, terminationGraceMs: 1000,
      resourceLimits: {mode: 'monitored', cpuTimeMs: 120000, maxResidentBytes: 1024 ** 3},
      writeLimits: [{path: job, maxFileBytes: 128 * 1024 ** 2, maxTotalBytes: 512 * 1024 ** 2, maxFiles: 100, maxEntries: 200}],
      admission: {projectId: null, priority: 'user', resourceClass: 'native-parse'},
      input: JSON.stringify({operation: 'parse_document', projectRoot: root, sourcePath, outputDir: output, expectedSourceHash,
        options: {tier: 'compact', device: 'cpu', pageRange: ''}, modelFiles: null, modelManifest: ''})});
    assert.equal(result.exitCode, 0, result.stderr);
    const envelope = JSON.parse(result.stdout); assert.equal(envelope.ok, true);
    assert.ok(Buffer.byteLength(result.stdout) < 1024);
    assert.ok(envelope.result.artifact.bytes > 16 * 1024 ** 2);
    const parsed = await readDocumentParseResult(output, envelope.result, expectedSourceHash);
    assert.equal(parsed.content.length, 9 * 1024 ** 2 - 1);
    assert.equal(parsed.content, parsed.blocks[0].text);
    assert.equal(parsed.sourceHash, expectedSourceHash);
    assert.equal((await readFile(join(output, parsed.artifacts.structuredContent))).length, envelope.result.artifact.bytes);
  } finally {await rm(directory, {recursive: true, force: true});}
});
