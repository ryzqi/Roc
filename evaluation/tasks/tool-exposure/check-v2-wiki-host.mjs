import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import Database from 'better-sqlite3';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi} from '../../../tests/unit/fixtures/scientific-search-fixture.mjs';
import {scientificWikiFixture, wikiModelFactory, wikiExplanationFixture} from '../../../tests/unit/fixtures/scientific-wiki-fixture.mjs';
import {loadInventoryRuntime} from '../../lib/tool-exposure/runtime.mjs';

// 真实 PDF、IR、SQLite、能力注册、窗口身份和受限生成器；仅控制模型传输，不评价付费模型质量。
const output = resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/wiki-host-native1');
await mkdir(output, {recursive: true});
const [api, service, synthesis, runtime] = await Promise.all([loadScientificSearchApi(),
  ...['scientific-extraction-service', 'wiki-synthesis'].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`,
    {platform: 'node', external: ['@napi-rs/canvas'], tempDir: '.runtime/tmp'})), loadInventoryRuntime()]);
const f = await scientificWikiFixture(api, service), calls = [], modelCalls = [], checks = [];
const query = await importTypeScriptModule('src/main/plugins/research/scientific-query-orchestrator.ts',
  {platform: 'node', tempDir: '.runtime/tmp'});
const scientificQuery = new query.ScientificQueryOrchestrator(f.router, f.embeddings);
const registry = new api.CapabilityRegistry();
for (const descriptor of api.researchEvidenceCapabilities) registry.declare('research', descriptor);
api.registerResearchEvidenceCapabilities({pluginId: 'research', capabilities: registry}, f.repository.evidence);
for (const descriptor of api.researchWikiCapabilities) registry.declare('research', descriptor);
api.registerResearchWikiCapabilities({pluginId: 'research', capabilities: registry}, f.wiki,
  {readKnowledge: (input, signal) => f.service.readPaperCard(input, signal)}, f.service);
const bridge = api.createPluginCapabilityAdapter({invokeCapability: async (name, input) => {
  calls.push({name, input}); return registry.invoke(name, input);
}});
const invoke = async (method, input, windowId = 42) => bridge.invoke(`research.${method}`, [input], windowId);
const read = () => f.wiki.readCurrent(f.project.id, f.page.page.id);
const count = () => f.db.prepare('SELECT count(*) FROM research_wiki_revisions WHERE page_id=?').pluck().get(f.page.page.id);
const configure = () => f.wiki.configureSynthesis(synthesis.createWikiSynthesizer(wikiModelFactory(async call => {
  modelCalls.push({name: call.options.name, messages: call.messages});
  const explanation = wikiExplanationFixture(call); if (explanation) return explanation;
  const input = JSON.parse(call.messages[1].content);
  assert.doesNotMatch(call.messages[1].content, /Old unreviewed interpretation|Keep the human note/);
  const fact = input.entries.find(entry => entry.kind === 'fact' && entry.value.factType === 'experimental_result');
  assert.ok(fact);
  return {sections: input.targets.map(target => ({id: target.id, goal: `Explain ${target.title}`, statements: [fact.ref]}))};
})));
const passed = (name, evidence = {}) => checks.push({name, ...evidence});
try {
  f.page = await f.stalePage(['results', 'relations']); configure();
  const page = f.page, before = count();
  const prepared = await invoke('prepareWikiSynthesis', f.synthesisInput(page, ['results', 'relations']));
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const draft = prepared.data;
  assert.equal(draft.expectedRevision, page.page.revision); assert.equal(draft.sections.length, 2);
  assert.equal(count(), before); assert.equal((await read()).page.revision, page.page.revision);
  passed('preview and discard create no Wiki revision', {revision: page.page.revision});

  await assert.rejects(registry.invoke('research.wiki.synthesis.submit', draft), /research_human_required/);
  const noSender = await invoke('submitWikiSynthesis', draft, 0);
  assert.equal(noSender.ok, false); assert.equal(noSender.error.code, 'research_sender_required');
  const foreign = f.repository.createProject({title: 'Foreign', description: 'Host isolation', workspacePath: join(output, 'foreign')});
  const foreignResult = await invoke('submitWikiSynthesis', {...draft, projectId: foreign.id});
  assert.equal(foreignResult.ok, false); assert.match(foreignResult.error.code, /wiki_page_not_found/); assert.equal(count(), before);
  passed('missing window, model capability and foreign project cannot submit');

  const forged = await invoke('submitWikiSynthesis', {...draft, sections: [draft.sections[0],
    {...draft.sections[1], body: `${draft.sections[1].body}\nFabricated result 9999`}]});
  assert.equal(forged.ok, false); assert.match(forged.error.code, /wiki_scientific_proposal_invalid/);
  assert.equal(count(), before, 'first valid section must roll back when the second fails');
  const human = await invoke('submitWikiSynthesis', {...draft, sections: [{...draft.sections[0], id: 'human'}]});
  assert.equal(human.ok, false); assert.match(human.error.code, /wiki_stale_assistant_required/);
  passed('forged scientific text and human target rejected; multi-section save is atomic');

  const strict = await invoke('submitWikiSynthesis', {...draft, action: 'approve'});
  assert.equal(strict.ok, false); assert.equal(count(), before);
  passed('business draft schema rejects generic actions');

  api.withResearchHumanContext({capability: 'research.wiki.save', projectId: f.project.id, windowId: 42},
    () => f.wiki.save(f.saveInput(page, {id: 'human', title: 'Human note', body: 'A newer human note.',
      evidenceIds: [], claimIds: [], links: []}), 'human'));
  const changed = count(), stale = await invoke('submitWikiSynthesis', draft);
  assert.equal(stale.ok, false); assert.match(stale.error.code, /wiki_revision_conflict/); assert.equal(count(), changed);
  passed('revision changes after preview reject submission and retain the draft');

  const current = await read(), fresh = await invoke('prepareWikiSynthesis', f.synthesisInput(current, ['results', 'relations']));
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  const saved = await invoke('submitWikiSynthesis', fresh.data); assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.data.page.revision, current.page.revision + 2);
  for (const id of ['results', 'relations']) {
    const section = saved.data.current.sections.find(value => value.id === id);
    assert.equal(section.owner, 'assistant'); assert.equal(section.status, 'current'); assert.match(section.body, /原始数值：90/);
    assert.equal(section.scientificExplanation.statements[0].scientificApproval, 'unreviewed');
  }
  assert.equal(saved.data.current.sections.find(value => value.id === 'human').body, 'A newer human note.');
  assert.equal(f.db.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=?').pluck()
    .get(page.page.id, f.oldRevision), f.oldBytes);
  passed('reviewed host submission returns latest revision; human content and original history unchanged', {revision: saved.data.page.revision});

  const afterSave = count(), replay = await invoke('submitWikiSynthesis', fresh.data);
  assert.equal(replay.ok, false); assert.equal(count(), afterSave);
  passed('a saved draft cannot be replayed');

  const generation = await f.publishKnowledge(true); await f.wiki.idle();
  const updatedPage = await read();
  const enrolled = await invoke('updateWikiSources', {...f.synthesisInput(updatedPage),
    paperKnowledgeSources: [{documentId: f.document.id, generationId: generation.id}]});
  assert.equal(enrolled.ok, true, JSON.stringify(enrolled));
  const sourceRevision = enrolled.data.page.revision;
  assert.ok(sourceRevision > updatedPage.page.revision);
  f.wiki.configureSynthesis(async () => {throw new Error('fixture_model_unavailable');});
  const failed = await invoke('prepareWikiSynthesis', f.synthesisInput(enrolled.data));
  assert.equal(failed.ok, false); assert.equal((await read()).page.revision, sourceRevision);
  passed('source update returns authoritative revision; failed inference retains enrollment without publishing', {sourceRevision});

  configure();
  const retry = await invoke('prepareWikiSynthesis', f.synthesisInput(await read())); assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(retry.data.expectedRevision, sourceRevision);
  const resumed = await invoke('submitWikiSynthesis', retry.data); assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(calls.filter(call => call.name === 'research.wiki.updateSources').length, 1);
  assert.ok(resumed.data.current.sections.find(section => section.id === 'results').paperKnowledgeSources
    .some(source => source.generationId === generation.id));
  passed('retry uses the source receipt and does not reenroll sources', {revision: resumed.data.page.revision});

  const abort = new AbortController(); abort.abort(new Error('wiki_host_pre_cancel'));
  const cancelledCount = count(), modelCount = modelCalls.length;
  await assert.rejects(f.wiki.prepareSynthesis(f.synthesisInput(await read()), abort.signal), /wiki_host_pre_cancel/);
  assert.equal(count(), cancelledCount); assert.equal(modelCalls.length, modelCount);
  passed('pre-cancelled preparation neither calls the model nor publishes');

  const removed = ['research_wiki_create', 'research_wiki_draft', 'research_wiki_resynthesize',
    'research_wiki_retry_paper', 'research_wiki_update_sources', 'research_wiki_lint'];
  const toolController = new AbortController();
  // 知识服务直接调用原领域实现；Wiki/证据经过真实 registry，避免 Node 加载 Electron 聚合插件。
  const nativeCapabilities = {invoke: (name, input, signal) => {
    switch (name) {
      case 'research.knowledge.context': return f.repository.knowledge.readContext(input);
      case 'research.knowledge.scientificQuery': return scientificQuery.search(input, signal);
      case 'research.knowledge.scientificContext': return f.router.readContext(input, signal);
      case 'research.knowledge.scientificEvidence': return f.router.validateEvidence(input, signal);
      default: return registry.invoke(name, input, signal);
    }
  }};
  const tools = runtime.api.createResearchTools({capabilities: nativeCapabilities, projectId: f.project.id,
    signal: toolController.signal, dispatchStage: async () => assert.fail('must not start a stage'),
    dispatchReviewQuery: async () => assert.fail('must not start a query')});
  const toolCalls = [];
  const call = async (name, args) => {
    const tool = tools.find(value => value.name === name); assert.ok(tool, name);
    const value = JSON.parse((await tool.invoke({type: 'tool_call', id: `native-read-${toolCalls.length}`, name, args})).content);
    toolCalls.push({name, args, value}); return value;
  };
  const artifact = f.repository.createArtifact({projectId: f.project.id, stage: 'reading', kind: 'reading_notes', title: 'Read comparison', path: null});
  const claims = ['left', 'right'].map((side, index) => {
    const id = `read-original-${side}`;
    f.repository.knowledge.upsertFromSource({id, projectId: f.project.id, sourceType: 'experiment', sourceId: id,
      title: id, content: 'Original synthetic result', chunks: [{content: 'Original synthetic result', locator: 'table:1'}], embeddingPolicy: 'none'});
    const evidence = f.repository.evidence.capture({projectId: f.project.id, chunkId: `${id}:chunk:0`});
    return f.repository.evidence.createClaim({projectId: f.project.id, artifactId: artifact.id, subjectType: 'claim',
      content: `Original ${side}`, status: 'hypothesis', evidenceIds: [evidence.id], experiment: {method: 'Method A', dataset: 'Dataset X',
        metric: 'F1', value: 90 + index, unit: '%', baseline: 'B', conditions: 'Equal budget', finding: index ? 'worsens' : 'improves'}});
  });
  const navigationPage = await f.wiki.createCurrent({projectId: f.project.id, title: 'Read navigation', kind: 'topic',
    evidenceIds: claims[0].evidenceIds, claimIds: []});
  await f.wiki.idle();
  const readBefore = f.db.serialize();
  for (const kind of ['page', 'entity', 'fact', 'relation']) {
    const result = await call('wiki_search', {kind, ...(kind === 'page' ? {query: 'Scientific', offset: 0} : {documentIds: [f.document.id]})});
    assert.equal(result.kind, kind);
    if (kind === 'page') assert.ok(result.data.pages.some(value => value.id === page.page.id));
    else {
      assert.ok(result.data.hits.length > 0); assert.equal(result.data.scientificApproval, 'unreviewed');
      for (const hit of result.data.hits) assert.equal(hit.source.documentId, f.document.id);
      if (kind === 'fact') assert.ok(result.data.hits.some(hit => hit.value.value?.raw === '90'));
    }
  }
  passed('unified Wiki search retains pages and all three actual scientific kinds, original values and approval');
  const whole = (await call('wiki_read', {view: 'page', pageId: page.page.id})).data;
  const section = (await call('wiki_read', {view: 'section', pageId: page.page.id, sectionId: 'results',
    expectedRevision: whole.page.revision, maxChars: 100})).data;
  assert.equal(section.section.id, 'results');
  const relations = (await call('wiki_read', {view: 'relations', pageId: page.page.id})).data;
  assert.equal(relations.scientificApproval, 'unreviewed');
  const navigation = (await call('wiki_read', {view: 'page', pageId: navigationPage.page.id})).data;
  const target = navigation.links[0]; assert.ok(target);
  const followed = (await call('wiki_read', {view: 'follow', pageId: navigation.page.id,
    targetPageId: target.id, expectedRevision: navigation.page.revision})).data;
  assert.equal(followed.page.id, target.id);
  passed('unified page, section, relations and verified follow preserve native revision and navigation');
  const chunkId = f.db.prepare('SELECT id FROM research_knowledge_chunks WHERE project_id=? LIMIT 1').pluck().get(f.project.id);
  assert.ok(chunkId);
  const version = f.repository.knowledge.indexedVersion(chunkId, f.project.id, new Map()).indexedVersion;
  const text = (await call('read_evidence_context', {view: 'text', chunkId, expectedIndexedVersion: version, maxChars: 200})).data;
  assert.equal(text.derived, false); assert.ok(text.context.content.length > 0); assert.ok(text.context.content.length <= 200);
  const search = await call('research_search_scientific_knowledge', {query: 'Explain Table 3 Equation (7) Figure 2 method and results'});
  assert.ok(search.searchId);
  const context = (await call('read_evidence_context', {view: 'scientific', searchId: search.searchId,
    candidateIds: search.candidates.filter(value => ['table_row_group', 'equation', 'figure'].includes(value.objectType)).map(value => value.id),
    budget: {maxTokens: 64_000}})).data;
  assert.ok(context.evidence.length > 0); assert.equal(context.supportStatus, 'requires_validation');
  const evidence = context.evidence.find(value => value.passages.some(value => value.text.includes('Original method')));
  assert.ok(evidence);
  const source = evidence.passages.find(value => value.text.includes('Original method'));
  const validated = await call('research_validate_scientific_evidence', {searchId: search.searchId, contextId: context.contextId,
    statements: [{id: 'original', kind: 'quote', sourceId: source.sourceId, selection: 'source'}]});
  assert.equal(validated.canAnswerAsFacts, true);
  passed('text and scientific context retain indexed versions, run handles and exact original quote validation');
  const list = await call('inspect_evidence', {view: 'list', offset: 0, limit: 1});
  assert.equal(list.view, 'list'); assert.ok(Array.isArray(list.data.evidence)); assert.equal(list.data.evidence.length, 1);
  assert.equal(list.data.nextOffset, 1);
  const comparisonInput = {view: 'compare', leftClaimId: claims[0].id, rightClaimId: claims[1].id,
    expectedLeftVersion: claims[0].version, expectedRightVersion: claims[1].version};
  const comparison = (await call('inspect_evidence', comparisonInput)).data;
  assert.equal(comparison.outcome, 'conflict_candidate'); assert.equal(comparison.reviewStatus, 'unreviewed');
  await assert.rejects(call('inspect_evidence', {...comparisonInput, expectedRightVersion: claims[1].version + 1}));
  passed('evidence list paginates and comparison retains exact claim versions and unreviewed conflict candidates');
  for (const [name, args] of [
    ['wiki_search', {kind: 'page', factTypes: []}], ['wiki_search', {kind: 'fact', layers: ['L2']}],
    ['wiki_read', {view: 'relations', pageId: page.page.id, sectionId: 'results'}],
    ['wiki_read', {view: 'follow', pageId: navigation.page.id, targetPageId: target.id, expectedRevision: navigation.page.revision - 1}],
    ['wiki_read', {view: 'page', pageId: page.page.id, projectId: 'foreign'}],
    ['read_evidence_context', {view: 'text', chunkId, expectedIndexedVersion: version, searchId: search.searchId}],
    ['read_evidence_context', {view: 'scientific', searchId: 'missing'}],
    ['read_evidence_context', {view: 'text', chunkId, expectedIndexedVersion: '0'.repeat(64)}],
    ['inspect_evidence', {view: 'compare', leftClaimId: 'same', rightClaimId: 'same', expectedLeftVersion: 1, expectedRightVersion: 1}],
    ['inspect_evidence', {view: 'relations'}]
  ]) await assert.rejects(call(name, args));
  assert.deepEqual(f.db.serialize(), readBefore);
  passed('branch fields, Stage-only relation view, forged project, stale revisions and foreign handles refuse without SQLite writes');
  toolController.abort(new Error('native_read_cancelled'));
  for (const [name, args] of [['wiki_search', {kind: 'page'}], ['wiki_read', {view: 'page', pageId: page.page.id}],
    ['read_evidence_context', {view: 'text', chunkId, expectedIndexedVersion: version}], ['inspect_evidence', {view: 'list'}]])
    await assert.rejects(call(name, args), /native_read_cancelled/);
  passed('all merged tools refuse pre-cancellation without restarting stages or queries');
  await writeFile(join(output, 'merged-tool-calls.json'), JSON.stringify(toolCalls, null, 2));
  const manifest = runtime.api.compileRunCapabilityManifest({mode: 'chat', researchProjectId: f.project.id, workflowHint: null,
    deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', mcpServers: [], skills: [],
    requestedCapabilities: {mcpServers: [], skills: []}}).manifest;
  for (const name of removed) {
    assert.ok(!tools.some(tool => tool.name === name));
    assert.ok(!manifest.tools.some(tool => tool.modelVisibleName === name));
  }
  assert.equal(tools.length, 18); assert.equal(manifest.tools.length, 35);
  for (const name of ['research_wiki_search', 'research_wiki_search_science', 'research_wiki_read_content',
    'research_wiki_read_relations', 'research_wiki_follow', 'research_compare_claims', 'research_list_evidence',
    'research_read_knowledge_context', 'research_read_scientific_context',
    'research_review_execute_query', 'research_review_get_query', 'research_review_cancel_query',
    'research_review_suggest_title', 'research_review_suggest_fulltext',
    'research_retry_literature_processing', 'research_cancel_literature_processing',
    'research_request_paper_deep_knowledge', 'research_lint_manuscript', 'research_lint_tex', 'research_check_references',
    'research_derive_results', 'research_prepare_result_figure', 'research_prepare_external_figure']) {
    assert.ok(!tools.some(tool => tool.name === name)); assert.ok(!manifest.tools.some(tool => tool.modelVisibleName === name));
  }
  passed('reviewed host flows and branch merges replace retired names in actual factory and frozen manifest',
    {researchTools: tools.length, manifestTools: manifest.tools.length, removed});

  await f.db.backup(join(output, 'research.sqlite'));
  const reopened = new Database(join(output, 'research.sqlite'), {readonly: true});
  try {
    assert.equal(reopened.prepare('SELECT count(*) FROM research_wiki_revisions WHERE page_id=?').pluck().get(page.page.id), count());
    assert.deepEqual(reopened.pragma('foreign_key_check'), []);
  } finally {reopened.close();}
  await writeFile(join(output, 'paper.pdf'), f.bytes); await writeFile(join(output, 'paper-ir.json'), JSON.stringify(f.ir, null, 2));
  await writeFile(join(output, 'result.json'), JSON.stringify({status: 'passed', cwd: process.cwd(), checks, calls, modelCalls,
    modelTransport: 'controlled provider; actual bounded synthesis, original PDF/IR, SQLite, registry and window IPC',
    finalPage: await read(), oldRevision: f.oldRevision, oldRevisionBytes: f.oldBytes}, null, 2));
  console.log(JSON.stringify({status: 'passed', checks: checks.length, modelCalls: modelCalls.length, artifact: join(output, 'result.json')}));
} catch (error) {
  await writeFile(join(output, 'failure.json'), JSON.stringify({error: error.stack, checks, calls, modelCalls}, null, 2)); throw error;
} finally {await f.finish(); api.dispose(); await runtime.dispose();}
