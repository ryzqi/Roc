import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {access, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {fc, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {createResearchFixture, documentPublicationTools, loadResearchTestApi} from '../fixtures/research-test-kit.mjs';

let api, store, capture, adapter, parsed, ovisParser;
before(async () => {[api, store, capture, adapter, parsed, ovisParser] = await Promise.all([loadResearchTestApi(),
  ...['ovis-model-store', 'ovis-source-artifact', 'ovis-document-adapter', 'ovis-parsed-document', 'ovis-document-parser']
    .map(name => importTypeScriptModule(name === 'ovis-document-parser'
        ? 'tests/unit/fixtures/ovis-document-parser.ts' : `src/main/plugins/research/${name}.ts`, {platform: 'node',
      external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs'], tempDir: '.runtime/tmp'}))]);});
after(() => api?.dispose());
const hash = value => createHash('sha256').update(value).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 30}).map(xs => xs.join(''));
const revision = '702a71f233a208be050b12779ee29fdd1eb2dab3';
const model = {engine: 'ovisocr3-mlx', revision, quantization: '8bit', groupSize: 64, visionPrecision: 'bfloat16', device: 'metal',
  installationReceiptSha256: 'a'.repeat(64), inferenceSha256: 'b'.repeat(64),
  promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
const logger = {info() {}, warn() {}, error() {}};
async function installation(parent, bytes) {
  const root = join(parent, 'installed'), pythonBase = join(parent, 'python'); await mkdir(root); await mkdir(pythonBase);
  for (const area of ['model-8bit', 'runtime', 'spec', 'tools']) await mkdir(join(root, area));
  const executable = join(pythonBase, 'python'), sharedLibrary = join(pythonBase, 'libpython.dylib'), inferenceScript = join(parent, 'infer.py');
  await writeFile(executable, 'python'); await writeFile(sharedLibrary, 'library'); await writeFile(inferenceScript, '# inference');
  await symlink(executable, join(root, 'runtime/python')); await writeFile(join(root, 'model-8bit/weights'), bytes);
  const prompt = 'property fixture prompt', distribution = {repository: 'fixture/ovis-8bit', revision,
    quantization: {bits: 8, group_size: 64, mode: 'affine'}, visionDtype: 'bfloat16'};
  await mkdir(join(root, 'model-8bit/prompts'));
  await writeFile(join(root, 'model-8bit/prompts/document_structured.txt'), prompt);
  await writeFile(join(root, 'spec/prequantized.lock.json'), JSON.stringify({schemaVersion: 1,
    model: {...distribution, files: [{path: 'weights', size: bytes.length, sha256: hash(bytes)},
      {path: 'prompts/document_structured.txt', size: Buffer.byteLength(prompt), sha256: hash(prompt)}]}}));
  const files = {};
  async function visit(directory) {
    for (const name of await readdir(directory)) {
      const path = join(directory, name), info = await lstat(path), mode = info.mode & 0o7777, key = relative(root, path);
      if (info.isSymbolicLink()) files[key] = {type: 'symlink', mode, target: await readlink(path)};
      else if (info.isDirectory()) {files[key] = {type: 'directory', mode}; await visit(path);}
      else files[key] = {type: 'file', mode, size: info.size, sha256: hash(await readFile(path))};
    }
  }
  await visit(root);
  const receipt = {schemaVersion: 2, status: 'installed', files,
    python: {basePrefix: pythonBase, executable, executableSha256: hash('python'), sharedLibrary, sharedLibrarySha256: hash('library'),
      pythonVersion: '3.14.10', implementation: 'cpython', machine: 'arm64', freeThreaded: false},
    dependencies: {mlx: '0.32.5', 'mlx-vlm': '0.8.1'}, model: distribution};
  const receiptBytes = Buffer.from(JSON.stringify(receipt)); await writeFile(join(root, 'receipt.json'), receiptBytes);
  return {root, receipt, input: {root, pythonBase, inferenceScript,
    identity: {...model, installationReceiptSha256: hash(receiptBytes), inferenceSha256: hash('# inference'), promptSha256: hash(prompt)}}};
}
asyncProperty(['0ef451d', '3b8acb7'], 'Ovis inventories tolerate only unrecorded regular Finder metadata and lightweight status never authorizes changed model bytes',
  [fc.uint8Array({minLength: 1, maxLength: 4000}), fc.subarray(['', 'runtime', 'model-8bit', 'spec', 'tools']),
    fc.integer({min: 1, max: 8}), fc.constantFrom('directory', 'symlink')], async (raw, directories, count, invalidType) => {
    const root = await realpath(await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'roc-property-model-')));
    try {
      const bytes = Buffer.from(raw), f = await installation(root, bytes), signal = new AbortController().signal;
      for (const directory of directories) await writeFile(join(f.root, directory, '.DS_Store'), raw);
      const intact = await store.inspectOvisInstallation(f.input, signal);
      assert.equal(intact.entries, Object.keys(f.receipt.files).length);
      assert.equal(intact.bytes, Object.values(f.receipt.files).reduce((n, file) => n + (file.size ?? 0), 0));
      assert.equal(intact.qualityQualified, false);
      const manager = new store.OvisModelStore(f.input), holders = await Promise.all(Array.from({length: count}, () => manager.acquire(signal)));
      assert.equal(manager.busy, true);
      for (const holder of holders.slice(0, -1)) {holder.release(); holder.release(); assert.equal(manager.busy, true);}
      holders.at(-1).release(); holders.at(-1).release(); assert.equal(manager.busy, false);
      const before = await store.readOvisInstallationStatus(f.input, signal);
      bytes[bytes.length - 1] ^= 255; await writeFile(join(f.root, 'model-8bit/weights'), bytes);
      assert.deepEqual(await store.readOvisInstallationStatus(f.input, signal), before);
      await assert.rejects(manager.acquire(signal), /research_ovis_installation_changed/u); assert.equal(manager.busy, false);
      await writeFile(join(f.root, 'model-8bit/weights'), raw);
      const path = join(f.root, 'runtime/.DS_Store'); await rm(path, {force: true});
      if (invalidType === 'directory') await mkdir(path); else await symlink(f.input.inferenceScript, path);
      await assert.rejects(store.inspectOvisInstallation(f.input, signal), /inventory_changed/u);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

async function sourcePdf(path, text, count = 1) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= count; n++) pdf.addPage([200, 240]).drawText(`Native ${text} page ${n}`, {font, x: 10, y: 120, size: 9});
  const bytes = Buffer.from(await pdf.save()); await writeFile(path, bytes); return bytes;
}
function responsePage(binding, text) {
  const raw = JSON.stringify([{category: 'text', content: `Original ${text} method.`, bbox: [20, 20, 800, 200]}]);
  return adapter.adaptOvisPage(Buffer.from(raw), {protocolVersion: 1, sourceHash: binding.sourceHash,
    inputImageSha256: binding.inputImageSha256, model: binding.model, page: binding.frame.page,
    width: binding.frame.width, height: binding.frame.height, rawSha256: hash(raw),
    generation: {finishReason: 'stop', generationTokens: 2, tokenIds: [17, 248046]}}, binding);
}
asyncProperty(['456d584', '7c43701'], 'generated Ovis stage handoffs bind selected source pages and reject forged paths, hashes or dimensions before inference',
  [word, fc.integer({min: 1, max: 3}), fc.constantFrom('path', 'source', 'inode', 'model', 'width', 'bytes')], async (text, pages, damage) => {
    const root = await realpath(await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'roc-property-stages-')));
    try {
      const sourcePath = join(root, 'source.pdf'), bytes = await sourcePdf(sourcePath, text, pages);
      const input = {projectRoot: root, sourcePath, outputDir: join(root, 'output'), sourceKind: 'pdf', pages: [pages],
        expectedSourceHash: hash(bytes), installation: {root, pythonBase: root, inferenceScript: join(root, 'unused.py'), identity: model},
        signal: new AbortController().signal, timeoutMs: 60000, admission: {projectId: 'stages', priority: 'user', resourceClass: 'parse'}};
      const prepared = JSON.parse(JSON.stringify(await capture.prepareOvisSource(input)));
      assert.deepEqual(prepared.requests.map(r => r.binding.frame.page), [pages]);
      assert.ok(Buffer.byteLength(JSON.stringify(prepared)) < 32768); assert.equal(JSON.stringify(prepared).includes(`Native ${text}`), false);
      await assert.rejects(access(join(input.outputDir, 'manifest.json')), {code: 'ENOENT'});
      const forged = structuredClone(prepared);
      if (damage === 'path') forged.rendered[0].image.path = '../foreign.png';
      if (damage === 'source') forged.job.sourceHash = 'f'.repeat(64);
      if (damage === 'inode') forged.outputIdentity.ino++;
      if (damage === 'model') forged.requests[0].binding.model.inferenceSha256 = 'f'.repeat(64);
      if (damage === 'width') forged.requests[0].binding.frame.width++;
      if (damage === 'bytes') forged.totalBytes--;
      await assert.rejects(capture.finishOvisSource(input, forged, () => assert.fail('forged stage reached inference')));
      const result = await capture.finishOvisSource(input, prepared, async request => {
        for (const [index, {binding}] of request.pages.entries()) await request.onPage(responsePage(binding, text), index);
        return {pages: [], process: {exitCode: 0, stdout: '', stderr: ''}};
      });
      const evidence = JSON.parse(await readFile(join(input.outputDir, result.pages[0].evidence.path), 'utf8'));
      assert.ok(evidence.native.text.includes(`Native ${text}`)); assert.equal(JSON.parse(evidence.raw)[0].content, `Original ${text} method.`);
      await assert.rejects(access(join(input.outputDir, 'native')), {code: 'ENOENT'});
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 12});

asyncProperty(['9420508'], 'immutable Ovis project generations refuse generated evidence substitutions and preserve the last published index',
  [word, fc.constantFrom('evidence', 'manifest', 'image')], async (text, damage) => {
    const root = await realpath(await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'roc-property-ovis-index-'))), workspace = join(root, 'workspace'); await mkdir(workspace);
    const f = createResearchFixture(api, 'reading', workspace); let indexer, embeddings;
    try {
      await sourcePdf(join(workspace, 'paper.pdf'), text);
      const {projectId, revision: settingsRevision, ...settings} = f.repository.indexing.settings(f.project.id);
      f.repository.indexing.saveSettings(projectId, settingsRevision, {...settings, kinds: ['pdf'], watch: false});
      embeddings = new api.ResearchEmbeddingService(f.repository.knowledge, {embed: async () => assert.fail('unexpected embedding')},
        {secrets: {get: async () => null}, logger});
      let mutate = false, leaseCount = 0;
      const storage = join(root, 'storage');
      indexer = new api.ResearchIndexService(f.repository, documentPublicationTools(api, {
        identity: async () => hash(JSON.stringify(model)), defaultParseOptions: () => ({tier: 'complete', device: 'auto', pageRange: ''}),
        async parseDocument(input) {
          const result = await ovisParser.parseOvisDocument({...input, sourceKind: 'pdf', pages: null, timeoutMs: 60000,
            admission: {...input.admission, resourceClass: 'parse'}}, {acquire: async () => {
              leaseCount++; return {installation: {identity: model}, release() {leaseCount--;}};
            }}, {capture: options => capture.createOvisSourceArtifact(options, async worker => ({process: {exitCode: 0},
              pages: worker.pages.map(({binding}) => responsePage(binding, text))})), write: parsed.writeOvisParsedDocument});
          if (mutate) {
            const manifest = JSON.parse(await readFile(join(input.outputDir, 'manifest.json'), 'utf8'));
            const relativePath = damage === 'manifest' ? 'manifest.json' : damage === 'evidence' ? manifest.pages[0].evidence.path : manifest.pages[0].image.path;
            await writeFile(join(input.outputDir, relativePath), '{}');
          }
          return result;
        }
      }), embeddings, storage, logger);
      const run = async () => {
        f.repository.indexing.requestScan(projectId, true); await indexer.scan(projectId, new AbortController().signal);
        const job = f.repository.indexing.beginJob(f.repository.indexing.nextJob().id); await indexer.process(job, new AbortController().signal);
        return {job: f.repository.indexing.job(job.id), payload: f.repository.indexing.cached(job.fileId).payload};
      };
      const initial = await run(); assert.equal(initial.job.status, 'ready', initial.job.error); assert.equal(leaseCount, 0);
      const ir = await indexer.paperIR(projectId, initial.job.fileId); assert.ok(ir.blocks.some(b => b.text.includes(text)));
      const snapshot = () => ({chunks: f.db.prepare('SELECT * FROM research_knowledge_chunks ORDER BY id').all(),
        generations: f.db.prepare("SELECT * FROM research_scientific_index_generations WHERE status='active' ORDER BY id").all()});
      const before = snapshot(), artifacts = await readdir(join(storage, 'artifacts'));
      mutate = true; const failed = await run(); assert.equal(failed.job.status, 'failed'); assert.equal(leaseCount, 0);
      assert.match(failed.job.error, /research_ovis_artifact_changed/u); assert.deepEqual(failed.payload, initial.payload);
      assert.deepEqual(snapshot(), before); assert.deepEqual(await readdir(join(storage, 'artifacts')), artifacts);
      assert.deepEqual(await indexer.paperIR(projectId, initial.job.fileId), ir);
      const evidence = join(storage, initial.payload.artifactPath, 'evidence/page-1.json'); await writeFile(evidence, '{}');
      await assert.rejects(indexer.paperIR(projectId, initial.job.fileId), /research_ovis_artifact_changed/u);
    } finally {await indexer?.shutdown(); await embeddings?.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 12});
