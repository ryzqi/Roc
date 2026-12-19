import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {sha256} from '../lib/common.mjs';
import {scientificContextProjection, scientificQueryView} from '../lib/scientific-tool-verifier.mjs';
import {handwrittenContext, handwrittenScientificState, handwrittenSearch} from './scientific-research-fixture.mjs';
import {testArtifacts} from './test-artifacts.mjs';

const root = testArtifacts('research-correlation');
const {clearScientificToolBindings, createScientificToolBindings, retainScientificToolResult,
  takeProposedResearchTool} = await importTypeScriptModule('evaluation/runtime/research-tool-correlation.ts', {
  platform: 'node', tempDir: join(root, 'imports')
});
const projectId = 'correlation-project';
const proposal = (id, name, args) => ({id, function: {name, arguments: JSON.stringify(args)}});
const contextArgs = (chunkId, overrides = {}) => ({
  view: 'text', chunkId, expectedIndexedVersion: 'a'.repeat(64), ...overrides
});
const contextRequest = (chunkId, overrides = {}) => ({
  projectId, chunkId, expectedIndexedVersion: 'a'.repeat(64), maxChars: 6000, neighbors: true, ...overrides
});

test('reversed same-name context execution keeps each request attached to its proposal', () => {
  const first = proposal('context-a', 'read_evidence_context', contextArgs('paper-a:chunk:0'));
  const second = proposal('context-b', 'read_evidence_context', contextArgs('paper-b:chunk:0'));
  const pending = [first, second];
  assert.equal(takeProposedResearchTool(pending, {
    name: 'research.knowledge.context', request: contextRequest('paper-b:chunk:0'), projectId
  }).id, 'context-b');
  assert.deepEqual(pending, [first]);
  assert.equal(takeProposedResearchTool(pending, {
    name: 'research.knowledge.context', request: contextRequest('paper-a:chunk:0'), projectId
  }).id, 'context-a');
  assert.deepEqual(pending, []);
});

test('production search normalization binds trimmed queries and default limits', () => {
  const wrong = proposal('search-b', 'research_search_knowledge', {query: 'other paper'});
  const right = proposal('search-a', 'research_search_knowledge', {documentId: '', query: '  measured yield  '});
  const pending = [wrong, right];
  assert.equal(takeProposedResearchTool(pending, {
    name: 'research.knowledge.search', projectId,
    request: {embeddingConfigId: null, limit: 6, projectId, query: 'measured yield'}
  }).id, 'search-a');
  assert.deepEqual(pending, [wrong]);
});

test('an explicit operation ID must also match its normalized request without consuming evidence', () => {
  const first = proposal('context-a', 'read_evidence_context', contextArgs('paper-a:chunk:0'));
  const second = proposal('context-b', 'read_evidence_context', contextArgs('paper-b:chunk:0'));
  const pending = [first, second];
  assert.throws(() => takeProposedResearchTool(pending, {
    name: 'research.knowledge.context', projectId, toolCallId: 'context-a',
    request: contextRequest('paper-b:chunk:0')
  }), /benchmark_research_tool_binding_missing/);
  assert.deepEqual(pending, [first, second]);
  assert.equal(takeProposedResearchTool(pending, {
    name: 'research.knowledge.context', projectId, toolCallId: 'context-b',
    request: contextRequest('paper-b:chunk:0')
  }).id, 'context-b');
});

test('missing, malformed and version-mismatched proposals cannot receive capability receipts', () => {
  const pending = [
    {id: 'malformed', function: {name: 'read_evidence_context', arguments: 'not JSON'}},
    proposal('different-version', 'read_evidence_context', contextArgs('paper-a:chunk:0', {
      expectedIndexedVersion: 'b'.repeat(64)
    }))
  ];
  const before = structuredClone(pending);
  assert.throws(() => takeProposedResearchTool(pending, {
    name: 'research.knowledge.context', projectId, request: contextRequest('paper-a:chunk:0')
  }), /benchmark_research_tool_binding_missing/);
  assert.deepEqual(pending, before);
});

function scientificFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'roc-scientific-correlation-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const fixture = handwrittenScientificState(directory), scientific = createScientificToolBindings();
  const query = handwrittenSearch(fixture.state).result;
  retainScientificToolResult(scientific, {name: 'research.knowledge.scientificQuery', projectId: fixture.projectId}, query);
  const [searchId, search] = [...scientific.searches][0];
  const context = handwrittenContext(search);
  const request = {search, candidateIds: context.selectedCandidateIds, budget: context.budget};
  retainScientificToolResult(scientific,
    {name: 'research.knowledge.scientificContext', projectId: fixture.projectId, request}, context);
  return {...fixture, scientific, searchId, search, context, query};
}
const scientificSearchRequest = (query, projectId) => ({query, projectId, documentIds: ['document-1'],
  embeddingConfigId: null, rerank: 'semantic', limit: 20, candidateLimit: 100});

test('scientific query normalization binds defaults and distinct requests even when execution reverses', () => {
  const first = proposal('scientific-a', 'research_search_scientific_knowledge', {query: '  method overview  ', documentIds: ['document-1']});
  const second = proposal('scientific-b', 'research_search_scientific_knowledge', {query: 'results overview', documentIds: ['document-1']});
  const pending = [first, second];
  assert.equal(takeProposedResearchTool(pending, {name: 'research.knowledge.scientificQuery', projectId,
    request: scientificSearchRequest('results overview', projectId)}).id, second.id);
  assert.deepEqual(pending, [first]);
  assert.equal(takeProposedResearchTool(pending, {name: 'research.knowledge.scientificQuery', projectId,
    request: scientificSearchRequest('method overview', projectId)}).id, first.id);
});

test('identical scientific requests without an operation ID fail closed and retain both proposals', () => {
  const first = proposal('scientific-a', 'research_search_scientific_knowledge', {query: 'method overview', documentIds: ['document-1']});
  const second = proposal('scientific-b', 'research_search_scientific_knowledge', {query: 'method overview', documentIds: ['document-1']});
  const pending = [first, second], call = {name: 'research.knowledge.scientificQuery', projectId,
    request: scientificSearchRequest('method overview', projectId)};
  assert.throws(() => takeProposedResearchTool(pending, call), /benchmark_research_tool_binding_ambiguous/u);
  assert.deepEqual(pending, [first, second]);
  assert.equal(takeProposedResearchTool(pending, {...call, toolCallId: second.id}).id, second.id);
  assert.deepEqual(pending, [first]);
  assert.throws(() => takeProposedResearchTool(pending, {...call, toolCallId: first.id,
    request: {...call.request, projectId: 'foreign'}}), /benchmark_research_tool_binding_missing/u);
  assert.deepEqual(pending, [first]);
});

test('scientific context receipts require retained project-bound search and exact selected candidates', t => {
  const fixture = scientificFixture(t);
  const args = {view: 'scientific', searchId: fixture.searchId,
    candidateIds: fixture.context.selectedCandidateIds, budget: fixture.context.budget};
  const first = proposal('scientific-context', 'read_evidence_context', args), pending = [first];
  assert.throws(() => takeProposedResearchTool(pending, {name: 'research.knowledge.scientificContext',
    projectId: fixture.projectId, request: {search: fixture.search, candidateIds: ['different'], budget: fixture.context.budget}},
  fixture.scientific), /benchmark_research_tool_binding_missing/u);
  assert.deepEqual(pending, [first]);
  assert.equal(takeProposedResearchTool(pending, {name: 'research.knowledge.scientificContext',
    projectId: fixture.projectId, request: {search: fixture.search, candidateIds: args.candidateIds, budget: args.budget}},
  fixture.scientific).id, first.id);
  const future = proposal('future-context', 'read_evidence_context', {...args, searchId: 'future-search'});
  const futurePending = [future];
  assert.throws(() => takeProposedResearchTool(futurePending, {name: 'research.knowledge.scientificContext',
    projectId: fixture.projectId, request: {search: fixture.search, candidateIds: args.candidateIds, budget: args.budget}},
  fixture.scientific), /benchmark_research_tool_binding_missing/u);
  assert.deepEqual(futurePending, [future]);
});

test('the consolidated name cannot route a missing, wrong, or mixed view to either native receipt', t => {
  const fixture = scientificFixture(t);
  const text = contextArgs('paper-a:chunk:0');
  const scientific = {view: 'scientific', searchId: fixture.searchId, candidateIds: fixture.context.selectedCandidateIds};
  const requests = [
    {name: 'research.knowledge.context', projectId, request: contextRequest(text.chunkId)},
    {name: 'research.knowledge.scientificContext', projectId: fixture.projectId,
      request: {search: fixture.search, candidateIds: scientific.candidateIds,
        budget: {maxObjects: 12, maxParagraphs: 24, maxTokens: 8000, maxImages: 2,
          maxImageDimension: 2048, maxEvidencePerPaper: 4}}}
  ];
  for (const [index, request] of requests.entries()) {
    const args = [text, scientific][index], other = [scientific, text][index];
    for (const invalid of [{...args, view: undefined}, {...args, view: other.view},
      {...args, [index === 0 ? 'searchId' : 'chunkId']: 'cross-branch'}, {...other}]) {
      const pending = [proposal('mismatched', 'read_evidence_context', invalid)];
      assert.throws(() => takeProposedResearchTool(pending, request, fixture.scientific),
        /benchmark_research_tool_binding_missing/u);
      assert.equal(pending.length, 1);
    }
    const valid = proposal('matched', 'read_evidence_context', args);
    const obsolete = proposal('obsolete', index === 0 ? 'research_read_knowledge_context'
      : 'research_read_scientific_context', {...args, view: undefined});
    const pending = [obsolete, valid];
    assert.equal(takeProposedResearchTool(pending, request, fixture.scientific).id, 'matched');
    assert.deepEqual(pending, [obsolete]);
  }
});

test('actual production evidence tool publishes the exact branch envelopes matched by the evaluator', async t => {
  const fixture = scientificFixture(t);
  const {createScientificTools} = await importTypeScriptModule('src/main/plugins/agent/scientific-tools.ts', {
    platform: 'node', external: ['@langchain/core/tools', 'zod'], tempDir: join(root, 'imports')
  });
  // The production host returns schema-normalized values. Use the same
  // normalized fixture retained by the worker rather than a raw object with
  // different JSON field order (which would produce a different searchId).
  const nativeQuery = {...fixture.query, rounds: [...fixture.scientific.searches.values()]};
  const nativeContext = fixture.scientific.contexts.get(fixture.context.id).context;
  const textValue = {derived: false, context: {chunkId: 'one', parentChunkId: 'one', content: 'original text',
    locator: null, start: 0, end: 13, totalChars: 13, indexedVersion: 'a'.repeat(64)}, neighbors: []};
  const calls = [];
  const tools = createScientificTools({projectId: fixture.projectId, signal: AbortSignal.timeout(5000),
    capabilities: {invoke: async (name, request) => {
      calls.push({name, request});
      if (name === 'research.knowledge.search') throw new Error('wrong native route');
      if (name === 'research.knowledge.scientificQuery') return nativeQuery;
      if (name === 'research.knowledge.scientificContext') return nativeContext;
      assert.equal(name, 'research.knowledge.context');
      return textValue;
    }}});
  const queryTool = tools.find(tool => tool.name === 'research_search_scientific_knowledge');
  const reader = tools.find(tool => tool.name === 'read_evidence_context');
  const search = await queryTool.invoke({query: 'method overview', documentIds: ['document-1']});
  assert.deepEqual(search, scientificQueryView(nativeQuery));
  const scientificArgs = {view: 'scientific', searchId: search.searchId,
    candidateIds: fixture.context.selectedCandidateIds, budget: fixture.context.budget};
  const textArgs = contextArgs('one');
  assert.deepEqual(await reader.invoke(scientificArgs), scientificContextProjection(nativeContext));
  assert.deepEqual(await reader.invoke(textArgs), {view: 'text', data: textValue});
  assert.equal(takeProposedResearchTool([proposal('text', reader.name, textArgs)],
    {...calls[2], projectId: fixture.projectId}, fixture.scientific).id, 'text');
  assert.equal(takeProposedResearchTool([proposal('science', reader.name, scientificArgs)],
    {...calls[1], projectId: fixture.projectId}, fixture.scientific).id, 'science');
  await assert.rejects(() => reader.invoke({...textArgs, searchId: search.searchId}));
  assert.equal(calls.length, 3);
});

test('scientific quote correlation resolves original UTF-16 source offsets and rejects ambiguous excerpts', t => {
  const fixture = scientificFixture(t), saved = fixture.scientific.contexts.get(fixture.context.id);
  const [sourceId, source] = [...saved.sources][0], text = '🧪', start = source.text.indexOf(text);
  const args = {searchId: fixture.searchId, contextId: fixture.context.id,
    statements: [{id: 'quote', kind: 'quote', sourceId, text}]};
  const native = {search: fixture.search, context: saved.context,
    statements: [{id: 'quote', kind: 'quote', evidenceId: source.evidenceId, text,
      sourceLocator: source.sourceLocator, start, end: start + 2}]};
  const pending = [proposal('quote-exact', 'research_validate_scientific_evidence', args)];
  assert.equal(takeProposedResearchTool(pending, {name: 'research.knowledge.scientificEvidence',
    projectId: fixture.projectId, request: native}, fixture.scientific).id, 'quote-exact');
  source.text = 'same same';
  const ambiguous = proposal('ambiguous', 'research_validate_scientific_evidence', {
    ...args, statements: [{id: 'quote', kind: 'quote', sourceId, text: 'same'}]
  });
  const ambiguousPending = [ambiguous];
  assert.throws(() => takeProposedResearchTool(ambiguousPending, {name: 'research.knowledge.scientificEvidence',
    projectId: fixture.projectId, request: native}, fixture.scientific), /benchmark_research_tool_binding_missing/u);
  assert.deepEqual(ambiguousPending, [ambiguous]);
});

test('scientific handle retention is bounded and cleared at session boundaries', t => {
  const fixture = scientificFixture(t), state = fixture.scientific, firstSearch = fixture.searchId;
  for (let index = 0; index < 9; index++) {
    const query = structuredClone(fixture.query);
    query.query = `method overview ${index}`; query.rounds[0].plan.query = query.query;
    retainScientificToolResult(state, {name: 'research.knowledge.scientificQuery', projectId: fixture.projectId}, query);
  }
  assert.equal(state.searches.size, 8); assert.equal(state.searches.has(firstSearch), false);
  const [, search] = [...state.searches][0];
  for (let index = 0; index < 17; index++) {
    const context = handwrittenContext(search); context.id = sha256(`context-${index}`);
    retainScientificToolResult(state, {name: 'research.knowledge.scientificContext',
      projectId: fixture.projectId, request: {search, candidateIds: context.selectedCandidateIds, budget: context.budget}}, context);
  }
  assert.equal(state.contexts.size, 16); assert.equal(state.contexts.has(sha256('context-0')), false);
  clearScientificToolBindings(state);
  assert.equal(state.searches.size, 0); assert.equal(state.contexts.size, 0);
});

test('a foreign round cannot partially install handles from a rejected native query', t => {
  const fixture = scientificFixture(t), before = [...fixture.scientific.searches];
  const query = structuredClone(fixture.query), first = structuredClone(query.rounds[0]);
  first.plan.query = 'previously unseen valid round';
  const foreign = structuredClone(query.rounds[0]); foreign.plan.scope.projectId = 'foreign-project';
  query.rounds = [first, foreign];
  assert.throws(() => retainScientificToolResult(fixture.scientific,
    {name: 'research.knowledge.scientificQuery', projectId: fixture.projectId}, query),
  /benchmark_scientific_project_mismatch/u);
  assert.deepEqual([...fixture.scientific.searches], before);
});
