import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import net from 'node:net';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';
import {z} from 'zod';
import publicLock from '../corpora/scientific-rag/public-sources.lock.json';
import {applyAgentDatabaseSchema, applyResearchDatabaseSchema} from '../../src/main/infrastructure/database-schemas';
import {ResearchRepository} from '../../src/main/plugins/research/repository';
import {ResearchTaskRepository} from '../../src/main/plugins/research/research-task-repository';
import {ResearchDocumentService} from '../../src/main/plugins/research/document-service';
import {inspectDocumentMetadata} from '../../src/main/plugins/research/document-import-worker';
import {parseResearchDocument} from '../../src/main/plugins/research/document-parser';
import {createDocumentResultReceipt} from '../../src/main/plugins/research/document-result-receipt';
import {collectDocumentPublication} from '../../src/main/plugins/research/document-publication-worker';
import {readDocumentPublication} from '../../src/main/plugins/research/document-publication-transfer';
import {normalizeResearchBibliography} from '../../src/main/plugins/research/bibliography';
import {modelPackManifest} from '../../src/main/plugins/research/model-catalog';
import {ResearchEmbeddingService} from '../../src/main/plugins/research/embedding-service';
import {OpenAICompatibleEmbeddingClient} from '../../src/main/plugins/research/embedding-client';
import {ScientificLibraryIndexService} from '../../src/main/plugins/research/scientific-library-index';
import {loadResearchVectorExtension} from '../../src/main/plugins/research/research-vector-extension';
import {ResearchLiteratureAcquisitionWiki} from '../../src/main/plugins/research/literature-acquisition-wiki';
import {ResearchProcessingObserver} from '../../src/main/plugins/research/processing-trace';
import {paperCardRoles} from '../../src/shared/schemas/research-paper-card';
import {researchBibliographyEntrySchema} from '../../src/shared/schemas/research-library';

const digest = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
const hash = (value: unknown): string => digest(JSON.stringify(canonical(value)));
const id = z.string().min(1).max(300);
const sourceSchema = z.object({paperId: id, path: id, bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const requestSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal('scientific-public-pipeline-phase-request'),
  runId: id, scenario: z.enum(['success', 'embedding-failure-recovery']), phase: z.enum(['initial', 'restart']),
  sourceRoot: z.string().min(1), scenarioRoot: z.string().min(1),
  sourceLockHash: z.string().regex(/^[a-f0-9]{64}$/u), selectionHash: z.string().regex(/^[a-f0-9]{64}$/u),
  limit: z.number().int().min(1).max(45), selected: z.array(sourceSchema).min(1).max(45),
  failureTargetPaperId: id.nullable()
}).strict();
export type PublicScientificPipelinePhaseRequest = z.infer<typeof requestSchema>;
type Action = {sequence: number; method: string; paperId: string | null; elapsedMs: number;
  status: 'ready' | 'failed'; failureCode: string | null; details: unknown};
type LocalCall = {sequence: number; paperId: string | null; requestJson: string; requestHash: string;
  responseJson: string; responseHash: string; status: number; elapsedMs: number};
type SourceRow = {paperId: string; documentId: string | null; status: string; error: string | null;
  parseId: string | null; sourceHash: string; irHash: string | null; indexGeneration: string | null;
  indexStatus: string | null; wiki: ReturnType<ResearchLiteratureAcquisitionWiki['readSource']> | null};
export type PublicScientificPipelinePhaseObservation = {
  schemaVersion: 1; kind: 'scientific-public-pipeline-phase'; request: PublicScientificPipelinePhaseRequest;
  process: {pid: number; instanceId: string; node: string; modules: string; arch: string; electron: string | null};
  projectId: string; rows: SourceRow[]; actions: Action[]; embeddingCalls: LocalCall[]; cardCalls: unknown[];
  parserCalls: unknown[]; processingEventsJson: string[]; networkAttempts: string[];
  recovery: {documents: unknown[]; scientific: string[]};
  topic: ReturnType<ResearchLiteratureAcquisitionWiki['readBatch']>;
  database: {path: string; sha256: string; bytes: number};
  libraryFiles: Array<{path: string; bytes: number; sha256: string}>;
  elapsedMs: number; scientificBaselineReady: false; releaseEligible: false; scientificQualityMeasured: false;
};
const inside = (root: string, target: string): boolean => {
  const path = relative(root, target);
  return !path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
function regularFile(root: string, name: string): Buffer {
  if (!name || isAbsolute(name) || name.split(/[\\/]/u).some(part => !part || part === '.' || part === '..')) {
    throw new Error('scientific_public_pipeline_path_invalid');
  }
  const path = resolve(root, name);
  if (!inside(root, path)) throw new Error('scientific_public_pipeline_path_escape');
  for (let current = path; current !== root; current = resolve(current, '..')) {
    if (lstatSync(current).isSymbolicLink()) throw new Error('scientific_public_pipeline_path_link');
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 * 1024) throw new Error('scientific_public_pipeline_file_invalid');
  return readFileSync(path);
}
function verifySources(input: PublicScientificPipelinePhaseRequest): void {
  const expected = publicLock.qasper.pdfCohort.slice(0, input.limit).map(paperId => {
    const pin = publicLock.files.find(file => file.path === `qasper/pdfs/${paperId}.pdf`);
    if (!pin) throw new Error('scientific_public_pipeline_lock_invalid');
    return {paperId, path: pin.path, bytes: pin.bytes, sha256: pin.sha256};
  });
  if (hash(publicLock) !== input.sourceLockHash || hash(expected) !== input.selectionHash
    || hash(input.selected) !== input.selectionHash || input.selected.length !== input.limit
    || input.failureTargetPaperId !== (input.scenario === 'success' ? null : expected[0]!.paperId)) {
    throw new Error('scientific_public_pipeline_selection_changed');
  }
  for (const pin of publicLock.files) {
    const bytes = regularFile(input.sourceRoot, pin.path);
    if (bytes.length !== pin.bytes || digest(bytes) !== pin.sha256) throw new Error(`scientific_public_pipeline_source_changed:${pin.path}`);
  }
}
function inventory(root: string, path = ''): Array<{path: string; bytes: number; sha256: string}> {
  return readdirSync(join(root, path), {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => entry.isDirectory() ? inventory(root, join(path, entry.name)) : (() => {
      const name = join(path, entry.name), bytes = regularFile(root, name);
      return [{path: name, bytes: bytes.length, sha256: digest(bytes)}];
    })());
}
/** Controlled transport only. These vectors do not measure scientific retrieval quality. */
function localVector(text: string): number[] {
  const bytes = createHash('sha256').update(text).digest();
  return [1, 1 + bytes[0]! / 255, 1 + bytes[1]! / 255, 1 + bytes[2]! / 255];
}
const failureCode = (error: unknown): string => error instanceof Error
  && /^(?:research_|wiki_|embedding_|scientific_public_pipeline_)[a-z0-9_]{1,180}$/u.test(error.message)
  ? error.message : 'scientific_public_pipeline_operation_failed';

/** Real source services in a fresh Node process. The controller launches initial
 * and restart separately; this never builds or substitutes parser output/IR.
 * Only embedding transport and the explicitly source-copy card generator are controlled. */
export async function executePublicScientificPipelinePhase(request: unknown): Promise<PublicScientificPipelinePhaseObservation> {
  const input = requestSchema.parse(request);
  input.sourceRoot = realpathSync(input.sourceRoot);
  input.scenarioRoot = realpathSync(input.scenarioRoot);
  if (inside(input.sourceRoot, input.scenarioRoot) || inside(input.scenarioRoot, input.sourceRoot)) {
    throw new Error('scientific_public_pipeline_output_overlaps_source');
  }
  verifySources(input);
  const started = performance.now(), phaseRoot = join(input.scenarioRoot, input.phase), state = join(input.scenarioRoot, 'state');
  const libraryRoot = join(state, 'library'), workspace = join(state, 'workspace'), dbPath = join(state, 'research.sqlite');
  if (input.phase === 'initial' ? existsSync(dbPath) : !existsSync(dbPath)) throw new Error('scientific_public_pipeline_phase_state_invalid');
  await mkdir(libraryRoot, {recursive: true, mode: 0o700});
  await mkdir(workspace, {recursive: true, mode: 0o700});
  await mkdir(join(phaseRoot, 'parser-results'), {recursive: true, mode: 0o700});
  const actions: Action[] = [], embeddingCalls: LocalCall[] = [], cardCalls: unknown[] = [], parserCalls: unknown[] = [];
  const processingEventsJson: string[] = [], networkAttempts: string[] = [], paperScope = new AsyncLocalStorage<string>();
  const originalFetch = globalThis.fetch, originalConnect = net.Socket.prototype.connect;
  globalThis.fetch = async request => {networkAttempts.push(String(request)); throw new Error('scientific_public_pipeline_network_denied');};
  net.Socket.prototype.connect = function (): never {
    networkAttempts.push('node_socket_connection');
    throw new Error('scientific_public_pipeline_network_denied');
  };
  let openedDb: Database.Database | undefined, openedAgentDb: Database.Database | undefined;
  let documents: ResearchDocumentService | undefined, embeddings: ResearchEmbeddingService | undefined, repo: ResearchRepository | undefined;
  const record = async <T>(method: string, paperId: string | null, operation: () => Promise<T>, details: unknown = null): Promise<T> => {
    const clock = performance.now();
    const action: Action = {sequence: actions.length + 1, method, paperId, elapsedMs: 0, status: 'ready', failureCode: null, details};
    actions.push(action);
    try {return await operation();}
    catch (error) {action.status = 'failed'; action.failureCode = failureCode(error); throw error;}
    finally {action.elapsedMs = Math.max(0, performance.now() - clock);}
  };
  try {
    const db = openedDb = new Database(dbPath, {fileMustExist: input.phase === 'restart'});
    const agentDb = openedAgentDb = new Database(join(state, 'agent.sqlite'), {fileMustExist: input.phase === 'restart'});
    db.pragma('foreign_keys=ON'); agentDb.pragma('foreign_keys=ON');
    if (input.phase === 'initial') {
      applyResearchDatabaseSchema(db, () => new Date().toISOString()); applyAgentDatabaseSchema(agentDb);
    }
    loadResearchVectorExtension(db);
    const processing = new ResearchProcessingObserver();
    processing.emit = event => {processingEventsJson.push(JSON.stringify(event));};
    repo = new ResearchRepository(db, new ResearchTaskRepository(agentDb), () => new Date().toISOString(), processing);
    const repository = repo;
    const previous = db.prepare('SELECT id FROM research_projects ORDER BY id').all() as Array<{id: string}>;
    if (input.phase === 'restart' && previous.length !== 1) throw new Error('scientific_public_pipeline_project_changed');
    const project = previous[0] ? repo.getProject(previous[0].id) : repo.createProject({
      title: 'Locked public PDF pipeline · unreviewed source copies', description: input.runId, workspacePath: workspace
    });
    const logger = {info() {}, warn() {}, error() {}, event() {}};
    embeddings = new ResearchEmbeddingService(repo.knowledge, new OpenAICompatibleEmbeddingClient(async (url, init) => {
      if (url !== 'https://embedding.fixture.invalid/v1/embeddings') throw new Error('scientific_public_pipeline_embedding_route_denied');
      init.signal?.throwIfAborted();
      const requestJson = typeof init.body === 'string' ? init.body : '';
      const payload = z.object({model: z.literal('sha256-vector4/1'), input: z.array(z.string()), encoding_format: z.literal('float')})
        .strict().parse(JSON.parse(requestJson));
      const clock = performance.now(), paperId = paperScope.getStore() ?? null;
      const blocked = input.phase === 'initial' && input.scenario === 'embedding-failure-recovery' && paperId === input.failureTargetPaperId;
      const status = blocked ? 422 : 200;
      const responseJson = JSON.stringify(blocked ? {error: {code: 'controlled_public_pipeline_embedding_failure'}} :
        {data: payload.input.map((text, index) => ({index, embedding: localVector(text)}))});
      embeddingCalls.push({sequence: embeddingCalls.length + 1, paperId, requestJson, requestHash: digest(requestJson),
        responseJson, responseHash: digest(responseJson), status, elapsedMs: Math.max(0, performance.now() - clock)});
      return new Response(responseJson, {status, headers: {'content-type': 'application/json'}});
    }), {secrets: {get: async () => 'offline-evaluation-only', set: async () => {}, clear() {}}, logger});
    if (input.phase === 'initial') await embeddings.saveConfig({id: 'controlled-public-pipeline', name: 'Controlled local transport',
      baseUrl: 'https://embedding.fixture.invalid/v1', model: 'sha256-vector4/1', dimensions: 4, apiKey: 'offline-evaluation-only', enabled: true});
    const scientific = new ScientificLibraryIndexService(repo, embeddings, libraryRoot);
    documents = new ResearchDocumentService(repo, {
      inspectDocumentMetadata: async request => (await inspectDocumentMetadata(request)).metadata,
      normalizeBibliography: async request => z.array(researchBibliographyEntrySchema)
        .parse((await normalizeResearchBibliography(request)).entries),
      defaultParseOptions: () => ({tier: 'compact', device: 'cpu', pageRange: ''}),
      // Controlled offline adapter; production uses the supervised Toolchain methods.
      collectDocumentPublication: async request => {
        const {projectRoot, parseOutputDir, outputDir, parseReceipt, expectedSourceHash, requestId, signal} = request;
        const input = {projectRoot, parseOutputDir, outputDir, parseReceipt, expectedSourceHash, requestId};
        return readDocumentPublication(outputDir, await collectDocumentPublication({...input, signal}), input, signal);
      },
      parseDocumentReceipt: async request => {
        const sourceHash = digest(readFileSync(request.sourcePath)), pin = input.selected.find(pin => pin.sha256 === sourceHash);
        if (!pin) throw new Error('scientific_public_pipeline_parser_source_unselected');
        const clock = performance.now(), resultPath = `parser-results/${pin.paperId}.json`;
        try {
          const result = await parseResearchDocument({...request, modelFiles: null, modelManifest: modelPackManifest('compact')});
          const bytes = JSON.stringify(result);
          writeFileSync(join(phaseRoot, resultPath), bytes, {flag: 'wx', mode: 0o600});
          parserCalls.push({paperId: pin.paperId, sourceHash, options: request.options, status: 'ready', resultPath,
            resultHash: digest(bytes), failureCode: null, elapsedMs: performance.now() - clock});
          return await createDocumentResultReceipt(request.outputDir, result, request.signal ?? new AbortController().signal);
        } catch (error) {
          parserCalls.push({paperId: pin.paperId, sourceHash, options: request.options, status: 'failed', resultPath: null,
            resultHash: null, failureCode: failureCode(error), elapsedMs: performance.now() - clock});
          throw error;
        }
      }
    }, libraryRoot, null, null, scientific);
    const documentService = documents;
    const findDocument = (paperId: string): string | null => {
      const pin = input.selected.find(pin => pin.paperId === paperId)!;
      const rows = db.prepare('SELECT id FROM research_documents WHERE source_hash=? ORDER BY id').all(pin.sha256) as Array<{id: string}>;
      if (rows.length > 1) throw new Error('scientific_public_pipeline_document_ambiguous');
      return rows[0]?.id ?? null;
    };
    const recovery = {documents: input.phase === 'restart' ? repo.documents.recover() : [], scientific: input.phase === 'restart' ? scientific.recover() : []};
    if (input.phase === 'initial') for (const pin of input.selected) {
      let documentId: string;
      try {
        const document = await record('documents.import', pin.paperId, async () => await documentService.import({
          target: 'new-item', sourcePath: join(input.sourceRoot, pin.path), title: `QASPER ${pin.paperId}`,
          citationKey: `qasper${pin.paperId.replaceAll('.', '')}`, projectId: project.id, metadataMode: 'provided'
        }));
        documentId = document.id;
      } catch {continue;}
      const parsed = await record('documents.parseForBatch', pin.paperId,
        async () => await documentService.parseForBatch(documentId, new AbortController().signal, () => {}), {documentId});
      if (parsed.status !== 'ready') {
        const action = actions.at(-1)!;
        action.status = 'failed'; action.failureCode = parsed.error ?? 'scientific_public_pipeline_parse_failed';
      }
    }
    const wiki = new ResearchLiteratureAcquisitionWiki(repo.wiki, repo.paperCards);
    if (input.phase === 'restart' && input.scenario === 'embedding-failure-recovery') {
      for (const pin of input.selected) {
        const documentId = findDocument(pin.paperId);
        if (!documentId) continue;
        const parseId = repo.documents.get(documentId).currentParseId, knowledgeId = parseId ? `document:${parseId}` : null;
        const job = knowledgeId ? repo.knowledgeJobs.get(knowledgeId) : null;
        if (job && ['failed', 'blocked'].includes(job.status)) await record('knowledgeJobs.retry', pin.paperId, async () => {
          repository.knowledgeJobs.retry(job.documentId, job.generation);
        }, {knowledgeId: job.documentId, generation: job.generation, beforeStatus: job.status});
      }
    }
    repo.knowledgeJobs.start(async (knowledgeId, signal, current) => {
      const document = repository.documents.getForParse(knowledgeId.slice('document:'.length));
      const paperId = input.selected.find(pin => pin.sha256 === document.sourceHash)?.paperId;
      if (!paperId) throw new Error('scientific_public_pipeline_index_source_unselected');
      return await paperScope.run(paperId, async () => await record('scientific.rebuild', paperId,
        async () => await scientific.rebuild(knowledgeId, signal, current), {documentId: document.id, knowledgeId}));
    });
    await repo.knowledgeJobs.idle();
    repo.wiki.start();
    repo.paperCards.start(async (_title, blocks, signal) => {
      signal.throwIfAborted();
      const first = blocks[0], documentId = first?.source.documentId;
      const pin = documentId ? input.selected.find(pin => findDocument(pin.paperId) === documentId) : null;
      if (!first || !pin || !documentId || !repository.scientificIndex.active(null, documentId)
        || repository.knowledgeJobs.get(first.source.knowledgeDocumentId)?.status !== 'ready') {
        throw new Error('scientific_public_pipeline_card_index_not_ready');
      }
      const clock = performance.now();
      // The fallback is an original quotation in a template slot, not an
      // assertion that the paragraph scientifically belongs to that role.
      const result = {sections: paperCardRoles.map(role => {
        const block = blocks.find(block => block.source.semanticRole === role) ?? first;
        return {role, body: block.text.slice(0, 900), chunkIds: [block.source.chunkId]};
      })};
      const requestJson = JSON.stringify(blocks), responseJson = JSON.stringify(result);
      cardCalls.push({paperId: pin.paperId, documentId, requestJson, requestHash: digest(requestJson),
        responseJson, responseHash: digest(responseJson), elapsedMs: Math.max(0, performance.now() - clock)});
      return result;
    }, {pollMs: 5000, versions: () => ({extractorVersion: 'controlled-source-copy/1',
      promptVersion: 'source-copy-without-model/1', modelRevision: null, outputSchemaVersion: 1})});
    await repo.paperCards.idle(); await repo.wiki.idle();
    for (const pin of input.selected) {
      const documentId = findDocument(pin.paperId);
      if (!documentId || !repo.scientificIndex.active(null, documentId)) continue;
      const source = wiki.ensureSource(project.id, documentId);
      await repo.paperCards.idle(); await repo.wiki.idle();
      if (!source.pageId || !wiki.readSource(project.id, documentId).ready) continue;
      const current = repo.wiki.read(project.id, source.pageId);
      if (current.current?.sections.some(section => section.id === 'pipeline:source-copy')) continue;
      const ref = current.current?.sections.flatMap(section => section.paperSources ?? [])[0];
      if (!ref) continue;
      await record('evidence.capture+wiki.save.source-copy', pin.paperId, async () => {
        const evidence = repository.evidence.capture({projectId: project.id, chunkId: ref.chunkId});
        repository.wiki.save({projectId: project.id, pageId: source.pageId!, expectedRevision: current.page.revision,
          expectedBasisDigest: current.basisDigest, section: {id: 'pipeline:source-copy', title: 'Original source copy · unreviewed',
            body: evidence.excerpt.slice(0, 900), evidenceIds: [], paperSources: [ref], claimIds: [], links: []}}, 'assistant');
      });
    }
    // Evidence capture queues the source-page outbox transactionally. Wake it
    // explicitly before compiling the Topic or recording ready startup state.
    repo.wiki.wake();
    await repo.wiki.idle();
    const documentIds = input.selected.flatMap(pin => findDocument(pin.paperId) ?? []);
    // A normal successful restart observes the existing Topic. Only the
    // predeclared failure-recovery scenario needs a new coverage compilation.
    if (input.phase === 'initial' || input.scenario === 'embedding-failure-recovery'
      && !wiki.readBatch(project.id, input.runId)?.coverage.complete) {
      await record('wiki.reconcileBatch', null, async () => {wiki.reconcileBatch({projectId: project.id, batchId: input.runId,
        title: 'Locked QASPER originals · source-copy comparison · unreviewed', total: input.limit, readyDocumentIds: documentIds});});
    }
    await repo.paperCards.idle(); await repo.wiki.idle();
    const rows: SourceRow[] = input.selected.map(pin => {
      const documentId = findDocument(pin.paperId), document = documentId ? repository.documents.get(documentId) : null;
      const data = document?.currentParseId ? repository.documents.parsed(document.id, document.currentParseId).data : null;
      const generation = document ? repository.scientificIndex.active(null, document.id) : null;
      if (generation) repository.scientificIndex.verify(generation.id);
      return {paperId: pin.paperId, documentId, status: document?.status ?? 'import-failed',
        error: document?.error ?? (document ? null : 'scientific_public_pipeline_import_failed'),
        parseId: document?.currentParseId ?? null, sourceHash: pin.sha256, irHash: data?.paperIR?.sha256 ?? null,
        indexGeneration: generation?.id ?? null, indexStatus: document?.currentParseId
          ? repository.knowledgeJobs.get(`document:${document.currentParseId}`)?.status ?? null : null,
        wiki: document ? wiki.readSource(project.id, document.id) : null};
    });
    verifySources(input);
    const snapshotPath = join(phaseRoot, 'research.sqlite');
    if (existsSync(snapshotPath)) throw new Error('scientific_public_pipeline_snapshot_exists');
    await db.backup(snapshotPath);
    const snapshot = readFileSync(snapshotPath);
    return {schemaVersion: 1, kind: 'scientific-public-pipeline-phase', request: input,
      process: {pid: process.pid, instanceId: randomUUID(), node: process.version, modules: process.versions.modules,
        arch: process.arch, electron: process.versions.electron ?? null},
      projectId: project.id, rows, actions, embeddingCalls, cardCalls, parserCalls, processingEventsJson, networkAttempts, recovery,
      topic: wiki.readBatch(project.id, input.runId), database: {path: `${input.phase}/research.sqlite`, sha256: digest(snapshot), bytes: snapshot.length},
      libraryFiles: inventory(libraryRoot), elapsedMs: Math.max(0, performance.now() - started),
      scientificBaselineReady: false, releaseEligible: false, scientificQualityMeasured: false};
  } finally {
    try {
      await repo?.knowledgeJobs.shutdown(); await repo?.paperCards.shutdown(); await repo?.wiki.shutdown();
      await documents?.shutdown(); await embeddings?.shutdown();
    } finally {
      try {openedDb?.close();}
      finally {
        try {openedAgentDb?.close();}
        finally {globalThis.fetch = originalFetch; net.Socket.prototype.connect = originalConnect;}
      }
    }
  }
}

async function main(args: string[]): Promise<void> {
  if (args.length !== 2 || args[0] !== '--request') throw new Error('scientific_public_pipeline_argument_invalid');
  const path = resolve(args[1]!), input: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const result = await executePublicScientificPipelinePhase(input);
  const request = requestSchema.parse(input);
  writeFileSync(join(request.scenarioRoot, request.phase, 'observation.json'), JSON.stringify(result, null, 2) + '\n', {flag: 'wx', mode: 0o600});
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {console.error(failureCode(error)); process.exitCode = 1;});
}
