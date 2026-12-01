import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import electron from 'electron';
import {PDFDocument} from 'pdf-lib';
import {loadResearchWorkerTestApi} from '../unit/fixtures/research-test-kit.mjs';

test('actual document worker scopes deny sibling documents and source writes', async () => {
  const api = await loadResearchWorkerTestApi(), root = await realpath(await mkdtemp(join(tmpdir(), 'roc-document-sandbox-')));
  try {
    const sourcePath = join(root, 'source.html'), sibling = join(root, 'private-sibling.txt');
    const parseOutputDir = join(root, 'parsed'), raw = join(root, 'inference');
    await writeFile(sourcePath, 'frozen source'); await writeFile(sibling, 'private sibling');
    await mkdir(parseOutputDir); await writeFile(join(parseOutputDir, 'evidence'), 'parsed evidence');
    await mkdir(raw); await writeFile(join(raw, 'evidence'), 'raw inference');
    // Replace only the fixture's copied CLI with a hostile probe. Scope generation,
    // admission, Seatbelt and process supervision remain the production Toolchain.
    await writeFile(join(dirname(api.modulePath), 'research-job-cli.js'), `
      import {readFile, writeFile} from 'node:fs/promises';
      let text = ''; for await (const bytes of process.stdin) text += bytes;
      const input = JSON.parse(text), result = {};
      for (const [name, path] of Object.entries(input.probe)) {
        try {result[name] = await readFile(path, 'utf8');} catch (error) {result[name] = error.code;}
      }
      try {await writeFile(input.sourcePath, 'modified source'); result.writeSource = 'allowed';}
      catch (error) {result.writeSource = error.code;}
      await writeFile(input.outputDir + '/probe-result', JSON.stringify(result));
      process.stdout.write(JSON.stringify({ok: true, result}));
    `);
    const runner = join(root, 'runner.mjs');
    await writeFile(runner, `
      import {mkdir} from 'node:fs/promises';
      import {z} from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'node_modules/zod/index.js')).href)};
      const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(api.modulePath).href)});
      const input = JSON.parse(process.argv[2]), tools = new ResearchToolchain(null), results = {};
      for (const operation of ['parse_document', 'inspect_document_metadata', 'prepare_ovis_source', 'finish_ovis_source', 'collect_document_publication', 'render_pdf']) {
        const jobDir = input.projectRoot + '/job-' + operation; await mkdir(jobDir);
        results[operation] = await tools.job({...input, outputDir: jobDir, jobDir}, {operation,
          options: {tier:'compact', device:'cpu', pageRange:''}, modelFiles:null, probe:input.probe}, z.record(z.string(),z.string()),
          operation === 'finish_ovis_source' ? [input.raw] : operation === 'collect_document_publication' ? [input.parsed] : []);
      }
      process.stdout.write(JSON.stringify(results));
    `);
    const {stdout} = await promisify(execFile)(electron, [runner, JSON.stringify({projectRoot:root, sourcePath, parsed:parseOutputDir, raw,
      admission:{projectId:null,priority:'user'}, probe:{source:sourcePath,sibling,parsed:join(parseOutputDir,'evidence'),raw:join(raw,'evidence')}})],
    {env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},timeout:60000,maxBuffer:1024**2});
    const results = JSON.parse(stdout), denied = value => assert.match(value, /^(?:EPERM|EACCES)$/u);
    for (const [operation, result] of Object.entries(results)) {
      denied(result.sibling); denied(result.writeSource);
      if (operation === 'collect_document_publication') {denied(result.source); assert.equal(result.parsed,'parsed evidence');}
      else {assert.equal(result.source,'frozen source',operation); denied(result.parsed);}
      if (operation === 'finish_ovis_source') assert.equal(result.raw,'raw inference');
      else denied(result.raw);
    }
  } finally {api.dispose(); await rm(root,{recursive:true,force:true});}
});

test('real PDF preview still renders through the source-only Toolchain sandbox', async () => {
  const api = await loadResearchWorkerTestApi(), root = await realpath(await mkdtemp(join(tmpdir(), 'roc-render-sandbox-')));
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 400]).drawText('Source-only preview', {x: 20, y: 300, size: 12});
    const bytes = Buffer.from(await pdf.save()), sourcePath = join(root, 'source.pdf'), jobDir = join(root, 'job');
    await writeFile(sourcePath, bytes); await mkdir(jobDir);
    const runner = join(root, 'runner.mjs');
    await writeFile(runner, `
      const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(api.modulePath).href)});
      const result = await new ResearchToolchain(null).renderPdf(JSON.parse(process.argv[2]));
      process.stdout.write(JSON.stringify(result));
    `);
    const {stdout} = await promisify(execFile)(electron, [runner, JSON.stringify({projectRoot: root, sourcePath,
      outputDir: join(jobDir, 'output'), jobDir, page: 1, scale: 1, admission: {projectId: null, priority: 'user'}})],
    {env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, timeout: 60000, maxBuffer: 1024 ** 2});
    const result = JSON.parse(stdout);
    assert.equal(result.sourceHash, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual([result.page, result.pageCount, result.width, result.height], [1, 1, 300, 400]);
    assert.match(result.text, /Source-only preview/u);
    assert.equal(result.path, join(jobDir, 'output', 'page-1.png'));
    assert.deepEqual((await readFile(result.path)).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.deepEqual(await readFile(sourcePath), bytes);
  } finally {api.dispose(); await rm(root, {recursive: true, force: true});}
});
