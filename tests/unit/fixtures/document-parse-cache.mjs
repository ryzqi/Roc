import {createHash} from 'node:crypto';
import {lstat, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const pageAsset = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('controlled page asset')]);
let collector;
export async function validateParse(input, operation) {
  collector ??= importTypeScriptModule('src/main/plugins/research/document-publication-worker.ts', {platform: 'node',
    external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs', 'onnxruntime-node', 'utif'], tempDir: '.runtime/tmp'});
  const {operation: _operation, ...request} = operation;
  return (await collector).collectDocumentPublication({...request, signal: input.signal});
}

// Only the expensive worker is controlled. Calls enter through the real public toolchain API.
export function controlledToolchain(ResearchToolchain, modelsRoot, produce = compactReceipt) {
  const tools = new ResearchToolchain(null, modelsRoot);
  const calls = [];
  tools.identity = async () => hash('parser-v1');
  tools.models.tryRequireCompact = async () => null;
  tools.job = async (input, operation) => {
    if (operation.operation === 'collect_document_publication') return validateParse(input, operation);
    if (operation.operation !== 'parse_document') throw new Error('unexpected worker operation');
    calls.push(input);
    return produce(input, operation);
  };
  return {tools, calls};
}

export async function caller(root, name, changes = {}) {
  const projectRoot = join(root, name), jobDir = join(projectRoot, 'job');
  await mkdir(jobDir, {recursive: true});
  const bytes = changes.bytes ?? 'controlled PDF source';
  const sourcePath = join(projectRoot, 'paper.pdf');
  await writeFile(sourcePath, bytes);
  const controller = new AbortController();
  const {bytes: _bytes, ...options} = changes;
  return {controller, input: {projectRoot, jobDir, sourcePath, outputDir: join(jobDir, 'output'),
    expectedSourceHash: hash(bytes), signal: controller.signal,
    options: {tier: 'compact', device: 'cpu', pageRange: ''}, admission: {projectId: null, priority: 'user'}, ...options}};
}

export async function compactReceipt(input, operation = {}) {
  input.signal?.throwIfAborted();
  const sourceHash = hash(await readFile(input.sourcePath));
  const parsed = {contractVersion: 6, engine: 'paddleocr.js', engineVersion: 'controlled',
    parserVersion: 'controlled-parser/1', parserFingerprint: hash('controlled parser'),
    modelManifest: operation.modelManifest ?? '', runtime: {}, tier: 'compact', parseMode: 'native-text',
    device: input.options.device, sourceHash, pageCount: 1, content: 'Verified result.',
    blocks: [{id: 'block-1', kind: 'paragraph', label: '', text: 'Verified result.', locator: 'PDF page 1',
      imagePath: null, locations: [{page: 1, bbox: null, coordinateOrigin: null}]}],
    assets: [{path: 'pages/page-1.png', kind: 'page', page: 1}],
    artifacts: {middleJson: 'artifacts/middle.json', markdown: 'artifacts/document.md', structuredContent: 'artifacts/structured.json'},
    warnings: []};
  await mkdir(join(input.outputDir, 'artifacts'), {recursive: true});
  await mkdir(join(input.outputDir, 'pages'));
  const bytes = Buffer.from(JSON.stringify(parsed));
  await writeFile(join(input.outputDir, 'artifacts/structured.json'), bytes);
  await writeFile(join(input.outputDir, 'artifacts/middle.json'), bytes);
  await writeFile(join(input.outputDir, 'artifacts/document.md'), parsed.content);
  await writeFile(join(input.outputDir, 'pages/page-1.png'), pageAsset);
  const {dev, ino} = await lstat(input.outputDir);
  return {protocolVersion: 1, sourceHash, parserFingerprint: parsed.parserFingerprint, engine: parsed.engine,
    outputIdentity: {dev, ino}, artifact: {path: 'artifacts/structured.json', sha256: hash(bytes), bytes: bytes.length}};
}

export const ovisModel = {engine: 'ovisocr3-mlx', revision: '702a71f233a208be050b12779ee29fdd1eb2dab3', quantization: '8bit',
  groupSize: 64, visionPrecision: 'bfloat16', device: 'metal', installationReceiptSha256: 'a'.repeat(64),
  inferenceSha256: 'b'.repeat(64), promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
let ovisModules;
export function controlledOvisToolchain(ResearchToolchain, modelsRoot, model = ovisModel) {
  const result = controlledToolchain(ResearchToolchain, modelsRoot);
  result.tools.models.ovis = async () => ({status: async () => ({identity: model})});
  result.tools.parseCompleteDocument = async (input, signal, expectedModel = model) => {
    result.calls.push(input);
    return ovisReceipt(input, signal, expectedModel);
  };
  return result;
}

export async function pdfBytes() {
  const {PDFDocument} = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 300]);
  return pdf.save();
}

export async function ovisReceipt(input, signal, model) {
  ovisModules ??= Promise.all(['ovis-source-artifact', 'ovis-document-adapter', 'ovis-parsed-document', 'document-result-receipt']
    .map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node',
      external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs'], tempDir: '.runtime/tmp'})));
  const [capture, adapter, writer, receipts] = await ovisModules;
  const raw = JSON.stringify([{category: 'text', content: 'Measured Ovis content.', bbox: [50, 50, 900, 200]}]);
  // Real capture, evidence, derived files and publication validation; only model inference is controlled.
  await capture.createOvisSourceArtifact({...input, sourceKind: 'pdf', pages: null, signal, timeoutMs: 60_000,
    installation: {identity: model}, admission: {...input.admission, resourceClass: 'parse'}}, async request => ({
    process: {exitCode: 0, stdout: '', stderr: ''}, pages: request.pages.map(({binding}) =>
      adapter.adaptOvisPage(Buffer.from(raw), {protocolVersion: 1, sourceHash: binding.sourceHash,
        inputImageSha256: binding.inputImageSha256, page: binding.frame.page, width: binding.frame.width,
        height: binding.frame.height, model, rawSha256: hash(raw),
        generation: {finishReason: 'stop', generationTokens: 2, tokenIds: [17, 248046]}}, binding))}));
  const manifestSha256 = hash(await readFile(join(input.outputDir, 'manifest.json')));
  const parsed = await writer.writeOvisParsedDocument({directory: input.outputDir, sourceHash: hash(await readFile(input.sourcePath)),
    model, signal, manifestSha256});
  return receipts.createDocumentResultReceipt(input.outputDir, parsed, signal);
}
