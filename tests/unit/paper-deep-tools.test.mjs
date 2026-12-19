import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
let api;
before(async () => {api = await importTypeScriptModule('src/main/plugins/agent/paper-deep-tools.ts',
  {platform: 'node', external: ['@langchain/core/tools'], tempDir: '.runtime/tmp'});});

test('deep generation uses the host; model read pins project and propagates cancellation', async () => {
  const controller = new AbortController(), calls = [];
  const hash = 'a'.repeat(64);
  const job = {id: 'job', generation: 1, status: 'queued', publication: 'unpublished', attempts: 0,
    error: null, createdAt: '2026-11-03T00:00:00.000Z', startedAt: null, publishedAt: null, resultHash: null,
    inputHash: hash, snapshot: {projectId: 'project', aliasesHash: hash, resolution: {aliases: [], targets: []},
      config: {extractorVersion: 'roc-scientific-knowledge/1', promptVersion: 'prompt/1',
        model: {provider: 'fixture', modelId: 'fixture-model-id', model: 'fixture-model', revision: 'revision/1'},
        inputTokens: 16000, batchTokens: 8000},
      source: {generationId: 'source-generation', storageProjectId: 'project', embedding: null,
        chunksHash: hash, relationsHash: hash, ownerHash: hash,
        paperIR: {version: 'roc-paper-ir/2.2', path: 'paper-ir.json', sha256: hash, size: 1, indexedBlocksHash: hash,
          identity: {paperId: 'paper', documentId: 'paper', knowledgeDocumentId: 'knowledge-paper', parseId: 'parse',
            sourceHash: hash, parseHash: hash, parserFingerprint: hash},
          metadata: {title: 'Paper', authors: [], doi: null, year: null, origin: 'library'}}}}};
  const capabilities = {invoke: async (name, request, signal) => {calls.push({name, request, signal}); return job;}};
  const tools = api.createPaperDeepTools({projectId: 'project', signal: controller.signal, capabilities});
  assert.equal(tools.find(tool => tool.name === 'research_request_paper_deep_knowledge'), undefined);
  const read = tools.find(tool => tool.name === 'research_read_paper_deep_knowledge');
  const {createPluginCapabilityAdapter} = await importTypeScriptModule('src/main/ipc/plugin-capability-adapter.ts',
    {platform: 'node', tempDir: '.runtime/tmp'});
  const bridge = createPluginCapabilityAdapter({invokeCapability: capabilities.invoke});
  const request = {documentId: 'paper', purpose: 'writing', question: 'Explain the method assumptions',
    dimensions: ['method'], sectionIds: [], objectIds: []};
  const generated = await bridge.invoke('research.requestPaperDeepKnowledge', [{...request, projectId: 'project'}], 42);
  assert.equal(generated.ok, true);
  assert.deepEqual(generated.data, job);
  assert.equal(calls[0].name, 'research.knowledge.deepRequest');
  assert.equal(calls[0].request.projectId, 'project');
  assert.equal(calls[0].signal, undefined, 'host job is independent of the model run lifetime');
  await assert.rejects(read.invoke({documentId: 'paper', generationId: null, projectId: 'other'}));
  controller.abort();
  await assert.rejects(read.invoke({documentId: 'paper', generationId: null}));
  assert.equal(calls.length, 1);
  assert.deepEqual(tools.map(tool => tool.name).sort(), api.PAPER_DEEP_TOOL_DESCRIPTORS.map(tool => tool.name).sort());
  assert.equal(api.PAPER_DEEP_TOOL_DESCRIPTORS.some(tool => tool.name === 'research_request_paper_deep_knowledge'), false);
  assert.deepEqual(api.PAPER_DEEP_TOOL_DESCRIPTORS.find(tool => tool.name === read.name).executionScopes, ['main', 'subagent']);
});
