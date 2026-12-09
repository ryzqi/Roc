import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
let api;
before(async () => {api = await importTypeScriptModule('src/main/plugins/agent/paper-deep-tools.ts',
  {platform: 'node', external: ['@langchain/core/tools'], tempDir: '.runtime/tmp'});});

test('deep-reading tools pin the project, propagate cancellation and restrict generation to main agent', async () => {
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
  const tools = api.createPaperDeepTools({projectId: 'project', signal: controller.signal,
    capabilities: {invoke: async (name, request, signal) => {calls.push({name, request, signal}); return job;}}});
  const generate = tools.find(tool => tool.name === 'research_request_paper_deep_knowledge');
  const request = {documentId: 'paper', purpose: 'writing', question: 'Explain the method assumptions',
    dimensions: ['method'], sectionIds: [], objectIds: []};
  assert.deepEqual(await generate.invoke(request), job);
  assert.equal(calls[0].name, 'research.knowledge.deepRequest');
  assert.equal(calls[0].request.projectId, 'project');
  assert.equal(calls[0].signal, controller.signal);
  await assert.rejects(generate.invoke({...request, projectId: 'other'}));
  controller.abort();
  await assert.rejects(generate.invoke(request));
  assert.equal(calls.length, 1);
  assert.deepEqual(tools.map(tool => tool.name).sort(), api.PAPER_DEEP_TOOL_DESCRIPTORS.map(tool => tool.name).sort());
  assert.deepEqual(api.PAPER_DEEP_TOOL_DESCRIPTORS.find(tool => tool.name === generate.name).executionScopes, ['main']);
});
