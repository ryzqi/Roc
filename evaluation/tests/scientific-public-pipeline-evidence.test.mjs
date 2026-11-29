import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import {load as loadSqliteVec} from 'sqlite-vec';
import {hash, readJson, sha256} from '../lib/common.mjs';
import {verifyPublicScientificPipelineRun} from '../adapters/scientific-public-pipeline.mjs';

const existingRun = process.env.ROC_PUBLIC_SCIENTIFIC_PIPELINE_RUN;
const putJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
function relocateCopy(source, parent) {
  const root = join(parent, 'run');
  cpSync(source, root, {recursive: true, force: false, errorOnExist: true});
  rmSync(join(root, 'seal.json'), {force: true});
  rmSync(join(root, 'report.json'), {force: true});
  const invocation = readJson(join(root, 'invocation.json'));
  for (const scenario of invocation.plan.scenarios) for (const phase of ['initial', 'restart']) {
    const scenarioRoot = join(root, 'scenarios', scenario), requestPath = join(scenarioRoot, `${phase}-request.json`);
    const request = readJson(requestPath), observationPath = join(scenarioRoot, phase, 'observation.json');
    const observation = readJson(observationPath), executionPath = join(scenarioRoot, phase, 'execution.json');
    const execution = readJson(executionPath);
    request.scenarioRoot = realpathSync(scenarioRoot);
    observation.request = structuredClone(request);
    execution.inputHash = hash(request);
    execution.argv = [join(root, 'runtime/pipeline.mjs'), '--request', requestPath];
    putJson(requestPath, request); putJson(observationPath, observation); putJson(executionPath, execution);
  }
  return root;
}
function changeObservation(root, scenario, phase, change) {
  const path = join(root, 'scenarios', scenario, phase, 'observation.json'), observation = readJson(path);
  change(observation);
  putJson(path, observation);
}
function changeDatabase(root, scenario, phase, change) {
  const path = join(root, 'scenarios', scenario, phase, 'research.sqlite'), db = new Database(path);
  try {
    loadSqliteVec(db);
    db.function('roc_payload_hash', {deterministic: true}, raw => sha256(raw));
    change(db);
  } finally {db.close();}
  const bytes = readFileSync(path);
  changeObservation(root, scenario, phase, observation => {
    observation.database.bytes = bytes.length;
    observation.database.sha256 = sha256(bytes);
  });
}

// A complete retained real run is an explicit input. Ordinary evaluation:check
// never imports/reparses the public cohort and reports this test as skipped.
test('real public PDF pipeline evidence and independent tamper checks',
  {skip: !existingRun, timeout: 600000}, async t => {
    const baseline = await verifyPublicScientificPipelineRun(existingRun);
    const success = baseline.scenarios.find(item => item.scenario === 'success');
    const recovery = baseline.scenarios.find(item => item.scenario === 'embedding-failure-recovery');
    assert.ok(success && recovery, 'Use a retained --scenario both run for this regression.');
    assert.equal(baseline.status, 'verified-engineering-observations');
    assert.equal(success.metrics.pipelineCompletionRate.value, 1);
    assert.equal(success.metrics.serviceRestart.newImports, 0);
    assert.equal(success.metrics.serviceRestart.newParserCalls, 0);
    assert.equal(success.metrics.serviceRestart.preservedReadyIdentities, baseline.selected.length);
    assert.equal(success.metrics.embeddingFailureRecovery.denominator, 0);
    assert.equal(success.metrics.embeddingFailureRecovery.value, null);
    assert.equal(recovery.metrics.embeddingFailureRecovery.denominator, 1);
    assert.equal(recovery.metrics.embeddingFailureRecovery.observedFailures, 1);
    assert.equal(recovery.metrics.embeddingFailureRecovery.recoveredFailures, 1);
    assert.equal(recovery.metrics.embeddingFailureRecovery.parseIdentityPreserved, true);
    assert.equal(recovery.restart.topic.total, baseline.selected.length);
    assert.equal(recovery.restart.topic.covered, baseline.selected.length);
    assert.equal(recovery.restart.topic.complete, true);
    assert.equal(baseline.scientificBaselineReady, false);
    assert.equal(baseline.releaseEligible, false);
    assert.equal(baseline.scientificQualityMeasured, false);
    const target = baseline.selected[0].paperId;
    const withCopy = async operation => {
      const parent = mkdtempSync(join(realpathSync(tmpdir()), 'roc-public-pipeline-evidence-'));
      try {return await operation(relocateCopy(existingRun, parent));}
      finally {rmSync(parent, {recursive: true, force: true});}
    };
    const verify = root => verifyPublicScientificPipelineRun(root, {checkReport: false});
    await t.test('the same immutable evidence remains independently readable after isolated relocation', async () => {
      await withCopy(async root => {
        const alternative = await verify(root);
        assert.equal(alternative.selectionHash, baseline.selectionHash);
        assert.equal(alternative.status, baseline.status);
        assert.equal(alternative.scientificQualityMeasured, false);
      });
    });
    await t.test('omitting a parser call cannot prove original PDF ingestion', async () => {
      await withCopy(async root => {
        changeObservation(root, 'success', 'initial', observation => {observation.parserCalls = [];});
        await assert.rejects(verify(root), /initial_parser_attempts_changed/);
      });
    });
    await t.test('rehashed substitute parser text is rejected against the actual published content', async () => {
      await withCopy(async root => {
        const phaseRoot = join(root, 'scenarios/success/initial');
        changeObservation(root, 'success', 'initial', observation => {
          const call = observation.parserCalls.find(call => call.paperId === target), path = join(phaseRoot, call.resultPath);
          const result = readJson(path);
          result.blocks[0].text = 'Invented result instead of original parser output.';
          putJson(path, result);
          call.resultHash = sha256(readFileSync(path));
        });
        await assert.rejects(verify(root), /parser_original_output_changed/);
      });
    });
    await t.test('a dimension-correct unit vector from another input is rejected', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const row = db.prepare('SELECT chunk_id FROM research_knowledge_embeddings ORDER BY chunk_id LIMIT 1').get();
          const blob = Buffer.alloc(16);
          [-.5, .5, .5, .5].forEach((value, index) => blob.writeFloatLE(value, index * 4));
          db.prepare('UPDATE research_knowledge_embeddings SET vector_blob=? WHERE chunk_id=?').run(blob, row.chunk_id);
        });
        await assert.rejects(verify(root), /controlled_vector_changed/);
      });
    });
    await t.test('self-consistent chunk hashes cannot replace actual IR object binding', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const row = db.prepare('SELECT * FROM research_scientific_chunks ORDER BY ordinal LIMIT 1').get();
          const chunk = JSON.parse(row.chunk_json);
          chunk.sourceLocator.objectId = 'unrelated-scientific-object';
          const json = JSON.stringify(chunk);
          db.prepare('UPDATE research_scientific_chunks SET chunk_json=?,chunk_hash=?,locator_json=? WHERE generation_id=? AND id=?')
            .run(json, sha256(json), JSON.stringify(chunk.sourceLocator), row.generation_id, row.id);
          const values = db.prepare('SELECT chunk_json FROM research_scientific_chunks WHERE generation_id=? ORDER BY ordinal')
            .all(row.generation_id).map(value => JSON.parse(value.chunk_json));
          db.prepare('UPDATE research_scientific_index_generations SET chunks_hash=? WHERE id=?')
            .run(sha256(JSON.stringify(values)), row.generation_id);
        });
        await assert.rejects(verify(root), /scientific_chunk_not_actual_ir/);
      });
    });
    await t.test('rehashed scientific embedding text must still use the actual IR serialization', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const row = db.prepare('SELECT * FROM research_scientific_chunks WHERE retrieval=1 ORDER BY ordinal LIMIT 1').get();
          const chunk = JSON.parse(row.chunk_json);
          chunk.embeddingText = `Invented metadata:\n${chunk.embeddingText}`;
          chunk.embeddingTextHash = sha256(chunk.embeddingText);
          const json = JSON.stringify(chunk);
          db.prepare(`UPDATE research_scientific_chunks SET chunk_json=?,chunk_hash=?,embedding_text=?,embedding_text_hash=?
            WHERE generation_id=? AND id=?`).run(json, sha256(json), chunk.embeddingText, chunk.embeddingTextHash, row.generation_id, row.id);
          const values = db.prepare('SELECT chunk_json FROM research_scientific_chunks WHERE generation_id=? ORDER BY ordinal')
            .all(row.generation_id).map(value => JSON.parse(value.chunk_json));
          db.prepare('UPDATE research_scientific_index_generations SET chunks_hash=? WHERE id=?')
            .run(sha256(JSON.stringify(values)), row.generation_id);
        });
        await assert.rejects(verify(root), /scientific_serialization_not_original/);
      });
    });
    await t.test('missing scientific FTS entries cannot claim a complete index', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const row = db.prepare('SELECT generation_id,chunk_id FROM research_scientific_fts LIMIT 1').get();
          db.prepare('DELETE FROM research_scientific_fts WHERE generation_id=? AND chunk_id=?').run(row.generation_id, row.chunk_id);
        });
        await assert.rejects(verify(root), /scientific_fts_incomplete/);
      });
    });
    await t.test('source-copy requests cannot contain text that was never offered by production', async () => {
      await withCopy(async root => {
        changeObservation(root, 'success', 'initial', observation => {
          const call = observation.cardCalls[0], offered = JSON.parse(call.requestJson);
          offered[0].text = 'Invented scientific claim.';
          call.requestJson = JSON.stringify(offered); call.requestHash = sha256(call.requestJson);
        });
        await assert.rejects(verify(root), /card_input_not_original/);
      });
    });
    await t.test('old sourced Wiki revisions remain bound to the captured original quotation', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const revisions = db.prepare(`SELECT r.* FROM research_wiki_revisions r
            JOIN research_wiki_pages p ON p.id=r.page_id
            WHERE p.kind='source' AND r.revision<p.revision ORDER BY r.revision`).all();
          const row = revisions.find(row => JSON.parse(row.snapshot_json).sections.some(section => section.id.startsWith('paper:')));
          assert.ok(row, 'The real source-copy probe must leave a prior source Wiki revision.');
          const snapshot = JSON.parse(row.snapshot_json);
          snapshot.sections.find(section => section.id.startsWith('paper:')).body = 'Invented historical scientific statement.';
          db.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=?')
            .run(JSON.stringify(snapshot), row.page_id, row.revision);
        });
        await assert.rejects(verify(root), /wiki_history_source_copy_changed/);
      });
    });
    await t.test('capture alone cannot enroll a new Evidence ID into the source-page probe', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const row = db.prepare(`SELECT r.* FROM research_wiki_revisions r
            JOIN research_wiki_pages p ON p.id=r.page_id
            WHERE p.kind='source' AND r.revision=p.revision`).get();
          const snapshot = JSON.parse(row.snapshot_json);
          const probe = snapshot.sections.find(section => section.id === 'pipeline:source-copy');
          assert.equal(probe.evidenceIds.length, 0);
          assert.equal(probe.paperSources.length, 1);
          const evidence = db.prepare('SELECT id FROM research_evidence WHERE chunk_id=?')
            .get(probe.paperSources[0].chunkId);
          assert.ok(evidence);
          probe.evidenceIds = [evidence.id];
          probe.paperSources = [];
          db.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=?')
            .run(JSON.stringify(snapshot), row.page_id, row.revision);
        });
        await assert.rejects(verify(root), /immutable_source_copy_missing/);
      });
    });
    await t.test('a selected PaperSource still requires the original immutable Evidence capture', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const jobs = db.prepare('SELECT * FROM research_wiki_jobs').all();
          db.prepare('DELETE FROM research_evidence').run();
          for (const job of jobs) db.prepare('UPDATE research_wiki_jobs SET generation=?,status=?,error=? WHERE page_id=?')
            .run(job.generation, job.status, job.error, job.page_id);
        });
        await assert.rejects(verify(root), /wiki_evidence_copy_changed/);
      });
    });
    await t.test('Topic membership cannot shrink or redefine the declared denominator', async () => {
      await withCopy(async root => {
        changeDatabase(root, 'success', 'initial', db => {
          const page = db.prepare("SELECT id,selection_json FROM research_wiki_pages WHERE kind='topic'").get();
          const selection = JSON.parse(page.selection_json);
          selection.acquisitionBatch.total++;
          db.prepare('UPDATE research_wiki_pages SET selection_json=? WHERE id=?').run(JSON.stringify(selection), page.id);
        });
        await assert.rejects(verify(root), /topic_denominator_changed/);
      });
    });
    await t.test('a claimed restart must have a different process identity', async () => {
      await withCopy(async root => {
        const pid = readJson(join(root, 'scenarios/success/initial/observation.json')).process.pid;
        changeObservation(root, 'success', 'restart', observation => {observation.process.pid = pid;});
        const path = join(root, 'scenarios/success/restart/execution.json'), execution = readJson(path);
        execution.pid = pid; putJson(path, execution);
        await assert.rejects(verify(root), /fresh_process_restart_missing/);
      });
    });
    await t.test('restart parser work cannot be hidden behind retained parse identities', async () => {
      await withCopy(async root => {
        changeObservation(root, 'success', 'restart', observation => {
          observation.parserCalls.push({paperId: target, sourceHash: baseline.selected[0].sha256,
            options: {tier: 'compact', device: 'cpu', pageRange: ''}, status: 'failed',
            resultPath: null, resultHash: null, failureCode: 'research_model_pack_required', elapsedMs: 0});
        });
        await assert.rejects(verify(root), /restart_reimport_or_reparse/);
      });
    });
    await t.test('absence of the actual failure receipt leaves recovery at zero with denominator one', async () => {
      await withCopy(async root => {
        changeObservation(root, 'embedding-failure-recovery', 'initial', observation => {
          observation.embeddingCalls = observation.embeddingCalls.filter(call => call.paperId !== target)
            .map((call, index) => ({...call, sequence: index + 1}));
        });
        const result = await verify(root), item = result.scenarios.find(item => item.scenario === 'embedding-failure-recovery');
        assert.equal(item.metrics.embeddingFailureRecovery.denominator, 1);
        assert.equal(item.metrics.embeddingFailureRecovery.observedFailures, 0);
        assert.equal(item.metrics.embeddingFailureRecovery.recoveredFailures, 0);
        assert.equal(result.status, 'captured-with-pipeline-failures');
      });
    });
    await t.test('a successful final state without the production retry receipt earns no recovery credit', async () => {
      await withCopy(async root => {
        changeObservation(root, 'embedding-failure-recovery', 'restart', observation => {
          observation.actions = observation.actions.filter(action => action.method !== 'knowledgeJobs.retry')
            .map((action, index) => ({...action, sequence: index + 1}));
        });
        const result = await verify(root), item = result.scenarios.find(item => item.scenario === 'embedding-failure-recovery');
        assert.equal(item.metrics.pipelineCompletionRate.value, 1);
        assert.equal(item.metrics.embeddingFailureRecovery.observedFailures, 1);
        assert.equal(item.metrics.embeddingFailureRecovery.recoveredFailures, 0);
      });
    });
    await t.test('rewritten reporting cannot turn successful retention into failure recovery', async () => {
      await withCopy(async root => {
        const report = await verify(root), item = report.scenarios.find(item => item.scenario === 'success');
        item.metrics.embeddingFailureRecovery = {denominator: 1, observedFailures: 1, recoveredFailures: 1, value: 1};
        report.scientificBaselineReady = true;
        putJson(join(root, 'report.json'), report);
        await assert.rejects(verifyPublicScientificPipelineRun(root), /report_changed/);
      });
    });
  });
