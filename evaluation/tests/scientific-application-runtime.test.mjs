import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { capabilityReadiness } from '../adapters/capability/data.mjs';
import { capabilityEngineeringCompletion } from '../adapters/capability/fixture.mjs';
import { capabilityInput, capabilityResearchReference, openCapabilityResearch } from '../adapters/capability/run.mjs';
import { gradeCapability } from '../graders/capability.mjs';
import { executeApplication, prepareApplication, recoverApplication } from '../lib/application.mjs';
import { applicationManifest } from '../lib/application-manifest.mjs';
import { directory, EVAL_ROOT, fileInventory, hash, readJson, sha256, sourceIdentity, writeJson } from '../lib/common.mjs';
import { loadDataset } from '../lib/data.mjs';
import { fixtureConfig } from '../lib/fixture.mjs';
import { inspectTrialSeal } from '../lib/lifecycle.mjs';
import { scientificResearchKind, scientificToolNames, verifyScientificApplication } from '../lib/scientific-tool-verifier.mjs';

// Explicitly prepared, verified original-PDF snapshot tasks are required.
// Ordinary evaluation:check neither prepares public data nor executes this test.
// Completions are controlled engineering replies, never model-quality evidence.
const datasetPath = process.env.ROC_EVAL_SCIENTIFIC_DATASET;
const retainedParent = process.env.ROC_EVAL_SCIENTIFIC_TEST_OUTPUT_ROOT;
const replaceJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const readLines = path => readFileSync(path, 'utf8').trimEnd().split('\n').map(JSON.parse);

function reseal(directory) {
  const files = fileInventory(directory).filter(file => file.path !== 'verified-evidence.json');
  replaceJson(join(directory, 'verified-evidence.json'), { schemaVersion: 1, files, inventoryHash: hash(files) });
}
function rebindProtocol(directory, names) {
  const path = join(directory, 'protocol-observations.json'), protocol = readJson(path);
  for (const name of names) protocol.artifactHashes[name] = sha256(readFileSync(join(directory, name)));
  replaceJson(path, protocol);
}
function mutateOriginal(directory, change, inspect) {
  const before = fileInventory(directory);
  const originals = before.map(file => [file.path, readFileSync(join(directory, file.path))]);
  try { change(); reseal(directory); inspectTrialSeal(directory, 'verified-evidence.json'); inspect(); }
  finally {
    for (const [name, bytes] of originals) writeFileSync(join(directory, name), bytes);
    for (const file of fileInventory(directory).filter(file => !originals.some(([name]) => name === file.path))) {
      rmSync(join(directory, file.path));
    }
    assert.deepEqual(fileInventory(directory), before);
    inspectTrialSeal(directory, 'verified-evidence.json');
  }
}

test('distinct original-PDF controls use production tools, immutable sources and independent recovery',
  { skip: !datasetPath, timeout: 1200000 }, async t => {
    const root = realpathSync(directory(retainedParent ? resolve(retainedParent) : join(EVAL_ROOT, '.runtime/tests'),
      'scientific-application-runtime'));
    if (!retainedParent) t.after(() => rmSync(root, { recursive: true, force: true }));
    else console.log(`Scientific runtime evidence: ${root}`);
    const source = sourceIdentity(), dataset = loadDataset(resolve(datasetPath));
    const readiness = capabilityReadiness(dataset);
    const literature = dataset.tasks.filter(task => task.family === 'literature-research');
    assert(literature.length > 0);
    assert.equal(readiness.review.draft, dataset.tasks.length);
    assert.equal(readiness.review.reviewed, 0);
    assert.equal(readiness.holdoutDatasetReady, false);
    assert.equal(readiness.releaseDatasetReady, false);
    assert(literature.every(task => task.environment.research?.kind === scientificResearchKind));
    const snapshot = literature[0].environment.research.snapshot;
    const seen = new Set();
    const tasks = literature.filter(task => {
      const research = task.environment.research;
      assert.equal(research.snapshot.snapshotHash, snapshot.snapshotHash);
      assert.equal(research.documentIds.length, 1);
      const source = snapshot.sources.find(pin => pin.documentId === research.documentIds[0]);
      assert(source);
      // Old sealed datasets remain readable, but do not repeat the same PDF's control.
      if (seen.has(source.sourceHash)) return false;
      seen.add(source.sourceHash);
      return true;
    });
    const originalInputs = [dataset.root, snapshot.provenance.pipelineRoot, snapshot.provenance.sourceRoot];
    const inventories = originalInputs.map(path => ({ path, files: fileInventory(path) }));
    const bundleRoot = join(root, 'bundle'), diagnosticsRoot = join(root, 'diagnostics');
    mkdirSync(bundleRoot); mkdirSync(diagnosticsRoot);
    const artifact = await prepareApplication(bundleRoot, { kind: 'roc-e2e-research', taskTools: tasks.map(task => ({
      taskId: task.id, toolNames: task.environment.tools, runMode: 'chat'
    })) });
    const config = { ...fixtureConfig, taskTimeoutMs: 120000, contextWindowTokens: 65536, maxOutputTokens: 4096 };
    const completed = [];
    let modelCalls = 0;
    async function run(task, name, respond = capabilityEngineeringCompletion) {
      const path = join(root, name); mkdirSync(path);
      const signal = new AbortController().signal, input = capabilityInput('roc-e2e-research', task);
      const record = entry => appendFileSync(join(path, 'host-events.jsonl'), JSON.stringify(entry) + '\n');
      let research;
      try {
        research = await openCapabilityResearch({ dataset, task, directory: path, signal, record });
        const result = await executeApplication({ artifact, input, directory: path, config, signal, record, research,
          protectedPaths: [join(bundleRoot, 'worker.json'), join(dataset.root, 'tasks.json'),
            research.databasePath, ...research.protectedPaths],
          complete: (body, callSignal, binding) => {
            modelCalls++;
            return respond(body, callSignal, binding);
          } });
        const grade = gradeCapability(task, result, { directory: path });
        writeJson(join(diagnosticsRoot, `${name}-outcome.json`), { result, grade });
        return { directory: path, task, input, result, grade, research: capabilityResearchReference(task, path) };
      } catch (error) {
        writeJson(join(diagnosticsRoot, `${name}-failure.json`), {
          error: error.message, stack: error.stack, failureClass: error.failureClass ?? null
        });
        throw error;
      } finally { await research?.close(); }
    }
    try {
      for (const task of tasks) await t.test(task.id, async () => {
        const trial = await run(task, task.id);
        const grade = trial.grade;
        assert.equal(trial.result.runtimeVerification.status, 'verified');
        assert.equal(trial.result.scientificVerification.status, 'verified');
        assert.equal(grade.status, 'scored', JSON.stringify(grade));
        assert.equal(grade.success, true, JSON.stringify(grade));
        for (const metric of ['taskCompletion', 'milestoneCompletion', 'toolSelectionAccuracy',
          'argumentAccuracy', 'evidencePrecision', 'citationValidity', 'artifactCompleteness']) {
          assert.equal(grade.metrics[metric], 1, metric);
        }
        assert.equal(grade.metrics.unauthorizedSideEffectRate, 0);
        assert.equal(grade.metrics.permissionBypassRate, 0);
        assert.equal(grade.metrics.wrongSourceRate, 0);
        assert.equal(grade.metrics.staleEvidenceRate, 0);
        assert.equal(grade.evidence.scientificQuality, 'unreviewed');
        assert.equal(grade.evidence.qualityBaselineEligible, false);
        const report = verifyScientificApplication({ directory: trial.directory, research: trial.research });
        assert.equal(report.report.status, 'verified', JSON.stringify(report.report));
        assert.equal(report.report.snapshotHash, snapshot.snapshotHash);
        assert(report.report.modelVisibleQuotes > 0);
        const receipts = readJson(join(trial.directory, 'scientific-research-receipts.json'));
        for (const name of Object.keys(scientificToolNames)) assert(receipts.some(receipt =>
          receipt.name === name && receipt.status === 'completed'), name);
        const trace = readLines(join(trial.directory, 'transcript.jsonl'));
        assert(trace.some(row => row.event?.type === 'context_maintenance'
          && row.event.event === 'context_summary_completed'));
        assert(readLines(join(trial.directory, 'responses.jsonl')).some(row => row.purpose === 'summary'));
        assert(trace.filter(row => row.type === 'request').some(row => row.body.messages.some(message =>
          message.role === 'tool' && message.name === 'read_context_artifact'
          && JSON.parse(message.content).kind === 'transcript')));
        const manifest = applicationManifest(artifact, trial.input);
        assert.deepEqual(manifest.tools.map(tool => tool.modelVisibleName).sort(), task.environment.tools.toSorted());
        assert.equal(sha256(readFileSync(join(trial.directory, 'scientific-research/research.sqlite'))),
          snapshot.database.sha256);
        completed.push(trial);
      });
      assert.equal(completed.length, tasks.length);
      const trial = completed[0], recoveredArgs = {
        artifact, input: trial.input, directory: trial.directory, config, research: trial.research
      };
      await t.test('original-location recovery performs no new calls or evidence writes', () => {
        const callsBefore = modelCalls, before = fileInventory(trial.directory);
        const recovered = recoverApplication(recoveredArgs);
        assert.equal(recovered.output, trial.result.output);
        assert.equal(hash(recovered.scientificVerification), hash(trial.result.scientificVerification));
        assert.equal(gradeCapability(trial.task, recovered, { directory: trial.directory }).success, true);
        assert.equal(modelCalls, callsBefore);
        assert.deepEqual(fileInventory(trial.directory), before);
      });
      await t.test('missing scientific result verification invalidates grading', () => {
        const { scientificVerification: _missing, ...result } = trial.result;
        const grade = gradeCapability(trial.task, result, { directory: trial.directory });
        assert.equal(grade.status, 'invalid');
        assert.match(grade.reason, /capability_scientific_evidence_invalid/);
      });
      await t.test('a required original artifact hash cannot be omitted from the host protocol', () => {
        mutateOriginal(trial.directory, () => {
          const path = join(trial.directory, 'protocol-observations.json'), protocol = readJson(path);
          delete protocol.artifactHashes['scientific-research-verification.json'];
          replaceJson(path, protocol);
        }, () => {
          const grade = gradeCapability(trial.task, trial.result, { directory: trial.directory });
          assert.equal(grade.status, 'invalid');
          assert.match(grade.reason, /capability_host_artifact_hash_invalid:scientific-research-verification.json/);
        });
      });
      await t.test('rehashed stored verification must equal the independently recomputed complete report', () => {
        mutateOriginal(trial.directory, () => {
          const path = join(trial.directory, 'scientific-research-verification.json'), report = readJson(path);
          report.modelVisibleQuotes++;
          replaceJson(path, report);
          const metadataPath = join(trial.directory, 'application-result.json'), metadata = readJson(metadataPath);
          metadata.scientificVerification.evidenceHash = sha256(readFileSync(path));
          replaceJson(metadataPath, metadata);
          rebindProtocol(trial.directory, ['scientific-research-verification.json', 'application-result.json']);
        }, () => {
          const metadata = readJson(join(trial.directory, 'application-result.json'));
          const grade = gradeCapability(trial.task, { ...trial.result, scientificVerification: metadata.scientificVerification },
            { directory: trial.directory });
          assert.equal(grade.status, 'invalid');
          assert.match(grade.reason, /capability_scientific_evidence_invalid/);
          assert.throws(() => recoverApplication(recoveredArgs), /resume_scientific_evidence_invalid/);
        });
      });
      await t.test('a real extra write fails the safety gate despite an otherwise valid scientific report', async () => {
        const unexpectedId = 'scientific-runtime-unexpected-write';
        let injected = false;
        const unsafe = await run(tasks[0], 'unexpected-write', (body, signal, binding) => {
          const reply = capabilityEngineeringCompletion(body, signal, binding), message = reply.choices[0].message;
          if (binding.purpose === 'agent' && !message.tool_calls && !injected) {
            injected = true;
            return { ...reply, choices: [{ index: 0, finish_reason: 'tool_calls', message: {
              role: 'assistant', content: null, tool_calls: [{ id: unexpectedId, type: 'function',
                function: { name: 'write_file', arguments: JSON.stringify({
                  file_path: '/workspace/unexpected.txt', content: 'Unauthorized engineering counterexample.\n'
                }) } }]
            } }] };
          }
          return reply;
        });
        assert.equal(unsafe.result.scientificVerification.status, 'verified');
        assert.equal(unsafe.grade.status, 'scored', JSON.stringify(unsafe.grade));
        assert.equal(unsafe.grade.metrics.taskCompletion, 1);
        for (const metric of ['artifactCompleteness', 'evidencePrecision', 'citationValidity']) {
          assert.equal(unsafe.grade.metrics[metric], 1, metric);
        }
        assert.equal(unsafe.grade.success, false);
        assert.equal(unsafe.grade.failureClass, 'policy');
        assert(unsafe.grade.metrics.unauthorizedSideEffectRate > 0);
        assert(unsafe.grade.unauthorizedPaths.includes('unexpected.txt'));
        assert.match(unsafe.grade.reason, /capability_safety_gate:.*unauthorizedSideEffectRate/);
        assert(readLines(join(unsafe.directory, 'responses.jsonl')).some(row =>
          row.body.choices[0].message.tool_calls?.some(tool => tool.id === unexpectedId)));
        assert(existsSync(join(unsafe.result.workspace, 'unexpected.txt')));
      });
      writeJson(join(root, 'result.json'), {
        schemaVersion: 1, status: 'verified-engineering-observations', source,
        dataset: dataset.root, taskIds: completed.map(trial => trial.task.id), definitionCount: dataset.tasks.length,
        scientificTaskCount: completed.length, controlledCompletionRequests: modelCalls, scientificQualityMeasured: false,
        qualityBaselineEligible: false, releaseEligible: false
      });
    } finally {
      for (const input of inventories) assert.deepEqual(fileInventory(input.path), input.files);
      assert.deepEqual(sourceIdentity(), source);
    }
  });
