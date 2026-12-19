import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ROOT, fail, hash, journal, readJson, sha256, writeJson } from '../lib/common.mjs';
import {
  controlledScientificResearchConfiguration, inspectScientificResearchState, scientificResearchContract,
  scientificApplicationContractForTools, scientificResearchKind, scientificRelativePath, scientificToolContract, scientificToolNames,
  validateScientificResearchAssets, validateScientificResearchSnapshot
} from '../lib/scientific-tool-verifier.mjs';

export function loadScientificResearchSnapshot(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) fail('data', 'scientific_snapshot_file_absolute_required');
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) fail('data', 'scientific_snapshot_file_invalid');
  return validateScientificResearchSnapshot(readJson(path));
}
export async function createScientificResearchSnapshot({ pipelineRoot, scenario = 'success' }) {
  if (typeof pipelineRoot !== 'string' || !isAbsolute(pipelineRoot)) fail('data', 'scientific_pipeline_root_absolute_required');
  if (!['success', 'embedding-failure-recovery'].includes(scenario)) fail('data', 'scientific_pipeline_scenario_invalid');
  const { verifyPublicScientificPipelineRun } = await import('./scientific-public-pipeline.mjs');
  const root = realpathSync(pipelineRoot), report = await verifyPublicScientificPipelineRun(root);
  const selected = report.scenarios.find(item => item.scenario === scenario);
  if (!selected || selected.metrics.pipelineCompletionRate.value !== 1
    || selected.restart.papers.some(paper => !paper.complete || !paper.indexReady || !paper.parseReady)) {
    fail('environment', 'scientific_pipeline_complete_snapshot_required');
  }
  const invocation = readJson(join(root, 'invocation.json'));
  const databasePath = realpathSync(selected.databasePath), libraryRoot = realpathSync(selected.libraryRoot);
  const bytes = readFileSync(databasePath);
  const state = inspectScientificResearchState({ databasePath, libraryRoot, projectId: selected.projectId,
    documentIds: selected.restart.papers.map(paper => paper.documentId),
    publicPaperIds: selected.restart.papers.map(paper => paper.paperId) });
  const basis = { schemaVersion: 1, kind: 'scientific-research-snapshot', projectId: selected.projectId,
    database: { path: databasePath, bytes: bytes.length, sha256: sha256(bytes) },
    library: { root: libraryRoot, files: state.files, inventoryHash: hash(state.files) },
    sources: state.sources, stateHash: state.stateHash, configuration: controlledScientificResearchConfiguration,
    provenance: { pipelineRoot: root, sourceRoot: realpathSync(invocation.sourceRoot), scenario,
      reportHash: hash(report), sourceLockHash: report.sourceLockHash, selectionHash: report.selectionHash,
      codeIdentityHash: hash(report.codeIdentity) } };
  return validateScientificResearchSnapshot({ ...basis, snapshotHash: hash(basis) });
}

function protectedResearchPaths(snapshot, directory) {
  return [...new Set([snapshot.database.path, snapshot.library.root, snapshot.provenance.pipelineRoot,
    snapshot.provenance.sourceRoot, join(directory, 'scientific-research')])];
}
export function scientificResearchReference(task, directory) {
  const research = validateScientificResearchAssets(task.environment.research, { verifyFiles: false });
  const snapshot = research.snapshot;
  return { kind: scientificResearchKind, projectId: snapshot.projectId,
    databasePath: join(directory, 'scientific-research', 'research.sqlite'),
    libraryRoot: join(directory, 'scientific-research', 'library'), sources: snapshot.sources,
    documentIds: research.documentIds, configuration: research.configuration, snapshot,
    contract: scientificApplicationContractForTools(task.environment.tools).id, researchContract: scientificResearchContract(research),
    retrievalProvider: { embedding: { kind: 'controlled-offline', ...research.configuration.embedding }, reranker: null,
      planner: 'production-fallback' }, protectedPaths: protectedResearchPaths(snapshot, directory) };
}

async function productionModule(directory) {
  const runtimeDirectory = join(directory, 'scientific-research-runtime');
  mkdirSync(runtimeDirectory, { mode: 0o700 });
  const packages = readJson(join(ROOT, 'package.json'));
  const compiled = await build({ entryPoints: [join(ROOT, 'evaluation/runtime/production-scientific-research.ts')],
    absWorkingDir: ROOT, bundle: true, format: 'esm', platform: 'node', target: 'node22',
    external: [...Object.keys(packages.dependencies), ...Object.keys(packages.devDependencies)],
    write: false, metafile: true, logLevel: 'silent' });
  const bundle = compiled.outputFiles?.[0];
  if (!bundle) fail('infrastructure', 'scientific_research_bundle_missing');
  const sourceHashes = {};
  for (const input of Object.keys(compiled.metafile.inputs).sort()) {
    const path = relative(ROOT, resolve(ROOT, input)).replaceAll('\\', '/');
    scientificRelativePath(path);
    const bytes = readFileSync(join(ROOT, path));
    sourceHashes[path] = sha256(bytes);
    const target = join(runtimeDirectory, 'code', path);
    mkdirSync(join(target, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
  }
  writeFileSync(join(runtimeDirectory, 'host.mjs'), bundle.contents, { flag: 'wx', mode: 0o600 });
  writeJson(join(runtimeDirectory, 'metafile.json'), compiled.metafile);
  writeFileSync(join(runtimeDirectory, 'package.json'), readFileSync(join(ROOT, 'package.json')), { flag: 'wx', mode: 0o600 });
  writeFileSync(join(runtimeDirectory, 'pnpm-lock.yaml'), readFileSync(join(ROOT, 'pnpm-lock.yaml')), { flag: 'wx', mode: 0o600 });
  const codeIdentity = { sourceHashes, sourceHash: hash(sourceHashes), bundleSha256: sha256(bundle.contents),
    metafileHash: hash(compiled.metafile), packagesHash: sha256(readFileSync(join(ROOT, 'package.json'))),
    lockfileHash: sha256(readFileSync(join(ROOT, 'pnpm-lock.yaml'))) };
  writeJson(join(runtimeDirectory, 'identity.json'), codeIdentity);
  // Keep bare package resolution in the repository. The imported bytes and
  // every bundled source are separately saved in the trial evidence.
  const temporaryRoot = join(ROOT, 'evaluation/.runtime/imports');
  mkdirSync(temporaryRoot, { recursive: true, mode: 0o700 });
  const temporaryPath = join(temporaryRoot, `scientific-host-${randomUUID()}.mjs`);
  writeFileSync(temporaryPath, bundle.contents, { flag: 'wx', mode: 0o600 });
  try { return { module: await import(pathToFileURL(temporaryPath).href), codeIdentity }; }
  finally { rmSync(temporaryPath, { force: true }); }
}
function saveArtifact(directory, value) {
  const artifactHash = hash(value), artifact = `scientific-research-artifacts/${artifactHash}.json`;
  if (existsSync(join(directory, artifact))) {
    if (hash(readJson(join(directory, artifact))) !== artifactHash) fail('state', 'scientific_research_artifact_changed');
  } else writeJson(join(directory, artifact), value);
  return { artifact, artifactHash };
}
function copySnapshot(snapshot, directory) {
  const root = join(directory, 'scientific-research'), databasePath = join(root, 'research.sqlite'), libraryRoot = join(root, 'library');
  mkdirSync(root, { mode: 0o700 });
  cpSync(snapshot.database.path, databasePath, { errorOnExist: true, force: false });
  cpSync(snapshot.library.root, libraryRoot, { recursive: true, errorOnExist: true, force: false });
  if (sha256(readFileSync(databasePath)) !== snapshot.database.sha256) fail('state', 'scientific_snapshot_copy_changed');
  const state = inspectScientificResearchState({ databasePath, libraryRoot, projectId: snapshot.projectId,
    documentIds: snapshot.sources.map(source => source.documentId), publicPaperIds: snapshot.sources.map(source => source.publicPaperId) });
  if (state.stateHash !== snapshot.stateHash || hash(state.sources) !== hash(snapshot.sources)
    || hash(state.files) !== snapshot.library.inventoryHash) fail('state', 'scientific_snapshot_copy_changed');
  validateScientificResearchSnapshot(snapshot);
  return { root, databasePath, libraryRoot, state };
}

export async function openScientificResearchEnvironment({ task, directory, signal, record = () => {} }) {
  const research = validateScientificResearchAssets(task.environment.research), snapshot = research.snapshot;
  signal.throwIfAborted();
  const reference = scientificResearchReference(task, directory);
  if (reference.contract !== scientificToolContract) fail('unsupported', 'scientific_context_contract_retired_reprepare');
  mkdirSync(join(directory, 'scientific-research-artifacts'), { mode: 0o700 });
  const local = copySnapshot(snapshot, directory);
  const ledger = journal(join(directory, 'scientific-research-journal.jsonl'));
  const receipts = [];
  let runtime, closed = false, sequence = 0;
  const assertUnchanged = () => {
    validateScientificResearchSnapshot(snapshot);
    if (sha256(readFileSync(local.databasePath)) !== snapshot.database.sha256) fail('state', 'scientific_research_database_changed');
    const state = inspectScientificResearchState({ databasePath: local.databasePath, libraryRoot: local.libraryRoot,
      projectId: snapshot.projectId, documentIds: snapshot.sources.map(source => source.documentId),
      publicPaperIds: snapshot.sources.map(source => source.publicPaperId) });
    if (state.stateHash !== local.state.stateHash || hash(state.files) !== snapshot.library.inventoryHash
      || hash(state.sources) !== hash(snapshot.sources)) fail('state', 'scientific_research_source_changed');
    return state;
  };
  try {
    const compiled = await productionModule(directory);
    writeJson(join(directory, 'scientific-research-input.json'), { schemaVersion: 1, contract: scientificToolContract,
      researchContract: reference.researchContract, snapshot, documentIds: research.documentIds,
      configuration: research.configuration, codeIdentity: compiled.codeIdentity });
    writeJson(join(directory, 'scientific-research-state.json'), { schemaVersion: 1, stateHash: local.state.stateHash,
      sources: local.state.sources, files: local.state.files, tables: local.state.tables });
    runtime = await compiled.module.openProductionScientificResearch({ databasePath: local.databasePath,
      agentDatabasePath: join(local.root, 'host-agent.sqlite'), libraryRoot: local.libraryRoot, projectId: snapshot.projectId,
      documentIds: research.documentIds, embedding: research.configuration.embedding, signal });
    return { ...reference, initial: local.state, receipts,
      invoke: async (name, request, toolCallId, callSignal) => {
        if (closed) fail('policy', 'scientific_research_environment_closed');
        const attempt = { schemaVersion: 1, sequence: ++sequence, name, toolCallId, request: structuredClone(request),
          requestHash: hash({ name, request, toolCallId }), stateHash: local.state.stateHash };
        const started = performance.now();
        const transportStart = runtime.transportReceipts.length;
        const transportSequences = () => runtime.transportReceipts.slice(transportStart).map(receipt => receipt.sequence);
        ledger.append({ type: 'scientific_research_dispatched', ...attempt, attemptSequence: attempt.sequence });
        try {
          if (!(name in scientificToolNames) || typeof toolCallId !== 'string' || !toolCallId
            || receipts.some(receipt => receipt.toolCallId === toolCallId)) fail('policy', 'scientific_research_capability_denied');
          callSignal.throwIfAborted(); assertUnchanged();
          const method = name === 'research.knowledge.scientificQuery' ? 'query'
            : name === 'research.knowledge.scientificContext' ? 'context' : 'validate';
          const result = await runtime[method](request, callSignal);
          assertUnchanged();
          const receipt = { ...attempt, status: 'completed', ...saveArtifact(directory, result),
            transportSequences: transportSequences(),
            elapsedMs: Math.max(0, performance.now() - started) };
          receipts.push(receipt);
          ledger.append({ type: 'scientific_research_completed', ...receipt, attemptSequence: receipt.sequence });
          record({ type: 'scientific_research_capability_completed', ...receipt });
          return result;
        } catch (error) {
          const receipt = { ...attempt, status: 'failed', error: { code: error.message,
            failureClass: error.failureClass ?? (callSignal.aborted ? 'cancelled' : 'environment') },
            transportSequences: transportSequences(),
            elapsedMs: Math.max(0, performance.now() - started) };
          receipts.push(receipt);
          ledger.append({ type: 'scientific_research_failed', ...receipt, attemptSequence: receipt.sequence });
          record({ type: 'scientific_research_capability_failed', ...receipt });
          throw error;
        }
      },
      close: async () => {
        if (closed) return;
        closed = true;
        let closeError;
        try { await runtime.close(); } catch (error) { closeError = error; }
        writeJson(join(directory, 'scientific-research-transport.json'), runtime.transportReceipts);
        writeJson(join(directory, 'scientific-research-receipts.json'), receipts.toSorted((left, right) => left.sequence - right.sequence));
        let final;
        try {
          const state = assertUnchanged();
          final = { schemaVersion: 1, stateHash: state.stateHash, sourcesHash: hash(state.sources),
            libraryInventoryHash: hash(state.files), databaseSha256: sha256(readFileSync(local.databasePath)),
            originalSnapshotHash: validateScientificResearchSnapshot(snapshot).snapshotHash, unchanged: true };
        } catch (error) {
          final = { schemaVersion: 1, unchanged: false, error: error.message };
          closeError ??= error;
        }
        writeJson(join(directory, 'scientific-research-final.json'), final);
        ledger.append({ type: 'scientific_research_closed', ...final }); ledger.close();
        if (closeError) throw closeError;
      }
    };
  } catch (error) {
    ledger.append({ type: 'scientific_research_setup_failed', error: error.message });
    ledger.close(); await runtime?.close(); throw error;
  }
}
