import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import signApp from '../../../scripts/builder-hooks/sign.mjs';
import {verifyManifest, writeManifest} from '../../../scripts/research/manifest.ts';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {asyncProperty, fc} from '../../property-support.mjs';

const {withResearchProcessGuard} = await importTypeScriptModule('src/main/plugins/research/process-guard.ts', {platform: 'node'});
const {ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts', {
  platform: 'node', external: ['yauzl'], tempDir: resolve('.runtime/tmp')
});

asyncProperty(['ab872e4'], 'nested tools are signed before the refreshed manifest and outer app seal',
  [fc.integer({min: 1, max: 3}), fc.uint8Array({minLength: 1, maxLength: 128})], async (count, payload) => {
    const temporary = await mkdtemp(join(tmpdir(), 'roc-property-signing-'));
    try {
      const app = join(temporary, 'Fixture.app'), contents = join(app, 'Contents');
      const root = join(contents, 'Resources', 'research-toolchain');
      await mkdir(join(contents, 'MacOS'), {recursive: true});
      await mkdir(join(root, 'bin'), {recursive: true});
      await copyFile('/usr/bin/true', join(contents, 'MacOS', 'Fixture'));
      const tools = Array.from({length: count}, (_, i) => join(root, 'bin', `tool-${i}`));
      for (const tool of tools) await copyFile('/usr/bin/true', tool);
      await writeFile(join(root, 'notes.txt'), payload);
      await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.roc.property-signing</string>
<key>CFBundleExecutable</key><string>Fixture</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1.0.0</string></dict></plist>`);
      const original = await writeManifest(root, {architecture: 'arm64', versions: {}, lockHashes: {}});
      const visited = [];
      await signApp({app, platform: 'darwin', identity: '-', identityValidation: false, preAutoEntitlements: false,
        optionsForFile(path) {visited.push(path); return {hardenedRuntime: false, timestamp: 'none'};}});
      assert.equal(visited.at(-1), app);
      assert.ok(tools.every(tool => visited.includes(tool) && visited.indexOf(tool) < visited.indexOf(app)));
      const manifest = await verifyManifest(root);
      assert.notDeepEqual(manifest.entries, original.entries);
      const verified = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {encoding: 'utf8'});
      assert.equal(verified.status, 0, verified.stderr);
      await writeFile(tools[0], Buffer.concat([await readFile(tools[0]), Buffer.from(payload)]));
      await assert.rejects(verifyManifest(root), /research_toolchain_integrity_mismatch/);
      assert.notEqual(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status, 0);
    } finally {await rm(temporary, {recursive: true, force: true});}
  }, {numRuns: 4, timeout: 120_000});

function launchGuard(exitCode, marker) {
  return withResearchProcessGuard((executable, remove) => new Promise((resolve, reject) => {
    const child = spawn(executable, [String(process.pid), '/usr/bin/sandbox-exec', '-p',
      '(version 1) (allow default)', '/bin/sh', '-c', `printf '%s' '${marker}'; printf '%s' '${marker}-err' >&2; exit ${exitCode}`],
    {detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe']});
    let stdout = '', stderr = '', control = '', removal;
    const timeout = setTimeout(() => {
      try {process.kill(-child.pid, 'SIGKILL');} catch (error) {if (error.code !== 'ESRCH') reject(error);}
      reject(new Error('process guard timed out'));
    }, 10_000);
    child.stdout.on('data', chunk => {stdout += chunk;});
    child.stderr.on('data', chunk => {stderr += chunk;});
    child.stdio[3].on('data', chunk => {
      control += chunk;
      if (removal === undefined && control.includes('\n')) removal = remove();
    });
    child.on('error', error => {clearTimeout(timeout); reject(error);});
    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      void Promise.resolve(removal).then(() => resolve({code, signal, stdout, stderr, control}), reject);
    });
    child.stdin.end();
  }));
}

asyncProperty(['b312744'], 'parallel native launches retain each child output and actual exit status',
  [fc.array(fc.integer({min: 0, max: 125}), {minLength: 2, maxLength: 24}), fc.nat(1_000_000)], async (exitCodes, nonce) => {
    const results = await Promise.all(exitCodes.map((code, index) => launchGuard(code, `case-${nonce}-${index}`)));
    for (const [index, result] of results.entries()) {
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.signal, null);
      assert.equal(result.stdout, `case-${nonce}-${index}`);
      assert.equal(result.stderr, `case-${nonce}-${index}-err`);
      assert.match(result.control, new RegExp(`^[1-9]\\d*\\nexit ${exitCodes[index]}\\n$`, 'u'));
    }
  }, {numRuns: 25, timeout: 120_000, examples: [[[1, 0, 3, 125], 0]]});

asyncProperty(['402742a'], 'offline Tectonic compiles UTF-8 inputenc across document classes and font sizes',
  [fc.constantFrom('article', 'ctexart'), fc.constantFrom(10, 11, 12), fc.constantFrom('café', 'naïve', 'résumé'), fc.nat(999)],
  async (documentClass, size, word, nonce) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-property-inputenc-')));
    try {
      const tools = new ResearchToolchain(await realpath(process.env.ROC_WRITING_TEST_TOOLCHAIN ?? '.runtime/research-toolchain/darwin-arm64'));
      const status = await tools.status();
      assert.equal(status.available, true, `Prepare the locked research toolchain first: ${JSON.stringify(status)}`);
      const outputDir = join(root, 'compiled'); await mkdir(outputDir);
      const options = [`${size}pt`, ...(documentClass === 'ctexart' ? ['fontset=fandol'] : [])];
      const text = `Legacy UTF-8 input: ${word}. Sample ${nonce}.`;
      await writeFile(join(root, 'main.tex'), `\\documentclass[${options.join(',')}]{${documentClass}}\n\\usepackage[utf8]{inputenc}\n\\begin{document}\n${text}\n\\end{document}\n`);
      const result = await tools.compile({rootPath: root, entryPath: 'main.tex', outputDir, jobDir: root,
        admission: {projectId: 'property-inputenc', priority: 'user'}});
      assert.equal(result.exitCode, 0, JSON.stringify(result));
      const task = getDocument({data: new Uint8Array(await readFile(join(outputDir, 'main.pdf'))), useSystemFonts: true});
      try {
        const document = await task.promise;
        const items = (await (await document.getPage(1)).getTextContent()).items;
        assert.ok(items.map(item => item.str).join(' ').includes(text));
      } finally {await task.destroy();}
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 8, timeout: 180_000, examples: [['article', 10, 'café', 0], ['ctexart', 10, 'café', 0]]});
