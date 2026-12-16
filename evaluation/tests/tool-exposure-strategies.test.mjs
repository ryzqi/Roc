import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { hash, sha256 } from '../lib/common.mjs';
import { createBenchmarkEnvironment, loadFrozenRegexStrategy } from '../lib/tool-exposure/benchmark-runtime.mjs';
import { createBenchmarkQuery, createStrategies } from '../lib/tool-exposure/benchmark-strategies.mjs';
import { loadBenchmarkDataset, runToolExposureBenchmark } from '../lib/tool-exposure/benchmark.mjs';

let environment, frozenRegex, adapter, dataset, report;
before(async () => {
  environment = await createBenchmarkEnvironment();
  frozenRegex = await loadFrozenRegexStrategy();
  adapter = await createStrategies({ environment });
  dataset = await loadBenchmarkDataset();
  report = await runToolExposureBenchmark({ environment, frozenRegex, dataset, strategies: adapter.strategies, repeats: 2 });
});
after(async () => { await adapter?.dispose(); await frozenRegex?.dispose(); await environment?.dispose(); });

async function select(strategy, { scenario = 'chat/research', agent = 'main', query, context = {}, filter, messages } = {}) {
  const input = environment.getContext({ scenario, agent });
  if (filter) input.candidates = input.candidates.filter(filter);
  const round = { index: 0, messages: messages ?? [{ role: 'user', content: query }], context };
  const session = adapter.strategies[strategy].createTrial(input);
  try { return await session.select({ round, ...input }); } finally { await session.dispose?.(); }
}

test('production adapter runs C/D/E for both splits with repeatable menus and truthful provenance', async () => {
  const count = Object.values(dataset.splits).flat().length;
  for (const strategy of ['A', 'B', 'C', 'D', 'E']) {
    assert.equal(report.summary[strategy].scored, count * 2);
    assert.equal(report.summary[strategy].notRun, 0);
    for (const trial of report.trials.filter(t => t.strategy === strategy && t.repeat === 0)) {
      const repeat = report.trials.find(t => t.strategy === strategy && t.taskId === trial.taskId && t.repeat === 1);
      const full = report.trials.find(t => t.strategy === 'A' && t.taskId === trial.taskId && t.repeat === 0);
      assert.equal(trial.binding.candidateHash, full.binding.candidateHash);
      assert.equal(trial.binding.manifestHash, full.binding.manifestHash);
      assert.deepEqual(trial.rounds, repeat.rounds);
      assert.deepEqual(trial.metrics, repeat.metrics);
    }
  }
  assert.equal(adapter.provenance.adapterSha256,
    sha256(await readFile(new URL('../lib/tool-exposure/benchmark-strategies.mjs', import.meta.url))));
  assert.equal(adapter.provenance.environmentHash, hash(environment.provenance));
  assert.match(adapter.provenance.bundleSha256, /^[a-f0-9]{64}$/u);
  for (const strategy of ['C', 'D', 'E']) {
    assert.deepEqual(report.strategyProvenance[strategy].provenance, adapter.provenance);
    for (const trial of report.trials.filter(t => t.strategy === strategy)) for (const round of trial.rounds) {
      const evidence = round.evidence;
      assert.equal(evidence.implementation, strategy === 'C' ? 'createToolDiscovery.search' : 'createEffectiveToolPolicy.planModelTools');
      const denseResults = strategy === 'C' ? [evidence.retrieval] : evidence.discoverySummary?.clauses ?? [];
      if (strategy === 'C') {
        assert.equal(evidence.retrieval.catalogVersion, evidence.catalogVersion);
        assert.ok(evidence.retrieval.matches.every(match => match.scores.dense === null));
      } else {
        assert.equal(evidence.menuMode, 'production-dynamic-menu');
        assert.equal(evidence.discoverySummary.catalogVersion, evidence.catalogVersion);
        assert.deepEqual(evidence.exposures.map(item => item.name), round.visibleTools.map(item => item.name));
        assert.ok(evidence.exposures.every(item => item.catalogVersion === evidence.catalogVersion && item.canonicalToolId));
      }
      assert.equal(evidence.sourceBundleSha256, adapter.provenance.bundleSha256);
      for (const { dense } of denseResults) {
        assert.ok(['unavailable', 'not_used'].includes(dense.status));
        if (dense.status === 'unavailable') assert.equal(dense.reason, 'not_configured');
      }
      assert.equal(evidence.liveConnections, false);
      assert.ok(Object.values(trial.model.metrics).every(value => value === null));
    }
  }
  assert.equal(report.gate.engineering, 'pass');
  assert.equal(report.gate.releaseEligible, false);
  assert.ok(report.gate.reasons.includes('verified_model_and_outcome_evidence_required'));
});

test('D uses production dependency closure, keeps schema-bound candidates and reports missing prerequisites', async () => {
  const query = 'research_wiki_read_content';
  const c = await select('C', { query });
  const d = await select('D', { query });
  assert.equal(c.evidence.retrieval.matches[0].id, 'research:research_wiki_read_content');
  assert.equal(c.evidence.discoverySummary, null);
  assert.ok(d.visibleTools.includes('research_wiki_search'));
  assert.ok(d.visibleTools.includes('research_wiki_read_content'));
  assert.ok(d.visibleTools.includes('tool_search'));
  assert.equal(d.evidence.exposures.find(item => item.name === 'research_wiki_search').exposureReason, 'prerequisite');
  assert.equal(d.evidence.exposures.find(item => item.name === 'research_wiki_read_content').exposureReason, 'exact_name');
  const alias = await select('D', {query: 'Wiki 正文'});
  assert.equal(alias.evidence.exposures.find(item => item.name === 'research_wiki_read_content').exposureReason, 'alias');
  const missing = await select('D', { query, filter: tool => tool.name !== 'research_wiki_search' });
  assert.ok(!missing.visibleTools.includes('research_wiki_read_content'));
  assert.ok(missing.evidence.discoverySummary.unavailableDependencies.some(item =>
    item.dependencyId === 'research:research_wiki_search' && item.reason === 'unknown_tool'));
});

test('scripted handles never manufacture successful runtime facts and low confidence keeps production discovery', async () => {
  const context = { handles: [{ type: 'wiki.pageId', value: 'fixture-page', source: 'scripted-fixture' }],
    failure: { kind: 'execution', tool: 'research_wiki_search' } };
  const result = await select('D', { query: 'research_wiki_read_content', context });
  assert.equal(result.evidence.facts.status, 'not_supplied');
  assert.deepEqual(result.evidence.discoverySummary.satisfiedDependencies, []);
  assert.ok(result.visibleTools.includes('research_wiki_search'));
  const low = await select('D', { query: 'zzqvxxx' });
  assert.equal(low.evidence.discoverySummary.needsToolSearch, true);
  assert.ok(low.visibleTools.includes('tool_search'));
  assert.ok(low.evidence.exposures.every(item => item.exposureReason === 'core_navigation'));
});

test('E preserves the integrated general-purpose boundary and uses the registered evidence specialist', async () => {
  const query = 'research_read_scientific_context';
  const general = environment.getContext({ scenario: 'chat/research', agent: 'general-purpose' });
  assert.ok(!general.candidates.some(tool => tool.name === query));
  assert.ok(!general.candidates.some(tool => tool.name === 'web_read'));
  const d = await select('D', { query, agent: 'general-purpose' });
  const e = await select('E', { query, agent: 'general-purpose' });
  assert.ok(!d.visibleTools.includes('research_read_scientific_context'));
  assert.ok(!e.visibleTools.includes('research_read_scientific_context'));
  assert.equal(e.evidence.rolePolicy.status, 'applied');
  assert.equal(e.evidence.rolePolicy.role, 'general-purpose');
  assert.match(e.evidence.rolePolicy.policyVersion, /^tool-role-policy-v1:/u);
  assert.ok(e.evidence.rolePolicy.decisions.some(decision =>
    decision.name === 'research_read_scientific_context' && !decision.allowed));
  assert.ok(e.visibleTools.every(name => e.evidence.rolePolicy.allowedToolNames.includes(name)));
  const specialist = await select('E', { query, agent: 'evidence' });
  assert.equal(specialist.evidence.rolePolicy.role, 'evidence');
  assert.ok(specialist.visibleTools.includes(query));
  assert.ok(!specialist.visibleTools.includes('research_add_literature'));
  const mainD = await select('D', { query });
  const mainE = await select('E', { query });
  assert.deepEqual(mainD.visibleTools, mainE.visibleTools);
  assert.equal(mainE.evidence.rolePolicy.reason, 'main_scope');
});

test('production adapters preserve MCP contract metadata and enforce Plan exclusions', async () => {
  const mcp = environment.getContext({ scenario: 'chat/full', agent: 'main' }).candidates.find(tool => tool.name === 'fixture_lookup');
  assert.deepEqual(mcp.runtimeMetadata.mcpContract, mcp.contract.mcpContract);
  for (const strategy of ['C', 'D', 'E']) {
    const result = await select(strategy, { scenario: 'chat/full', query: 'fixture_lookup' });
    assert.ok(result.visibleTools.includes('fixture_lookup'));
    if (strategy === 'C') assert.equal(result.evidence.retrieval.matches[0].id, mcp.contract.canonicalIdentity);
    else assert.equal(result.evidence.exposures.find(item => item.name === 'fixture_lookup').canonicalToolId, mcp.contract.canonicalIdentity);
    const disabled = await select(strategy, { scenario: 'chat/mcp-disabled', query: 'fixture_lookup' });
    assert.ok(!disabled.visibleTools.includes('fixture_lookup'));
    const plan = await select(strategy, { scenario: 'plan/research', query: 'write_file' });
    assert.ok(!plan.visibleTools.includes('write_file'));
  }
});

test('runtime D preserves compound clauses and failed-call hints using actual typed histories', async () => {
  const compound = await select('D', { query: 'research_wiki_read_content then research_search_literature' });
  assert.equal(compound.evidence.discoverySummary.clauses.length, 2);
  for (const name of ['research_wiki_read_content', 'research_wiki_search', 'research_search_literature']) {
    assert.ok(compound.visibleTools.includes(name));
  }
  const messages = [
    { role: 'user', content: 'zzqvxxx' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'scripted-call', type: 'function',
      function: { name: 'research_wiki_read_content', arguments: '{}' } }] },
    { role: 'tool', name: 'research_wiki_read_content', tool_call_id: 'scripted-call', status: 'error', content: 'invalid arguments' }
  ];
  const repaired = await select('D', { messages });
  assert.ok(repaired.visibleTools.includes('research_wiki_read_content'));
  assert.deepEqual(repaired.evidence.discoverySummary.satisfiedDependencies, []);
  // Replaying a success is still not a call to observeToolResult.
  messages[2] = { ...messages[2], status: 'success', content: '{"pageId":"scripted-only"}' };
  const replayed = await select('D', { messages });
  assert.ok(!replayed.visibleTools.includes('research_wiki_read_content'));
  assert.deepEqual(replayed.evidence.discoverySummary.satisfiedDependencies, []);
});

test('adapter query is bounded and configuration validation fails before runtime creation', async () => {
  const round = { messages: [{ role: 'user', content: 'x'.repeat(5000) }], context: {} };
  assert.deepEqual(createBenchmarkQuery(round), { query: 'x'.repeat(4096), truncated: true });
  await assert.rejects(createStrategies({ environment, topK: 51 }), /strategy_top_k/);
  await assert.rejects(createStrategies({}), /strategy_environment_required/);
});
