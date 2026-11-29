import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {directory, EVAL_ROOT, fileInventory, hash, readJson, ROOT, sha256, writeJson} from '../lib/common.mjs';
import {defaultPublicScientificRoot, publicScientificSourceLock, verifyPublicScientificSources} from './scientific-public/sources.mjs';

const fail = code => {throw new Error(`scientific_public_pipeline_${code}`);};
const requireEvidence = (condition, code) => {if (!condition) fail(code);};
const scope = {
  kind: 'scientific-component-only', measurement: 'locked-original-pdf-service-pipeline-and-controlled-index-recovery',
  scientificBaselineReady: false, releaseEligible: false, scientificQualityMeasured: false,
  controlledProviders: {
    embedding: {configId: 'controlled-public-pipeline', revision: 1, model: 'sha256-vector4/1', dimensions: 4,
      transport: 'in-process-no-network'},
    paperCard: {extractorVersion: 'controlled-source-copy/1', promptVersion: 'source-copy-without-model/1',
      modelRevision: null, outputSchemaVersion: 1}
  },
  limitations: [
    'modelFiles:null retains native-text-only warnings and unsupported-page failures; OCR and visual understanding are unmeasured.',
    'The controlled local embedding and original source-copy card generator do not measure model or scientific quality.',
    'Template roles and source-copy fidelity do not establish factual correctness, complete evidence or cross-paper scientific support.',
    'One fresh Node service process restart is measured; Electron/Finder startup, process crashes and packaged historical startup are unmeasured.',
    'The original PDFs are byte locked; QASPER-to-PDF version alignment and independent human quality review remain unverified.'
  ]
};
const within = (root, target) => {
  const path = relative(root, target);
  return !path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
const digestJson = value => sha256(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
}
function checkedOptions(options, allowed) {
  requireEvidence(options && typeof options === 'object' && !Array.isArray(options)
    && Object.keys(options).every(key => allowed.includes(key)), 'options_invalid');
}
function checkedTimeout(value = 600000) {
  requireEvidence(Number.isSafeInteger(value) && value >= 1000 && value <= 3600000, 'timeout_invalid');
  return value;
}

/** Pure declaration: selection precedes source execution and cannot depend on
 * parser success, questions, expected answers or a previously successful run. */
export function selectPublicScientificPipeline(options = {}) {
  checkedOptions(options, ['limit', 'scenario']);
  const limit = options.limit ?? 1, scenario = options.scenario ?? 'both', lock = readJson(publicScientificSourceLock);
  requireEvidence(Number.isSafeInteger(limit) && limit >= 1 && limit <= 45, 'limit_invalid');
  requireEvidence(['success', 'embedding-failure-recovery', 'both'].includes(scenario), 'scenario_invalid');
  requireEvidence(lock.schemaVersion === 1 && lock.qasper?.pdfCohort?.length === 45
    && new Set(lock.qasper.pdfCohort).size === 45
    && lock.qasper.pdfSelection === 'supported-question-count-desc-paper-id-asc-top45-v1', 'lock_invalid');
  const selected = lock.qasper.pdfCohort.slice(0, limit).map(paperId => {
    const pins = lock.files.filter(pin => pin.path === `qasper/pdfs/${paperId}.pdf`);
    requireEvidence(pins.length === 1 && pins[0].role === 'original-pdf'
      && /^[a-f0-9]{64}$/u.test(pins[0].sha256) && Number.isSafeInteger(pins[0].bytes) && pins[0].bytes > 0, 'lock_invalid');
    const pin = pins[0];
    return {paperId, path: pin.path, bytes: pin.bytes, sha256: pin.sha256};
  });
  return freeze({schemaVersion: 1, kind: 'scientific-public-pipeline-plan', sourceLockHash: hash(lock),
    selectionPolicy: lock.qasper.pdfSelection, declaredCohortSize: 45, limit, partialCohort: limit < 45,
    selected, selectionHash: hash(selected), scenario,
    scenarios: scenario === 'both' ? ['success', 'embedding-failure-recovery'] : [scenario],
    componentScope: scope});
}

function safeDirectory(path) {
  requireEvidence(typeof path === 'string' && path.length > 0 && !/[\0\r\n]/u.test(path), 'directory_invalid');
  const target = resolve(path);
  for (let current = target;; current = dirname(current)) {
    const stat = lstatSync(current, {throwIfNoEntry: false});
    requireEvidence(!stat?.isSymbolicLink() && (!stat || stat.isDirectory()), 'directory_link_or_file');
    if (current === dirname(current)) break;
  }
  return existsSync(target) ? realpathSync(target) : target;
}
function bytesAt(root, name, maximum = 128 * 1024 * 1024) {
  requireEvidence(typeof name === 'string' && name.length > 0 && !isAbsolute(name)
    && !name.split(/[\\/]/u).some(part => !part || part === '.' || part === '..'), 'evidence_path_invalid');
  const target = resolve(root, name);
  requireEvidence(within(root, target), 'evidence_path_escape');
  for (let current = target; current !== root; current = dirname(current)) {
    requireEvidence(!lstatSync(current).isSymbolicLink(), 'evidence_link');
  }
  const stat = lstatSync(target);
  requireEvidence(stat.isFile() && stat.nlink === 1 && stat.size <= maximum, 'evidence_file_invalid');
  const bytes = readFileSync(target);
  requireEvidence(bytes.length === stat.size, 'evidence_size_changed');
  return bytes;
}
const jsonAt = (root, name) => JSON.parse(bytesAt(root, name).toString('utf8'));
const finiteTime = value => Number.isFinite(value) && value >= 0;
function currentCode(identity, root) {
  for (const [path, expected] of Object.entries(identity.sourceHashes)) {
    requireEvidence(sha256(bytesAt(join(root, 'code'), path)) === expected, 'saved_code_changed');
    requireEvidence(sha256(readFileSync(join(ROOT, path))) === expected, 'live_code_changed');
  }
  requireEvidence(sha256(bytesAt(root, 'runtime/pipeline.mjs')) === identity.bundleSha256, 'bundle_changed');
}
async function compile(root) {
  mkdirSync(join(root, 'runtime'), {mode: 0o700});
  const require = createRequire(import.meta.url);
  const result = await build({
    absWorkingDir: ROOT, entryPoints: ['evaluation/runtime/scientific-public-pipeline.ts'],
    outfile: join(root, 'runtime/pipeline.mjs'), bundle: true, platform: 'node', format: 'esm',
    target: 'node22', metafile: true, logLevel: 'silent',
    banner: {js: "import {createRequire as pipelineCreateRequire} from 'node:module'; const require = pipelineCreateRequire(import.meta.url);"},
    plugins: [{name: 'installed-external-dependencies', setup(builder) {
      builder.onResolve({filter: /^[^./]/}, args => {
        if (args.path.startsWith('node:')) return {path: args.path, external: true};
        // Absolute installed module paths let a disposable output outside the
        // repository use the existing dependencies without creating live links.
        const url = args.kind === 'require-call' ? require.resolve(args.path) : fileURLToPath(import.meta.resolve(args.path));
        return {path: url, external: true};
      });
    }}]
  });
  const paths = [...new Set([...Object.keys(result.metafile.inputs), 'evaluation/adapters/scientific-public-pipeline.mjs',
    'evaluation/adapters/scientific-public/sources.mjs', 'evaluation/lib/common.mjs',
    'evaluation/tasks/scientific-public-pipeline/Task.md', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json'])].sort();
  const sourceHashes = {};
  for (const name of paths) {
    requireEvidence(!isAbsolute(name) && within(ROOT, resolve(ROOT, name)), 'build_input_escape');
    const bytes = readFileSync(join(ROOT, name)), target = join(root, 'code', name);
    mkdirSync(dirname(target), {recursive: true, mode: 0o700});
    writeFileSync(target, bytes, {flag: 'wx', mode: 0o600});
    sourceHashes[name] = sha256(bytes);
  }
  writeJson(join(root, 'runtime/metafile.json'), result.metafile);
  return {sourceHashes, sourceHash: hash(sourceHashes), bundleSha256: sha256(readFileSync(join(root, 'runtime/pipeline.mjs'))),
    packageLockHash: sourceHashes['pnpm-lock.yaml'], metafileHash: hash(result.metafile)};
}
async function execute(root, scenarioRoot, request, timeoutMs) {
  const inputPath = join(scenarioRoot, `${request.phase}-request.json`), phaseRoot = join(scenarioRoot, request.phase);
  writeJson(inputPath, request);
  const clock = performance.now(), argv = [join(root, 'runtime/pipeline.mjs'), '--request', inputPath];
  const execution = await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, argv, {cwd: ROOT, env: {...process.env, ROC_DATA_ROOT: join(scenarioRoot, 'state')},
      stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs});
    const stdout = [], stderr = [];
    let outputBytes = 0;
    const collect = target => bytes => {
      outputBytes += bytes.length;
      if (outputBytes > 8 * 1024 * 1024) {child.kill(); return;}
      target.push(bytes);
    };
    child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr));
    child.once('error', reject);
    child.once('close', (exitCode, signal) => resolvePromise({pid: child.pid, exitCode, signal,
      stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), outputOverflow: outputBytes > 8 * 1024 * 1024}));
  });
  writeFileSync(join(phaseRoot, 'stdout.txt'), execution.stdout, {flag: 'wx', mode: 0o600});
  writeFileSync(join(phaseRoot, 'stderr.txt'), execution.stderr, {flag: 'wx', mode: 0o600});
  writeJson(join(phaseRoot, 'execution.json'), {pid: execution.pid, exitCode: execution.exitCode, signal: execution.signal,
    argv, inputHash: hash(request), elapsedMs: performance.now() - clock,
    stdoutHash: sha256(execution.stdout), stderrHash: sha256(execution.stderr), outputOverflow: execution.outputOverflow});
  requireEvidence(execution.exitCode === 0 && !execution.signal && !execution.outputOverflow,
    `phase_failed:${request.scenario}:${request.phase}`);
}

/** Invoked only by an explicit component run, never by plan/check or import. */
export async function runPublicScientificPipeline(options = {}) {
  checkedOptions(options, ['sourceRoot', 'outputRoot', 'limit', 'scenario', 'timeoutMs']);
  const plan = selectPublicScientificPipeline({limit: options.limit ?? 1, scenario: options.scenario ?? 'both'});
  const timeoutMs = checkedTimeout(options.timeoutMs);
  const sourceRoot = safeDirectory(options.sourceRoot ?? defaultPublicScientificRoot);
  const sourcesBefore = verifyPublicScientificSources(sourceRoot);
  requireEvidence(sourcesBefore.sourceLockHash === plan.sourceLockHash, 'source_lock_changed');
  const outputRoot = safeDirectory(options.outputRoot ?? join(EVAL_ROOT, 'local/scientific-public-pipeline-runs'));
  requireEvidence(!within(sourceRoot, outputRoot) && !within(outputRoot, sourceRoot), 'output_overlaps_source');
  for (const protectedPath of ['src', 'scripts', 'resources', '.git', 'release', '.runtime', 'evaluation/corpora', 'evaluation/datasets']) {
    requireEvidence(!within(realpathSync(ROOT), outputRoot) || !within(join(realpathSync(ROOT), protectedPath), outputRoot), 'output_protected');
  }
  const root = directory(outputRoot, 'public-pdf-pipeline'), runId = `public-pdf-pipeline:${hash({plan, root}).slice(0, 40)}`;
  try {
    const codeIdentity = await compile(root);
    const invocation = {schemaVersion: 1, kind: 'scientific-public-pipeline-invocation', runId, plan, sourceRoot,
      sourcesBefore, codeIdentity, timeoutMs, startedAt: new Date().toISOString()};
    writeJson(join(root, 'invocation.json'), invocation);
    for (const scenario of plan.scenarios) {
      const scenarioRoot = join(root, 'scenarios', scenario);
      for (const phase of ['initial', 'restart']) mkdirSync(join(scenarioRoot, phase), {recursive: true, mode: 0o700});
      for (const phase of ['initial', 'restart']) {
        currentCode(codeIdentity, root);
        await execute(root, scenarioRoot, {schemaVersion: 1, kind: 'scientific-public-pipeline-phase-request', runId,
          scenario, phase, sourceRoot, scenarioRoot: realpathSync(scenarioRoot), sourceLockHash: plan.sourceLockHash,
          selectionHash: plan.selectionHash, limit: plan.limit, selected: plan.selected,
          failureTargetPaperId: scenario === 'embedding-failure-recovery' ? plan.selected[0].paperId : null}, timeoutMs);
      }
    }
    currentCode(codeIdentity, root);
    const sourcesAfter = verifyPublicScientificSources(sourceRoot);
    requireEvidence(hash(sourcesAfter) === hash(sourcesBefore), 'source_inventory_changed');
    writeJson(join(root, 'sources-after.json'), sourcesAfter);
    const report = await verifyPublicScientificPipelineRun(root, {checkReport: false});
    writeJson(join(root, 'report.json'), report);
    writeJson(join(root, 'seal.json'), {schemaVersion: 1, files: fileInventory(root)});
    return {root, report};
  } catch (error) {
    if (!existsSync(join(root, 'failure.json'))) writeJson(join(root, 'failure.json'), {schemaVersion: 1, runId, plan,
      failureCode: String(error?.message ?? error), scientificBaselineReady: false, releaseEligible: false});
    error.artifactRoot = root;
    throw error;
  }
}

function rawVector(text) {
  const bytes = Buffer.from(sha256(text), 'hex');
  return [1, 1 + bytes[0] / 255, 1 + bytes[1] / 255, 1 + bytes[2] / 255];
}
function expectedVector(text) {
  const raw = rawVector(text);
  const norm = Math.hypot(...raw);
  return raw.map(value => value / norm);
}
function verifyVector(blob, text) {
  requireEvidence(Buffer.isBuffer(blob) && blob.length === 16, 'vector_dimensions_invalid');
  const expected = expectedVector(text);
  requireEvidence(expected.every((value, index) => Number.isFinite(blob.readFloatLE(index * 4))
    && Math.abs(value - blob.readFloatLE(index * 4)) < 1e-6), 'controlled_vector_changed');
}
function sameRowsBefore(before, after, key, code) {
  const observed = new Map(after.map(row => [key(row), row]));
  requireEvidence(before.every(row => hash(row) === hash(observed.get(key(row)))), code);
}
function versionFor(chunk, document, semantic) {
  // The persisted indexedVersion format uses this field order.
  const fields = {document_id: chunk.document_id, content_hash: chunk.content_hash, locator: chunk.locator, project_id: chunk.project_id};
  const source = {document_hash: document.content_hash, document_project: document.project_id, title: document.title,
    source_type: document.source_type, source_id: document.source_id, metadata_json: document.metadata_json};
  return digestJson({...fields, ...source, semantic});
}
function originalBlockView(block) {
  return {id: block.id, kind: block.kind, text: block.text, label: block.label, locator: block.locator, locations: block.locations};
}
async function readPhase(root, invocation, scenario, phase, pageCounts, tokenizer, previous = null) {
  const scenarioRoot = join(root, 'scenarios', scenario), phaseRoot = join(scenarioRoot, phase);
  const observation = jsonAt(phaseRoot, 'observation.json'), request = jsonAt(scenarioRoot, `${phase}-request.json`);
  const execution = jsonAt(phaseRoot, 'execution.json'), plan = invocation.plan;
  requireEvidence(observation.schemaVersion === 1 && observation.kind === 'scientific-public-pipeline-phase'
    && observation.scientificBaselineReady === false && observation.releaseEligible === false
    && observation.scientificQualityMeasured === false && finiteTime(observation.elapsedMs), 'phase_observation_invalid');
  const expected = {schemaVersion: 1, kind: 'scientific-public-pipeline-phase-request', runId: invocation.runId, scenario, phase,
    sourceRoot: invocation.sourceRoot, scenarioRoot: realpathSync(scenarioRoot), sourceLockHash: plan.sourceLockHash,
    selectionHash: plan.selectionHash, limit: plan.limit, selected: plan.selected,
    failureTargetPaperId: scenario === 'embedding-failure-recovery' ? plan.selected[0].paperId : null};
  requireEvidence(hash(request) === hash(expected) && hash(observation.request) === hash(expected), 'phase_input_changed');
  requireEvidence(execution.exitCode === 0 && execution.signal === null && !execution.outputOverflow
    && execution.pid === observation.process?.pid && execution.inputHash === hash(expected)
    && finiteTime(execution.elapsedMs) && /^[0-9a-f-]{36}$/u.test(observation.process?.instanceId ?? ''), 'process_execution_invalid');
  requireEvidence(sha256(bytesAt(phaseRoot, 'stdout.txt')) === execution.stdoutHash
    && sha256(bytesAt(phaseRoot, 'stderr.txt')) === execution.stderrHash, 'process_output_changed');
  requireEvidence(Array.isArray(observation.networkAttempts) && observation.networkAttempts.length === 0, 'unexpected_network');
  requireEvidence(observation.rows.length === plan.limit
    && observation.rows.every((row, index) => row.paperId === plan.selected[index].paperId
      && row.sourceHash === plan.selected[index].sha256), 'paper_denominator_changed');
  requireEvidence(observation.actions.every((action, index) => action.sequence === index + 1
    && finiteTime(action.elapsedMs) && ['ready', 'failed'].includes(action.status)
    && (action.status === 'ready') === (action.failureCode === null)), 'action_record_invalid');
  requireEvidence(Array.isArray(observation.parserCalls) && observation.parserCalls.every(call =>
    plan.selected.some(pin => pin.paperId === call.paperId && pin.sha256 === call.sourceHash)
    && finiteTime(call.elapsedMs) && call.options?.tier === 'compact' && call.options.device === 'cpu'
    && call.options.pageRange === '' && ['ready', 'failed'].includes(call.status)
    && (call.status === 'ready' ? typeof call.resultPath === 'string' && /^[a-f0-9]{64}$/u.test(call.resultHash)
      && call.failureCode === null : call.resultPath === null && call.resultHash === null && typeof call.failureCode === 'string')),
  'parser_call_invalid');
  for (const [index, call] of observation.embeddingCalls.entries()) {
    requireEvidence(sha256(call.requestJson) === call.requestHash && sha256(call.responseJson) === call.responseHash
      && call.sequence === index + 1 && plan.selected.some(pin => pin.paperId === call.paperId)
      && finiteTime(call.elapsedMs) && [200, 422].includes(call.status), 'embedding_call_changed');
    const request = JSON.parse(call.requestJson), response = JSON.parse(call.responseJson);
    requireEvidence(request.model === 'sha256-vector4/1' && request.encoding_format === 'float'
      && Array.isArray(request.input) && request.input.every(text => typeof text === 'string'), 'embedding_request_invalid');
    if (call.status === 200) requireEvidence(response.data?.length === request.input.length
      && response.data.every((row, index) => row.index === index && Array.isArray(row.embedding)
        && hash(row.embedding) === hash(rawVector(request.input[index]))), 'embedding_response_invalid');
    else requireEvidence(scenario === 'embedding-failure-recovery' && phase === 'initial'
      && call.paperId === expected.failureTargetPaperId && response.error?.code === 'controlled_public_pipeline_embedding_failure', 'failure_injection_invalid');
  }
  for (const call of observation.cardCalls) requireEvidence(plan.selected.some(pin => pin.paperId === call.paperId)
    && sha256(call.requestJson) === call.requestHash && sha256(call.responseJson) === call.responseHash
    && finiteTime(call.elapsedMs), 'card_call_changed');
  const successfulInputs = new Map(plan.selected.map(pin => [pin.paperId, new Set()]));
  for (const call of [...(previous?.embeddingCalls ?? []), ...observation.embeddingCalls]) {
    if (call.status === 200) JSON.parse(call.requestJson).input.forEach(text => successfulInputs.get(call.paperId).add(text));
  }
  const cardCalls = [...(previous?.cardCalls ?? []), ...observation.cardCalls];
  requireEvidence(observation.database.path === `${phase}/research.sqlite`, 'database_path_invalid');
  const databaseBytes = bytesAt(scenarioRoot, observation.database.path);
  requireEvidence(databaseBytes.length === observation.database.bytes
    && sha256(databaseBytes) === observation.database.sha256, 'database_bytes_changed');
  const libraryRoot = realpathSync(join(scenarioRoot, 'state/library')), actualFiles = fileInventory(libraryRoot);
  // New restart artifacts may extend the file set; every initial immutable file must survive.
  sameRowsBefore(observation.libraryFiles, actualFiles, row => row.path, 'library_artifact_changed');
  const {default: Database} = await import('better-sqlite3');
  const sqliteVec = await import('sqlite-vec');
  const db = new Database(join(scenarioRoot, observation.database.path), {readonly: true, fileMustExist: true});
  try {
    sqliteVec.load(db); db.pragma('query_only=ON');
    requireEvidence(db.pragma('foreign_key_check').length === 0
      && db.pragma('integrity_check').every(row => Object.values(row)[0] === 'ok'), 'database_integrity_failed');
    return db.transaction(() => inspectDatabase(db, libraryRoot, phaseRoot, observation, invocation,
      pageCounts, tokenizer, successfulInputs, cardCalls))();
  } finally {db.close();}
}

function inspectDatabase(db, libraryRoot, phaseRoot, observation, invocation, pageCounts, tokenizer, successfulInputs, cardCalls) {
  const rows = table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const raw = Object.fromEntries(['research_documents', 'research_document_parses', 'research_document_parse_coordinates',
    'research_scientific_index_generations', 'research_scientific_chunks', 'research_scientific_chunk_relations',
    'research_scientific_embeddings', 'research_scientific_fts', 'research_embedding_cache',
    'research_knowledge_documents', 'research_knowledge_chunks',
    'research_knowledge_chunk_structure', 'research_knowledge_chunk_semantics', 'research_knowledge_embeddings',
    'research_knowledge_jobs', 'research_paper_cards', 'research_evidence',
    'research_evidence_source_metadata', 'research_evidence_source_locators', 'research_wiki_pages',
    'research_wiki_revisions', 'research_wiki_jobs'].map(table => [table, rows(table)]));
  const by = (table, field) => new Map(raw[table].map(row => [row[field], row]));
  const documents = by('research_documents', 'id'), knowledge = by('research_knowledge_documents', 'id');
  const chunks = by('research_knowledge_chunks', 'id'), structure = by('research_knowledge_chunk_structure', 'chunk_id');
  const semantics = by('research_knowledge_chunk_semantics', 'chunk_id'), jobs = by('research_knowledge_jobs', 'document_id');
  const cards = by('research_paper_cards', 'document_id'), pages = by('research_wiki_pages', 'id');
  const wikiJobs = by('research_wiki_jobs', 'page_id'), references = new Map();
  const config = db.prepare('SELECT * FROM research_embedding_configs ORDER BY id').all();
  requireEvidence(config.length === 1 && config[0].id === 'controlled-public-pipeline' && config[0].revision === 1
    && config[0].model === 'sha256-vector4/1' && config[0].dimensions === 4 && config[0].enabled === 1, 'embedding_config_changed');
  const project = db.prepare('SELECT id FROM research_projects ORDER BY id').all();
  requireEvidence(project.length === 1 && project[0].id === observation.projectId, 'project_identity_changed');
  const pinByHash = new Map(invocation.plan.selected.map(pin => [pin.sha256, pin]));
  requireEvidence(raw.research_documents.every(row => pinByHash.has(row.source_hash)), 'unselected_document');
  if (observation.request.phase === 'initial') {
    requireEvidence(observation.actions.filter(action => action.method === 'documents.import').length === invocation.plan.limit
      && invocation.plan.selected.every(pin =>
        observation.actions.filter(action => action.method === 'documents.import' && action.paperId === pin.paperId).length === 1),
    'initial_import_attempts_changed');
    requireEvidence(observation.parserCalls.length === raw.research_documents.length
      && raw.research_documents.every(document =>
        observation.parserCalls.filter(call => call.sourceHash === document.source_hash).length === 1
        && observation.actions.filter(action => action.method === 'documents.parseForBatch'
          && action.details?.documentId === document.id).length === 1), 'initial_parser_attempts_changed');
  }
  for (const chunk of chunks.values()) {
    const doc = knowledge.get(chunk.document_id), semantic = JSON.parse(semantics.get(chunk.id)?.metadata_json ?? 'null');
    requireEvidence(doc && sha256(doc.content) === doc.content_hash && sha256(chunk.content) === chunk.content_hash && semantic, 'generic_chunk_corrupt');
    const locator = structure.get(chunk.id);
    if (locator?.parent_chunk_id) {
      const parent = chunks.get(locator.parent_chunk_id);
      requireEvidence(parent && chunk.content === parent.content.slice(locator.start_utf16, locator.end_utf16)
        && chunk.locator === `${parent.locator ?? 'text'}; UTF-16 ${locator.start_utf16 + 1}-${locator.end_utf16}`, 'chunk_original_interval_changed');
    }
    references.set(chunk.id, {chunk, doc, semantic, indexedVersion: versionFor(chunk, doc, semantic)});
  }
  const verifyReference = (ref, documentId) => {
    const found = references.get(ref?.chunkId), document = documents.get(documentId);
    requireEvidence(found && document && ref.documentId === documentId && ref.paperId === document.library_item_id
      && ref.knowledgeDocumentId === `document:${document.current_parse_id}` && found.doc.id === ref.knowledgeDocumentId
      && ref.parseId === document.current_parse_id && ref.sourceHash === document.source_hash
      && ref.locator === found.chunk.locator && ref.indexedVersion === found.indexedVersion
      && hash(Object.fromEntries(Object.entries(ref).filter(([key]) =>
        !['documentId', 'knowledgeDocumentId', 'chunkId', 'indexedVersion', 'locator'].includes(key)))) === hash(found.semantic), 'wiki_source_reference_changed');
    return found;
  };
  const papers = invocation.plan.selected.map((pin, index) => {
    const declared = observation.rows[index], matches = raw.research_documents.filter(row => row.source_hash === pin.sha256);
    requireEvidence(matches.length <= 1, 'document_identity_ambiguous');
    const document = matches[0];
    if (!document) {
      requireEvidence(declared.documentId === null && declared.parseId === null && declared.indexGeneration === null, 'missing_document_receipt_invalid');
      return {paperId: pin.paperId, sourceHash: pin.sha256, documentId: null, libraryItemId: null,
        parseId: null, parseHash: null, parserFingerprint: null, irHash: null,
        indexGeneration: null, complete: false, parseReady: false, indexReady: false, wikiReady: false, failureCode: declared.error};
    }
    const original = bytesAt(libraryRoot, document.source_path);
    requireEvidence(original.length === pin.bytes && document.size === pin.bytes && sha256(original) === pin.sha256
      && document.media_type === 'application/pdf' && declared.documentId === document.id
      && declared.status === document.status && declared.parseId === document.current_parse_id, 'original_document_changed');
    requireEvidence(db.prepare('SELECT 1 FROM research_library_projects WHERE item_id=? AND project_id=?')
      .get(document.library_item_id, observation.projectId), 'library_project_membership_missing');
    const parses = raw.research_document_parses.filter(row => row.document_id === document.id);
    requireEvidence(parses.length === 1 && parses[0].id === (document.current_parse_id ?? parses[0].id)
      && document.active_parse_id === null, 'parse_attempt_identity_changed');
    const parse = parses[0], data = parse.data_json ? JSON.parse(parse.data_json) : null;
    const current = document.status === 'ready' && parse.status === 'ready' && !!data;
    if (!current) {
      requireEvidence(!document.current_parse_id && !data && ['failed', 'cancelled'].includes(parse.status)
        && declared.irHash === null && declared.indexGeneration === null, 'failed_parse_receipt_invalid');
      return {paperId: pin.paperId, sourceHash: pin.sha256, documentId: document.id, libraryItemId: document.library_item_id,
        parseId: null, parseHash: null, parserFingerprint: null, irHash: null,
        indexGeneration: null, complete: false, parseReady: false, indexReady: false, wikiReady: false, failureCode: parse.error};
    }
    const content = data.content, receipt = data.paperIR;
    requireEvidence(content.sourceHash === pin.sha256 && content.tier === 'compact' && content.device === 'cpu'
      && content.parseMode === 'native-text' && content.modelManifest === ''
      && content.warnings.includes('research_models_missing_native_text_only') && receipt
      && receipt.version === 'roc-paper-ir/2.2' && receipt.identity.documentId === document.id
      && receipt.identity.paperId === document.library_item_id && receipt.identity.parseId === parse.id
      && receipt.identity.sourceHash === pin.sha256 && receipt.identity.parseHash === digestJson(content)
      && receipt.identity.parserFingerprint === content.parserFingerprint
      && receipt.identity.knowledgeDocumentId === `document:${parse.id}`, 'actual_ir_identity_invalid');
    const irBytes = bytesAt(libraryRoot, receipt.path), ir = JSON.parse(irBytes.toString('utf8'));
    requireEvidence(irBytes.length === receipt.size && sha256(irBytes) === receipt.sha256
      && hash(ir.identity) === hash(receipt.identity) && hash(ir.metadata) === hash(receipt.metadata)
      && ir.version === receipt.version && ir.blocks.length === content.blocks.length
      && ir.blocks.every((block, ordinal) => block.originalId === content.blocks[ordinal].id
        && block.text === content.blocks[ordinal].text && block.kind === content.blocks[ordinal].kind
        && block.sourceLocator.rawLocator === content.blocks[ordinal].locator), 'actual_ir_bytes_changed');
    const coordinates = raw.research_document_parse_coordinates.filter(row => row.parse_id === parse.id);
    requireEvidence(coordinates.length === 1 && sha256(coordinates[0].snapshot_json) === coordinates[0].snapshot_hash
      && coordinates[0].snapshot_hash === parse.coordinate_snapshot_hash, 'coordinate_snapshot_changed');
    const coordinate = JSON.parse(coordinates[0].snapshot_json), structuredBytes = bytesAt(libraryRoot, `${data.outputPath}/${content.artifacts.structuredContent}`);
    const structured = JSON.parse(structuredBytes.toString('utf8'));
    requireEvidence(coordinate.sourceHash === pin.sha256 && coordinate.parseHash === receipt.identity.parseHash
      && coordinate.artifact.sha256 === sha256(structuredBytes) && coordinate.artifact.size === structuredBytes.length
      && content.pageCount === pageCounts.get(pin.paperId) && structured.pages.length === content.pageCount
      && structured.pages.every((page, ordinal) => page.page === ordinal + 1)
      && hash(structured.blocks.map(originalBlockView)) === hash(content.blocks.map(originalBlockView)), 'full_pdf_artifact_changed');
    const parserCall = observation.request.phase === 'initial' ? observation.parserCalls.find(call => call.paperId === pin.paperId) : null;
    if (observation.request.phase === 'initial') {
      requireEvidence(parserCall, 'initial_parser_attempts_changed');
      const resultBytes = bytesAt(phaseRoot, parserCall.resultPath), result = JSON.parse(resultBytes.toString('utf8'));
      requireEvidence(parserCall.status === 'ready' && sha256(resultBytes) === parserCall.resultHash
        && parserCall.sourceHash === pin.sha256 && parserCall.options.tier === 'compact' && parserCall.options.device === 'cpu'
        && parserCall.options.pageRange === '' && result.pageCount === content.pageCount
        && result.parserFingerprint === content.parserFingerprint
        && hash(result.blocks.map(originalBlockView)) === hash(content.blocks.map(originalBlockView)), 'parser_original_output_changed');
    }
    const generic = knowledge.get(`document:${parse.id}`);
    requireEvidence(generic && generic.project_id === null && generic.source_id === document.library_item_id
      && generic.content === content.content && JSON.parse(generic.metadata_json).documentId === document.id, 'generic_document_identity_changed');
    for (const found of references.values()) if (found.doc.id === generic.id) {
      const source = content.blocks.find(block => block.id === found.semantic.blockId), child = structure.get(found.chunk.id)?.parent_chunk_id;
      requireEvidence(source && found.semantic.parseId === parse.id && found.semantic.sourceHash === pin.sha256
        && found.semantic.paperId === document.library_item_id
        && (child || found.chunk.content === source.text), 'generic_chunk_not_original_block');
    }
    const generations = raw.research_scientific_index_generations.filter(row => row.document_id === document.id);
    const active = generations.filter(row => row.status === 'active');
    requireEvidence(active.length <= 1, 'active_index_ambiguous');
    for (const generation of generations) verifyIndex(raw, generation, receipt, document, ir, successfulInputs.get(pin.paperId), tokenizer);
    const job = jobs.get(generic.id), indexReady = !!active[0] && job?.status === 'ready';
    if (indexReady) {
      const leaves = [...chunks.values()].filter(chunk => chunk.document_id === generic.id && chunk.content.trim()
        && ![...structure.values()].some(child => child.parent_chunk_id === chunk.id));
      const embeddings = raw.research_knowledge_embeddings.filter(row => chunks.get(row.chunk_id)?.document_id === generic.id);
      requireEvidence(embeddings.length === leaves.length && leaves.every(chunk =>
        embeddings.some(row => row.chunk_id === chunk.id && row.space_key === 'embedding:controlled-public-pipeline:1' && row.dimensions === 4)),
      'generic_vectors_incomplete');
      for (const row of embeddings) {
        const chunk = chunks.get(row.chunk_id), section = structure.get(chunk.id)?.section ?? null;
        const budget = text => {
          let value = [...text].slice(0, 400).join('');
          while (tokenizer.encode(value, [], []).length > 128) value = [...value].slice(0, Math.floor([...value].length * .75)).join('');
          return value;
        };
        const input = `Document: ${budget(generic.title)}\nRole: ${references.get(chunk.id).semantic.semanticRole}\n`
          + (section ? `Section: ${budget(section)}\n` : '') + `Text:\n${chunk.content}`;
        requireEvidence(successfulInputs.get(pin.paperId).has(input), 'generic_embedding_transport_missing');
        verifyVector(row.vector_blob, input);
      }
    }
    const sourcePages = raw.research_wiki_pages.filter(page => page.source_document_id === document.id);
    requireEvidence(sourcePages.length <= 1, 'source_page_ambiguous');
    const page = sourcePages[0], card = cards.get(document.id);
    let wikiReady = false;
    if (page && card?.status === 'ready') {
      const sections = JSON.parse(card.snapshot_json), revision = raw.research_wiki_revisions.find(row => row.page_id === page.id && row.revision === page.revision);
      const fingerprint = {...scope.controlledProviders.paperCard, sourceHash: pin.sha256, parseId: parse.id,
        paperIrHash: active[0] ? receipt.sha256 : null, chunkVersion: 'roc-paper-cl100k-2'};
      requireEvidence(card.knowledge_id === generic.id && revision && sections.length === 6
        && card.version === digestJson([generic.title, generic.content_hash, JSON.parse(generic.metadata_json), fingerprint]),
      'source_card_identity_changed');
      const currentPage = JSON.parse(revision.snapshot_json);
      const calls = cardCalls.filter(call => call.documentId === document.id);
      requireEvidence(calls.length > 0, 'card_transport_missing');
      for (const call of calls) {
        const offered = JSON.parse(call.requestJson), response = JSON.parse(call.responseJson);
        requireEvidence(Array.isArray(offered) && offered.length > 0 && offered.every(block => {
          const found = verifyReference(block.source, document.id);
          return block.text === found.chunk.content;
        }), 'card_input_not_original');
        const roles = ['problem', 'contribution', 'method', 'experimental_setup', 'results', 'limitations'];
        requireEvidence(response.sections?.length === roles.length && roles.every(role =>
          response.sections.filter(section => section.role === role).length === 1)
          && response.sections.every(section => {
            const selected = offered.find(block => block.source.semanticRole === section.role) ?? offered[0];
            return section.chunkIds?.length === 1 && section.chunkIds[0] === selected.source.chunkId
              && section.body === selected.text.slice(0, 900);
          }), 'card_output_not_source_copy');
      }
      const lastResponse = JSON.parse(calls.at(-1).responseJson);
      requireEvidence(sections.every(section => lastResponse.sections.some(item =>
        section.id === `paper:${item.role}` && section.body === item.body.trim()
        && hash(section.paperSources.map(source => source.chunkId)) === hash(item.chunkIds))), 'card_publication_changed');
      for (const section of sections) {
        requireEvidence(section.id.startsWith('paper:') && section.paperSources?.length === 1 && section.owner === 'system', 'source_card_section_invalid');
        const original = verifyReference(section.paperSources[0], document.id);
        requireEvidence(section.body === original.chunk.content.slice(0, 900).trim()
          && currentPage.sections.some(item => hash(item) === hash(section)), 'source_card_copy_changed');
      }
      wikiReady = indexReady && wikiJobs.get(page.id)?.status === 'ready' && sections.every(section => section.status === 'current');
      const probe = currentPage.sections.find(section => section.id === 'pipeline:source-copy');
      if (wikiReady) requireEvidence(probe && probe.evidenceIds?.length === 0
        && probe.paperSources?.length === 1, 'immutable_source_copy_missing');
    }
    requireEvidence(declared.irHash === receipt.sha256 && declared.indexGeneration === (active[0]?.id ?? null)
      && declared.indexStatus === (job?.status ?? null) && declared.wiki?.ready === wikiReady, 'stage_observation_changed');
    return {paperId: pin.paperId, sourceHash: pin.sha256, documentId: document.id, libraryItemId: document.library_item_id,
      parseId: parse.id, parseHash: receipt.identity.parseHash, parserFingerprint: content.parserFingerprint, irHash: receipt.sha256,
      parseMode: content.parseMode, parserWarnings: content.warnings,
      indexGeneration: active[0]?.id ?? null, indexSnapshotHash: active[0]?.snapshot_hash ?? null,
      indexChunksHash: active[0]?.chunks_hash ?? null, indexVectorsHash: hash(raw.research_scientific_embeddings.filter(row => row.generation_id === active[0]?.id)),
      sourceWikiPageId: page?.id ?? null, sourceWikiRevision: page?.revision ?? 0,
      sourceWikiHash: page ? sha256(raw.research_wiki_revisions.find(row => row.page_id === page.id && row.revision === page.revision)?.snapshot_json ?? '') : null,
      complete: current && indexReady && wikiReady, parseReady: current, indexReady, wikiReady,
      failureCode: !indexReady ? job?.error ?? 'scientific_public_pipeline_index_missing' : !wikiReady ? declared.wiki?.error?.code ?? null : null};
  });
  for (const row of raw.research_embedding_cache) {
    const input = [...successfulInputs.values()].flatMap(values => [...values]).find(text => sha256(text) === row.input_hash);
    requireEvidence(row.config_id === 'controlled-public-pipeline' && row.revision === 1 && input,
      'embedding_cache_transport_missing');
    verifyVector(row.vector_blob, input);
  }
  for (const evidence of raw.research_evidence) {
    const original = references.get(evidence.chunk_id);
    requireEvidence(original && evidence.project_id === observation.projectId && evidence.document_id === original.doc.id
      && evidence.excerpt === original.chunk.content && sha256(evidence.excerpt) === evidence.content_hash
      && evidence.locator === original.chunk.locator && !evidence.invalidated_at, 'immutable_evidence_changed');
    const metadata = JSON.parse(original.doc.metadata_json), sourceIdentity = [
      original.doc.content_hash, original.doc.source_type, original.doc.source_id, original.doc.title];
    if (Object.keys(metadata).length) sourceIdentity.push(metadata);
    requireEvidence(evidence.source_version === digestJson(sourceIdentity) && evidence.source_type === original.doc.source_type
      && evidence.source_id === original.doc.source_id && evidence.title === original.doc.title
      && hash(JSON.parse(raw.research_evidence_source_metadata.find(row => row.evidence_id === evidence.id)?.metadata_json ?? 'null'))
        === hash(metadata), 'evidence_source_version_changed');
    const physical = documents.get(metadata.documentId);
    const content = JSON.parse(raw.research_document_parses.find(row => row.id === physical?.current_parse_id)?.data_json ?? 'null')?.content;
    const block = content?.blocks.find(block => block.id === original.semantic.blockId), interval = structure.get(original.chunk.id);
    const locator = raw.research_evidence_source_locators.find(row => row.evidence_id === evidence.id);
    requireEvidence(block && locator && hash(JSON.parse(locator.locator_json)) === hash({
      documentId: physical.id, parseId: physical.current_parse_id, knowledgeDocumentId: original.doc.id,
      blockId: block.id, sourceHash: physical.source_hash, parseHash: digestJson(content),
      parserFingerprint: content.parserFingerprint, rawLocator: evidence.locator, locations: block.locations ?? [],
      ...(interval?.parent_chunk_id ? {textSpan: {start: interval.start_utf16, end: interval.end_utf16}} : {})
    }), 'evidence_actual_parse_locator_changed');
  }
  for (const revision of raw.research_wiki_revisions) {
    requireEvidence(pages.has(revision.page_id), 'wiki_history_orphan');
    const snapshot = JSON.parse(revision.snapshot_json);
    for (const section of snapshot.sections) {
      if (section.id === 'pipeline:source-copy') {
        const page = pages.get(revision.page_id);
        requireEvidence(page.kind === 'source' && section.owner === 'assistant'
          && section.evidenceIds.length === 0 && section.paperSources?.length === 1, 'wiki_evidence_copy_changed');
        const original = verifyReference(section.paperSources[0], page.source_document_id);
        const captured = raw.research_evidence.filter(row => row.chunk_id === original.chunk.id
          && row.project_id === observation.projectId && row.document_id === original.doc.id);
        requireEvidence(captured.length === 1 && section.body === captured[0].excerpt.slice(0, 900).trim()
          && snapshot.sections.some(item => item.id.startsWith('paper:')
            && item.paperSources?.some(ref => hash(ref) === hash(section.paperSources[0]))), 'wiki_evidence_copy_changed');
      }
      if (section.id.startsWith('paper:')) {
        const page = pages.get(revision.page_id);
        requireEvidence(page.kind === 'source' && section.paperSources?.length === 1, 'wiki_history_source_invalid');
        const original = verifyReference(section.paperSources[0], page.source_document_id);
        requireEvidence(section.body === original.chunk.content.slice(0, 900).trim(), 'wiki_history_source_copy_changed');
      }
    }
  }
  const topicPages = raw.research_wiki_pages.filter(page => page.kind === 'topic'), readySources = papers.filter(paper => paper.wikiReady).length;
  requireEvidence(topicPages.length === 1, 'topic_missing_or_ambiguous');
  const topicPage = topicPages[0], selection = JSON.parse(topicPage.selection_json).acquisitionBatch;
  requireEvidence(selection?.batchId === invocation.runId && selection.total === invocation.plan.limit
    && hash(selection.documentIds) === hash(papers.flatMap(paper => paper.documentId ?? []).sort()), 'topic_denominator_changed');
  const topicRevision = raw.research_wiki_revisions.find(row => row.page_id === topicPage.id && row.revision === topicPage.revision);
  requireEvidence(topicRevision, 'topic_revision_missing');
  const topicSections = JSON.parse(topicRevision.snapshot_json).sections, included = new Set();
  for (const section of topicSections) for (const ref of section.paperSources ?? []) {
    const original = verifyReference(ref, ref.documentId), text = original.chunk.content.length > 120
      ? `${original.chunk.content.slice(0, 119)}…` : original.chunk.content;
    requireEvidence(section.body.includes(`原文节选：${text}`) && papers.some(paper => paper.documentId === ref.documentId && paper.wikiReady), 'topic_original_copy_changed');
    included.add(ref.documentId);
  }
  const covered = included.size, topicReady = wikiJobs.get(topicPage.id)?.status === 'ready' && covered > 0 && covered === readySources;
  const topic = {pageId: topicPage.id, revision: topicPage.revision, ready: topicReady, readySources, covered,
    total: invocation.plan.limit, missing: invocation.plan.limit - covered, complete: topicReady && covered === invocation.plan.limit,
    snapshotHash: sha256(topicRevision.snapshot_json)};
  requireEvidence(observation.topic?.ready === topic.ready && observation.topic.pageId === topic.pageId
    && observation.topic.coverage.total === topic.total && observation.topic.coverage.covered === topic.covered
    && observation.topic.coverage.readySources === topic.readySources && observation.topic.coverage.complete === topic.complete
    && topicSections.find(section => section.id === 'acquisition:coverage')?.body.includes(`${covered} / ${topic.total}`), 'topic_coverage_changed');
  requireEvidence(observation.request.phase !== 'restart' || observation.parserCalls.length === 0
    && observation.actions.every(action => !['documents.import', 'documents.parseForBatch'].includes(action.method)), 'restart_reimport_or_reparse');
  return {papers, topic, raw, process: observation.process, actions: observation.actions,
    embeddingCalls: observation.embeddingCalls,
    cardCalls: observation.cardCalls, parserCalls: observation.parserCalls,
    recovery: observation.recovery, database: observation.database, libraryRoot, libraryFiles: observation.libraryFiles};
}

function originalScientificText(ir, value, object, tokenizer) {
  const sources = [], block = ir.blocks.find(item => item.blockId === object.blockId);
  const quote = (evidence, field) => {
    const original = ir.blocks.find(item => item.blockId === evidence.blockId), span = evidence.textSpan;
    requireEvidence(original && Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end)
      && span.start >= 0 && span.end > span.start && span.end <= original.text.length
      && evidence.text === original.text.slice(span.start, span.end), 'scientific_quote_not_original');
    return {text: evidence.text, field, locator: {...original.sourceLocator, textSpan: span}};
  };
  const captions = visual => visual?.captions.filter(item => item.status === 'linked')
    .map(item => quote(item.evidence, 'caption')) ?? [];
  let content, body, inputVersion;
  if (['paragraph', 'caption'].includes(value.chunkType)) {
    const span = value.selection.span ?? {start: 0, end: object.text.length};
    requireEvidence(ir.blocks.includes(object) && Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end)
      && span.start >= 0 && span.end >= span.start && span.end <= object.text.length, 'scientific_paragraph_not_original');
    content = object.text.slice(span.start, span.end);
    if (content) sources.push({text: content, field: value.chunkType === 'caption' ? 'caption' : 'text',
      locator: {...object.sourceLocator, textSpan: span}});
    body = `Text:\n${content}`;
    inputVersion = value.chunkType === 'caption' ? 'roc-paper-caption-v1' : 'roc-paper-text-v3';
  } else if (['table', 'table_row_group'].includes(value.chunkType)) {
    requireEvidence(ir.tables.includes(object), 'scientific_table_not_original');
    const table = object.data, rows = value.chunkType === 'table' ? table.rows.map(row => row.index) : value.selection.rows;
    requireEvidence(Array.isArray(rows) && new Set(rows).size === rows.length
      && rows.every(row => Number.isSafeInteger(row) && row >= 0 && table.rows[row]), 'scientific_table_selection_invalid');
    const rawCells = table.rows.flatMap(row => row.cells.map(cell => ({...cell, row: row.index})));
    const selected = rawCells.filter(cell => rows.some(row => cell.row <= row && row < cell.row + cell.rowSpan));
    const headerIds = new Set(table.columns.flatMap(column => column.headerCellIds));
    const included = new Map([...rawCells.filter(cell => headerIds.has(cell.id)), ...selected].map(cell => [cell.id, cell]));
    for (const cell of included.values()) {
      const original = object.cells.find(item => item.originalId === cell.id);
      requireEvidence(original && original.text === cell.text, 'scientific_table_cell_not_original');
      sources.push({text: cell.text, field: headerIds.has(cell.id) ? 'header' : 'cell', locator: original.sourceLocator});
    }
    sources.push(...captions(object.visual));
    if (!sources.some(source => source.field === 'caption') && table.caption !== null) {
      sources.push({text: table.caption, field: 'html-caption', locator: object.sourceLocator});
    }
    sources.push(...table.footnotes.map(text => ({text, field: 'footnote', locator: object.sourceLocator})));
    content = selected.map(cell => `Row ${cell.row}, column ${cell.column}, span ${cell.rowSpan}x${cell.colSpan}: ${cell.text}`).join('\n');
    body = `Table Number: ${table.tableNumber ?? object.visual?.objectNumber ?? ''}\nStructure: ${table.status}\n`
      + `Caption:\n${sources.filter(source => source.field.includes('caption')).map(source => source.text).join('\n')}\n`
      + `Columns:\n${table.columns.map(column => column.header).join(' | ')}\nRows:\n${content}\nFootnotes:\n${table.footnotes.join('\n')}`;
    inputVersion = value.chunkType === 'table' ? 'roc-paper-table-v1' : 'roc-paper-table-rows-v1';
  } else if (value.chunkType === 'figure') {
    requireEvidence(ir.figures.includes(object), 'scientific_figure_not_original');
    if (block.text) sources.push({text: block.text, field: 'text', locator: block.sourceLocator});
    sources.push(...captions(object.data));
    content = sources.map(source => source.text).join('\n');
    body = `Figure Number: ${object.data.objectNumber ?? ''}\nCaption:\n${content}`;
    inputVersion = 'roc-paper-figure-caption-v1';
  } else if (value.chunkType === 'equation') {
    requireEvidence(ir.equations.includes(object), 'scientific_equation_not_original');
    const equation = object.data;
    content = equation.rawLatex ?? block.text;
    sources.push({text: content, field: 'latex', locator: object.sourceLocator});
    sources.push(...equation.variables.map(variable => quote(variable.evidence, 'variable')));
    for (const context of equation.contexts) {
      let text = [...context.text].slice(0, 512).join('');
      while (tokenizer.encode(text, [], []).length > 128) text = [...text].slice(0, Math.floor([...text].length * .75)).join('');
      if (text) sources.push(quote({...context, text,
        textSpan: {start: context.textSpan.start, end: context.textSpan.start + text.length}}, 'context'));
    }
    body = `Equation Number: ${equation.equationNumber ?? ''}\nRecognition: ${equation.status}\nLaTeX:\n${content}\n`
      + `Variables:\n${equation.variables.map(variable => `${variable.symbol}: ${variable.definition}`).join('\n')}\n`
      + `Context:\n${sources.filter(source => source.field === 'context').map(source => source.text).join('\n')}`;
    inputVersion = 'roc-paper-equation-v1';
  } else if (value.chunkType === 'algorithm') {
    requireEvidence(ir.algorithms.includes(object), 'scientific_algorithm_not_original');
    const selected = value.selection.steps === undefined ? object.steps
      : value.selection.steps.map(id => object.steps.find(step => step.id === id));
    requireEvidence(selected.every(Boolean) && new Set(selected.map(step => step.id)).size === selected.length,
      'scientific_algorithm_selection_invalid');
    content = value.selection.steps === undefined ? object.text : selected.map(step => step.text).join('\n');
    sources.push(...selected.map(step => ({text: step.text, field: 'step', locator: step.sourceLocator})));
    body = `Original Algorithm:\n${content}`;
    inputVersion = 'roc-paper-algorithm-v1';
  } else {fail('scientific_chunk_type_invalid');}
  return {content, sources, inputVersion,
    embeddingText: `Paper: ${ir.metadata.title ?? ''}\nSection: ${value.sectionPath.join(' / ')}\nType: ${value.chunkType}\n${body}`};
}

function verifyIndex(raw, generation, receipt, document, ir, successfulInputs, tokenizer) {
  const snapshot = JSON.parse(generation.snapshot_json), identity = receipt.identity;
  requireEvidence(sha256(generation.snapshot_json) === generation.snapshot_hash && generation.project_id === null
    && generation.scope_key === digestJson([null, document.id]) && generation.source_hash === identity.sourceHash
    && generation.parse_id === identity.parseId && generation.parse_hash === identity.parseHash
    && generation.paper_ir_version === receipt.version && hash(snapshot.paperIR) === hash(receipt)
    && snapshot.source.kind === 'library' && snapshot.projectId === null
    && snapshot.embedding?.configId === 'controlled-public-pipeline' && snapshot.embedding.revision === 1
    && snapshot.embedding.model === 'sha256-vector4/1' && snapshot.embedding.dimensions === 4
    && generation.embedding_config_id === snapshot.embedding.configId && generation.embedding_config_revision === 1
    && generation.embedding_model === snapshot.embedding.model && generation.dimensions === 4, 'index_snapshot_identity_changed');
  const objects = [...ir.blocks, ...ir.tables, ...ir.figures, ...ir.equations, ...ir.algorithms];
  const sourcedObjects = [...objects, ...ir.tables.flatMap(table => table.cells),
    ...ir.algorithms.flatMap(algorithm => algorithm.steps)];
  const chunks = raw.research_scientific_chunks.filter(row => row.generation_id === generation.id).sort((a, b) => a.ordinal - b.ordinal);
  const values = chunks.map((row, ordinal) => {
    const value = JSON.parse(row.chunk_json);
    requireEvidence(row.ordinal === ordinal && sha256(row.chunk_json) === row.chunk_hash && row.id === value.id
      && row.document_id === document.id && row.paper_id === document.library_item_id
      && row.object_id === value.objectId && row.parent_id === value.parentId && row.chunk_type === value.chunkType
      && row.content === value.content && row.embedding_text === value.embeddingText
      && row.content_hash === sha256(value.content) && row.content_hash === value.contentHash
      && row.embedding_text_hash === sha256(value.embeddingText) && row.embedding_text_hash === value.embeddingTextHash
      && row.input_version === value.inputVersion && row.retrieval === Number(value.retrieval)
      && value.parseId === identity.parseId && value.sourceHash === identity.sourceHash
      && value.knowledgeDocumentId === identity.knowledgeDocumentId
      && value.parserFingerprint === identity.parserFingerprint && value.parseHash === identity.parseHash
      && value.sourceLocator.parseHash === identity.parseHash
      && row.section_path === JSON.stringify(value.sectionPath) && row.semantic_roles === JSON.stringify(value.semantic.roles)
      && row.locator_json === JSON.stringify(value.sourceLocator), 'scientific_chunk_identity_changed');
    const object = objects.find(object => object.id === value.objectId);
    requireEvidence(object && value.selection.objectId === value.objectId && value.selection.type === value.chunkType
      && value.documentId === identity.documentId && value.paperId === identity.paperId
      && value.chunkVersion === 'roc-scientific-chunks/1'
      && value.policyHash === digestJson({paragraphTokens: 450, tableTokens: 450, algorithmTokens: 450})
      && value.id === `scientific:${digestJson({version: value.chunkVersion, policyHash: value.policyHash,
        identity: ir.identity, selection: value.selection, parentId: value.parentId})}`
      && hash(value.semantic) === hash(ir.blocks.find(block => block.blockId === object.blockId)?.semantic)
      && hash(value.relationIds) === hash(ir.relations.filter(relation =>
        relation.fromId === value.objectId || relation.toId === value.objectId).map(relation => relation.id))
      && hash(value.sourceLocator) === hash({...object.sourceLocator,
        ...(value.selection.span ? {textSpan: value.selection.span} : {})})
      && value.sources.every(source => {
        const block = ir.blocks.find(block => block.blockId === source.locator.blockId), span = source.locator.textSpan;
        if (!block) return false;
        const sourceObject = sourcedObjects.find(item => hash(item.sourceLocator) === hash(source.locator));
        if (span) return Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end) && span.start >= 0
          && span.end > span.start && span.end <= block.text.length && source.text === block.text.slice(span.start, span.end)
          && (hash(source.locator) === hash({...block.sourceLocator, textSpan: span})
            || sourceObject?.text === source.text);
        return sourceObject && (source.text === sourceObject.text || source.text === sourceObject.data?.rawLatex
          || sourceObject.data?.caption === source.text || sourceObject.data?.footnotes?.includes(source.text)
          || sourceObject.data?.rawLatex === null && source.text === block.text);
      }), 'scientific_chunk_not_actual_ir');
    const block = ir.blocks.find(block => block.blockId === object.blockId);
    const hierarchy = id => {
      const section = ir.sections.find(section => section.id === id);
      requireEvidence(section, 'scientific_section_missing');
      return [...(section.parentId ? hierarchy(section.parentId) : []), section.id];
    };
    const heading = value.chunkType === 'paragraph' && value.selection.span
      ? ir.sections.filter(section => section.blockId === object.blockId
        && section.sourceLocator.textSpan.start <= value.selection.span.start)
        .sort((a, b) => a.sourceLocator.textSpan.start - b.sourceLocator.textSpan.start).at(-1) : null;
    const sectionIds = heading ? hierarchy(heading.id) : block.sectionIds;
    requireEvidence(hash(value.sectionPath) === hash(sectionIds.map(id => ir.sections.find(section => section.id === id)?.title)),
      'scientific_section_path_changed');
    const original = originalScientificText(ir, value, object, tokenizer);
    requireEvidence(value.content === original.content && value.embeddingText === original.embeddingText
      && value.inputVersion === original.inputVersion && hash(value.sources) === hash(original.sources),
    'scientific_serialization_not_original');
    return value;
  });
  requireEvidence(values.length === generation.chunk_count && values.filter(chunk => chunk.retrieval).length === generation.retrievable_count
    && digestJson(values) === generation.chunks_hash, 'scientific_chunk_set_changed');
  for (const value of values) requireEvidence(value.parentId === null || values.some(parent => parent.id === value.parentId
    && objects.find(object => object.id === parent.objectId)?.blockId
      === objects.find(object => object.id === value.objectId)?.blockId), 'scientific_parent_binding_changed');
  const fts = raw.research_scientific_fts.filter(row => row.generation_id === generation.id);
  requireEvidence(fts.length === values.filter(value => value.retrieval).length && new Set(fts.map(row => row.chunk_id)).size === fts.length
    && fts.every(row => values.some(value => value.id === row.chunk_id && value.retrieval && value.embeddingText === row.content)),
  'scientific_fts_incomplete');
  const relations = raw.research_scientific_chunk_relations.filter(row => row.generation_id === generation.id)
    .map(({chunk_id, relation_id, relation_json}) => ({chunk_id, relation_id, relation_json}))
    .sort((a, b) => a.chunk_id.localeCompare(b.chunk_id) || a.relation_id.localeCompare(b.relation_id));
  requireEvidence(digestJson(relations) === generation.relations_hash, 'scientific_relation_set_changed');
  requireEvidence(relations.length === values.reduce((total, chunk) => total + chunk.relationIds.length, 0)
    && relations.every(row => values.some(chunk => chunk.id === row.chunk_id && chunk.relationIds.includes(row.relation_id))
      && row.relation_json === JSON.stringify(ir.relations.find(relation => relation.id === row.relation_id))),
  'scientific_relation_not_actual_ir');
  const embeddings = raw.research_scientific_embeddings.filter(row => row.generation_id === generation.id);
  if (generation.status === 'active') requireEvidence(embeddings.length === values.filter(chunk => chunk.retrieval).length, 'scientific_vectors_incomplete');
  for (const row of embeddings) {
    const chunk = values.find(chunk => chunk.id === row.chunk_id && chunk.retrieval);
    requireEvidence(chunk && row.config_id === 'controlled-public-pipeline' && row.config_revision === 1
      && row.model === 'sha256-vector4/1' && row.dimensions === 4 && row.input_version === chunk.inputVersion
      && row.input_hash === chunk.embeddingTextHash && sha256(row.embedding) === row.embedding_hash, 'scientific_vector_identity_changed');
    requireEvidence(successfulInputs.has(chunk.embeddingText), 'scientific_embedding_transport_missing');
    verifyVector(row.embedding, chunk.embeddingText);
  }
}

/** Raw immutable DB snapshots and original file bytes are read independently
 * of the production writing services. Phase receipt readiness is rederived. */
export async function verifyPublicScientificPipelineRun(path, options = {}) {
  checkedOptions(options, ['checkReport']);
  const root = realpathSync(safeDirectory(path)), invocation = jsonAt(root, 'invocation.json');
  requireEvidence(invocation.schemaVersion === 1 && invocation.kind === 'scientific-public-pipeline-invocation', 'invocation_invalid');
  const plan = selectPublicScientificPipeline({limit: invocation.plan?.limit, scenario: invocation.plan?.scenario});
  requireEvidence(hash(invocation.plan) === hash(plan), 'frozen_plan_changed');
  const sources = verifyPublicScientificSources(invocation.sourceRoot);
  requireEvidence(hash(sources) === hash(invocation.sourcesBefore)
    && hash(sources) === hash(jsonAt(root, 'sources-after.json')), 'source_inventory_changed');
  // Saved executable/source identity is verified without importing production services.
  for (const [name, expected] of Object.entries(invocation.codeIdentity.sourceHashes)) {
    requireEvidence(sha256(bytesAt(join(root, 'code'), name)) === expected, 'saved_code_changed');
  }
  requireEvidence(sha256(bytesAt(root, 'runtime/pipeline.mjs')) === invocation.codeIdentity.bundleSha256
    && hash(invocation.codeIdentity.sourceHashes) === invocation.codeIdentity.sourceHash, 'compiled_identity_changed');
  const scenarios = [];
  const {PDFDocument} = await import('pdf-lib');
  const [{Tiktoken}, {default: ranks}] = await Promise.all([
    import('js-tiktoken/lite'), import('js-tiktoken/ranks/cl100k_base')]);
  const tokenizer = new Tiktoken(ranks), pageCounts = new Map();
  for (const pin of plan.selected) pageCounts.set(pin.paperId,
    (await PDFDocument.load(bytesAt(invocation.sourceRoot, pin.path), {updateMetadata: false})).getPageCount());
  for (const scenario of plan.scenarios) {
    const initial = await readPhase(root, invocation, scenario, 'initial', pageCounts, tokenizer);
    const restart = await readPhase(root, invocation, scenario, 'restart', pageCounts, tokenizer, initial);
    requireEvidence(initial.process.pid !== restart.process.pid && initial.process.instanceId !== restart.process.instanceId
      && initial.process.node === restart.process.node && initial.process.modules === restart.process.modules, 'fresh_process_restart_missing');
    sameRowsBefore(initial.raw.research_documents, restart.raw.research_documents, row => row.id, 'restart_original_identity_changed');
    sameRowsBefore(initial.raw.research_document_parses, restart.raw.research_document_parses, row => row.id, 'restart_parse_history_changed');
    requireEvidence(initial.raw.research_document_parses.length === restart.raw.research_document_parses.length, 'restart_parse_repeated');
    sameRowsBefore(initial.raw.research_evidence, restart.raw.research_evidence, row => row.id, 'restart_immutable_evidence_changed');
    sameRowsBefore(initial.raw.research_evidence_source_metadata, restart.raw.research_evidence_source_metadata,
      row => row.evidence_id, 'restart_immutable_evidence_metadata_changed');
    sameRowsBefore(initial.raw.research_evidence_source_locators, restart.raw.research_evidence_source_locators,
      row => row.evidence_id, 'restart_immutable_evidence_locator_changed');
    sameRowsBefore(initial.raw.research_wiki_revisions, restart.raw.research_wiki_revisions, row => `${row.page_id}:${row.revision}`, 'restart_wiki_history_changed');
    sameRowsBefore(initial.raw.research_scientific_index_generations, restart.raw.research_scientific_index_generations,
      row => row.id, 'restart_index_history_changed');
    const target = plan.selected[0].paperId, before = initial.papers.find(paper => paper.paperId === target), after = restart.papers.find(paper => paper.paperId === target);
    const failedJob = before.parseId && initial.raw.research_knowledge_jobs.find(job => job.document_id === `document:${before.parseId}`);
    const recoveredJob = after.parseId && restart.raw.research_knowledge_jobs.find(job => job.document_id === `document:${after.parseId}`);
    const observedFailure = scenario === 'embedding-failure-recovery' && before.parseReady && !before.indexReady
      && failedJob?.status === 'failed' && initial.embeddingCalls.some(call => call.paperId === target && call.status === 422)
      && initial.actions.some(action => action.paperId === target && action.method === 'scientific.rebuild'
        && action.status === 'failed' && action.failureCode === 'embedding_provider_http_422');
    const retry = restart.actions.find(action => action.method === 'knowledgeJobs.retry' && action.paperId === target);
    const recovered = observedFailure && after.complete && retry?.status === 'ready'
      && retry.details?.knowledgeId === failedJob.document_id && retry.details?.generation === failedJob.generation
      && recoveredJob?.generation === failedJob.generation && recoveredJob.attempts > failedJob.attempts
      && before.parseId === after.parseId && before.irHash === after.irHash;
    const completed = restart.papers.filter(paper => paper.complete).length;
    const initialReady = initial.papers.filter(paper => paper.complete);
    const preservedReadyIdentities = initialReady.filter(paper => {
      const current = restart.papers.find(row => row.paperId === paper.paperId);
      return current.complete && hash(paper) === hash(current);
    }).length;
    if (scenario === 'success') {
      requireEvidence(restart.actions.every(action => !['scientific.rebuild', 'knowledgeJobs.retry', 'wiki.reconcileBatch'].includes(action.method))
        && restart.embeddingCalls.length === 0 && restart.cardCalls.length === 0
        && initialReady.length === preservedReadyIdentities && hash(initial.topic) === hash(restart.topic),
      'success_restart_reprocessed_ready_source');
      for (const table of ['research_knowledge_documents', 'research_knowledge_chunks', 'research_knowledge_chunk_structure',
        'research_knowledge_chunk_semantics', 'research_knowledge_embeddings', 'research_paper_cards',
        'research_wiki_pages', 'research_wiki_revisions']) {
        requireEvidence(hash(initial.raw[table]) === hash(restart.raw[table]), 'success_restart_changed_ready_state');
      }
    }
    scenarios.push({scenario, projectId: jsonAt(join(root, 'scenarios', scenario, 'restart'), 'observation.json').projectId,
      libraryRoot: restart.libraryRoot, databasePath: join(root, 'scenarios', scenario, restart.database.path),
      initial: {papers: initial.papers, topic: initial.topic, database: initial.database},
      restart: {papers: restart.papers, topic: restart.topic, database: restart.database},
      perPaperTimings: plan.selected.map(pin => ({paperId: pin.paperId, stages: [...initial.actions, ...restart.actions]
        .filter(action => action.paperId === pin.paperId).map(action => ({method: action.method, status: action.status,
          failureCode: action.failureCode, elapsedMs: action.elapsedMs}))})),
      metrics: {selectedPapers: plan.limit, importedDocuments: restart.papers.filter(paper => paper.documentId).length,
        parsedDocuments: restart.papers.filter(paper => paper.parseReady).length,
        indexedDocuments: restart.papers.filter(paper => paper.indexReady).length, sourceWikiReady: restart.papers.filter(paper => paper.wikiReady).length,
        pipelineCompletionRate: {numerator: completed, denominator: plan.limit, value: completed / plan.limit},
        topic: restart.topic,
        serviceRestart: {processes: 2, readyBeforeRestart: initialReady.length, preservedReadyIdentities,
          addedParseAttempts: restart.raw.research_document_parses.length - initial.raw.research_document_parses.length,
          newImports: 0, newParserCalls: restart.parserCalls.length, networkAttempts: 0, downloadStage: 'not_used_local_original_import'},
        embeddingFailureRecovery: {denominator: scenario === 'embedding-failure-recovery' ? 1 : 0,
          observedFailures: Number(observedFailure), recoveredFailures: Number(recovered),
          value: scenario === 'embedding-failure-recovery' ? Number(recovered) : null,
          parseIdentityPreserved: observedFailure ? before.parseId === after.parseId && before.irHash === after.irHash : null,
          retryMethod: retry?.method ?? null}},
      scientificBaselineReady: false, releaseEligible: false, scientificQualityMeasured: false});
  }
  const report = {schemaVersion: 1, kind: 'scientific-public-pdf-pipeline-component-run', root,
    status: scenarios.every(item => item.metrics.pipelineCompletionRate.value === 1
      && (item.scenario !== 'embedding-failure-recovery' || item.metrics.embeddingFailureRecovery.value === 1))
      ? 'verified-engineering-observations' : 'captured-with-pipeline-failures',
    runId: invocation.runId, sourceLockHash: plan.sourceLockHash, selectionHash: plan.selectionHash,
    selected: plan.selected, partialCohort: plan.partialCohort, scenarios,
    codeIdentity: invocation.codeIdentity, componentScope: scope,
    scientificQuality: {factAccuracy: null, evidenceCompleteness: null, roleAccuracy: null, generatedAnswerQuality: null,
      scientificSupport: null, humanReviewers: 0, calibration: null},
    scientificBaselineReady: false, releaseEligible: false, scientificQualityMeasured: false};
  if (options.checkReport !== false && existsSync(join(root, 'report.json'))) {
    requireEvidence(hash(jsonAt(root, 'report.json')) === hash(report), 'report_changed');
  }
  if (existsSync(join(root, 'seal.json'))) {
    const actual = fileInventory(root).filter(row => row.path !== 'seal.json');
    requireEvidence(hash(jsonAt(root, 'seal.json').files) === hash(actual), 'run_seal_changed');
  }
  return report;
}

export function parsePublicScientificPipelineArgs(args) {
  const options = {}, known = new Map([['--limit', 'limit'], ['--scenario', 'scenario'], ['--source-root', 'sourceRoot'],
    ['--output', 'outputRoot'], ['--timeout-ms', 'timeoutMs']]);
  for (let index = 0; index < args.length; index++) {
    const name = known.get(args[index]);
    requireEvidence(name && !(name in options) && index + 1 < args.length, 'argument_invalid');
    const value = args[++index];
    if (['limit', 'timeoutMs'].includes(name)) {
      requireEvidence(/^[1-9]\d*$/u.test(value), `${name === 'limit' ? 'limit' : 'timeout'}_invalid`);
      options[name] = Number(value);
    } else {requireEvidence(value && !value.startsWith('--'), 'argument_missing'); options[name] = value;}
  }
  selectPublicScientificPipeline({limit: options.limit ?? 1, scenario: options.scenario ?? 'both'});
  checkedTimeout(options.timeoutMs);
  return options;
}
async function main(args) {
  if (args[0] === '--plan') {
    const options = parsePublicScientificPipelineArgs(args.slice(1));
    console.log(JSON.stringify(selectPublicScientificPipeline({limit: options.limit ?? 1, scenario: options.scenario ?? 'both'}), null, 2));
  } else if (args[0] === '--verify') {
    requireEvidence(args.length === 2, 'argument_invalid');
    console.log(JSON.stringify(await verifyPublicScientificPipelineRun(args[1]), null, 2));
  } else {
    const {root, report} = await runPublicScientificPipeline(parsePublicScientificPipelineArgs(args));
    console.log(JSON.stringify({root, status: report.status, scenarios: report.scenarios.map(item => ({scenario: item.scenario, metrics: item.metrics})),
      scientificBaselineReady: false, releaseEligible: false}, null, 2));
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(JSON.stringify({error: error.message, artifactRoot: error.artifactRoot ?? null})); process.exitCode = 1;
  });
}
