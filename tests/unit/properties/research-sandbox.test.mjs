import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import electron from 'electron';
import {PDFDocument, PDFName, PDFString} from 'pdf-lib';
import {fc, asyncProperty} from '../../property-support.mjs';
import {loadResearchWorkerTestApi} from '../fixtures/research-test-kit.mjs';

let scopedApi, metadataApi;
before(async () => {
  [scopedApi, metadataApi] = await Promise.all([loadResearchWorkerTestApi(), loadResearchWorkerTestApi()]);
  // Only the fixture's copied CLI is hostile; actual scope construction,
  // admission, Seatbelt, and child supervision still come from production.
  await writeFile(join(dirname(scopedApi.modulePath), 'research-job-cli.js'), `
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
});
after(() => {scopedApi?.dispose(); metadataApi?.dispose();});
const exec = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'), {minLength: 1, maxLength: 40}).map(xs => xs.join(''));
const runElectron = (runner, input) => exec(electron, [runner, JSON.stringify(input)], {
  env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, timeout: 60000, maxBuffer: 1024 ** 2
});

asyncProperty(['7c43701'], 'generated document workers grant only their operation inputs and deny sibling reads and source writes in the actual sandbox',
  [fc.tuple(word, word, word, word)], async ([source, siblingText, parsedText, rawText]) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-property-parser-sandbox-')));
    try {
      const sourcePath = join(root, 'source.html'), sibling = join(root, 'private-sibling.txt');
      const parsed = join(root, 'parsed'), raw = join(root, 'inference');
      await Promise.all([writeFile(sourcePath, source), writeFile(sibling, siblingText), mkdir(parsed), mkdir(raw)]);
      await Promise.all([writeFile(join(parsed, 'evidence'), parsedText), writeFile(join(raw, 'evidence'), rawText)]);
      const runner = join(root, 'runner.mjs');
      await writeFile(runner, `
        import {mkdir} from 'node:fs/promises';
        import {z} from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'node_modules/zod/index.js')).href)};
        const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(scopedApi.modulePath).href)});
        const input = JSON.parse(process.argv[2]), tools = new ResearchToolchain(null), results = {};
        for (const operation of ['parse_document', 'inspect_document_metadata', 'prepare_ovis_source', 'finish_ovis_source', 'collect_document_publication', 'render_pdf']) {
          const jobDir = input.projectRoot + '/job-' + operation; await mkdir(jobDir);
          results[operation] = await tools.job({...input, outputDir: jobDir, jobDir}, {operation,
            options: {tier: 'compact', device: 'cpu', pageRange: ''}, modelFiles: null, probe: input.probe}, z.record(z.string(), z.string()),
            operation === 'finish_ovis_source' ? [input.raw] : operation === 'collect_document_publication' ? [input.parsed] : []);
        }
        process.stdout.write(JSON.stringify(results));
      `);
      const {stdout} = await runElectron(runner, {projectRoot: root, sourcePath, parsed, raw,
        admission: {projectId: null, priority: 'user'}, probe: {source: sourcePath, sibling, parsed: join(parsed, 'evidence'), raw: join(raw, 'evidence')}});
      const results = JSON.parse(stdout), denied = value => assert.match(value, /^(?:EPERM|EACCES)$/u);
      assert.equal(Object.keys(results).length, 6);
      for (const [operation, result] of Object.entries(results)) {
        denied(result.sibling); denied(result.writeSource);
        if (operation === 'collect_document_publication') {denied(result.source); assert.equal(result.parsed, parsedText);}
        else {assert.equal(result.source, source, operation); denied(result.parsed);}
        if (operation === 'finish_ovis_source') assert.equal(result.raw, rawText);
        else denied(result.raw);
      }
      assert.equal(await readFile(sourcePath, 'utf8'), source);
      assert.equal(await readFile(sibling, 'utf8'), siblingText);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 5});

asyncProperty(['456d584'], 'generated PDF metadata is decoded through the real subprocess with hash and cancellation fences before publication',
  [word, fc.uniqueArray(word, {minLength: 1, maxLength: 4}), word], async (title, authors, suffix) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-property-metadata-worker-')));
    try {
      const pdf = await PDFDocument.create(); pdf.setTitle(title); pdf.setAuthor(authors.join('; '));
      const doi = `10.5555/${suffix}`;
      pdf.context.lookup(pdf.context.trailerInfo.Info).set(PDFName.of('DOI'), PDFString.of(doi));
      pdf.addPage().drawText(title);
      const bytes = Buffer.from(await pdf.save()), sourcePath = join(root, 'source.pdf'), runner = join(root, 'runner.mjs');
      await writeFile(sourcePath, bytes);
      await writeFile(runner, `
        const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(metadataApi.modulePath).href)});
        const {input, aborted} = JSON.parse(process.argv[2]), controller = new AbortController();
        if (aborted) controller.abort(); input.signal = controller.signal;
        let metadata = null, error = null;
        try {metadata = await new ResearchToolchain(null).inspectDocumentMetadata(input);}
        catch (failure) {error = failure.code ?? failure.message;}
        process.stdout.write(JSON.stringify({metadata, error}));
      `);
      let next = 0;
      const run = async (expectedSourceHash, aborted = false) => {
        const jobDir = join(root, `job-${next++}`); await mkdir(jobDir);
        const {stdout} = await runElectron(runner, {input: {projectRoot: root, sourcePath, outputDir: join(jobDir, 'output'), jobDir,
          expectedSourceHash, admission: {projectId: null, priority: 'user'}}, aborted});
        return JSON.parse(stdout);
      };
      assert.deepEqual(await run(hash(bytes)), {error: null, metadata: {title, authors, doi: doi.toLowerCase(), arxivId: null, publishedYear: null}});
      const mismatch = hash(bytes).replace(/^./u, hash(bytes).startsWith('0') ? '1' : '0');
      assert.deepEqual(await run(mismatch), {metadata: null, error: 'research_document_source_changed'});
      assert.deepEqual(await run(hash(bytes), true), {metadata: null, error: 'research_process_cancelled'});
      assert.deepEqual(await readFile(sourcePath), bytes);
      const invalid = Buffer.from(`%PDF-invalid-${suffix}`); await writeFile(sourcePath, invalid);
      assert.deepEqual(await run(hash(invalid)), {error: null, metadata: {title: null, authors: [], doi: null, arxivId: null, publishedYear: null}});
      assert.deepEqual(await readFile(sourcePath), invalid);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 6});
