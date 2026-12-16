import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import * as esbuild from 'esbuild';

const source = 'src/main/services/deep-agent/context/context-compaction-pipeline.ts';
const artifactToolSource = 'src/main/services/deep-agent/context/context-artifact-tool.ts';
let directory;
let api;
let artifactToolApi;
let filesystemApi;

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-context-compaction-pipeline-'));
  symlinkSync(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
  const outfile = join(directory, 'context-compaction-pipeline.mjs');
  const artifactToolOutfile = join(directory, 'context-artifact-tool.mjs');
  const filesystemOutfile = join(directory, 'framework-capability-middleware.mjs');
  const bundleOptions = {
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent'
  };
  await Promise.all([
    esbuild.build({...bundleOptions, entryPoints: [source], outfile}),
    esbuild.build({...bundleOptions, entryPoints: [artifactToolSource], outfile: artifactToolOutfile}),
    esbuild.build({...bundleOptions, entryPoints: ['src/main/services/deep-agent/framework-capability-middleware.ts'], outfile: filesystemOutfile})
  ]);
  [api, artifactToolApi, filesystemApi] = await Promise.all([import(outfile), import(artifactToolOutfile), import(filesystemOutfile)]);
});

after(() => rmSync(directory, {recursive: true, force: true}));

function withIteration(message, iteration) {
  message.additional_kwargs = {...message.additional_kwargs, forge_iteration_index: iteration};
  return message;
}

function summary(overrides = {}) {
  return {
    goal: 'Keep the current task coherent.',
    facts: ['A verified fact'],
    decisions: ['Keep the existing boundary'],
    filesTouched: [],
    toolEvidence: [],
    verification: ['The focused check passed'],
    openQuestions: [],
    nextActions: ['Continue with the next task'],
    ...overrides
  };
}

function createFixture({
  messages = [new HumanMessage('Continue the current task.')],
  countTokens = async () => 90,
  summarize = async () => summary(),
  artifactRecoveryEnabled,
  toolResultPersistChars,
  summaryInputTokens = 1000,
  controlState = {
    acceptanceIds: [],
    acceptanceConditions: [],
    pendingEffects: [],
    pendingApprovals: [],
    pendingCorrections: []
  }
} = {}) {
  const events = [];
  const flushes = [];
  const persisted = [];
  const persistedArtifacts = [];
  const storedArtifacts = new Map();
  const artifactStore = {
    persistArtifact(input) {
      persisted.push(input);
      const artifactId = `ctx_artifact_00000000-0000-0000-0000-${String(persisted.length).padStart(12, '0')}`;
      const artifact = {
        artifactId,
        content: input.content,
        kind: input.kind,
        originalChars: input.content.length,
        preview: input.content.slice(0, 80),
        runId: input.runId,
        sha256: String(persisted.length).padStart(64, '0'),
        threadId: input.threadId,
        toolCallId: input.toolCallId ?? null,
        toolName: input.toolName ?? null,
        workspaceHash: input.workspaceHash,
        expiresAt: '2026-10-28T00:00:00.000Z'
      };
      persistedArtifacts.push(artifact);
      storedArtifacts.set(artifactId, artifact);
      return artifact;
    },
    readArtifact({artifactId, expectedSha256, threadId, workspaceHash}) {
      const artifact = storedArtifacts.get(artifactId);
      if (artifact === undefined || artifact.sha256 !== expectedSha256 || artifact.threadId !== threadId || artifact.workspaceHash !== workspaceHash) {
        return null;
      }
      return artifact;
    }
  };
  const input = {
    artifactStore,
    readControlState: () => controlState,
    artifactRecoveryEnabled,
    capacityProfile: {
      contextWindowTokens: 1000,
      modelInputTokens: 100,
      summaryInputTokens,
      reservedOutputTokens: 0,
      systemToolOverheadTokens: 0,
      safetyMarginTokens: 0
    },
    emitEvent: event => events.push(event),
    mode: 'chat',
    model: {invoke: async () => new AIMessage('unused')},
    runId: 'run-1',
    sessionHistory: {recordPreCompactionFlush: record => flushes.push(record)},
    threadId: 'thread-1',
    tokenCounter: {
      countText: async () => ({tokens: 0, estimated: false}),
      countMessages: async () => ({tokens: 0, estimated: false}),
      wasEstimated: () => false
    },
    toolResultPersistChars,
    workspaceHash: 'workspace-hash',
    workspacePath: '/workspace/project',
    messages,
    countTokens,
    summarize
  };
  return {input, events, flushes, persisted, persistedArtifacts, artifactStore};
}

function hasEvent(events, type) {
  return events.some(event => event.type === type);
}

test('summary is skipped below 90 percent and starts at the exact threshold', async () => {
  let belowSummaryCalls = 0;
  const below = createFixture({
    countTokens: async () => 89,
    summarize: async () => { belowSummaryCalls += 1; return summary(); }
  });
  await api.runContextCompaction(below.input);
  assert.equal(belowSummaryCalls, 0);
  assert.equal(hasEvent(below.events, 'context_summary_skipped'), true);
  assert.equal(hasEvent(below.events, 'context_summary_started'), false);

  let thresholdSummaryCalls = 0;
  const atThreshold = createFixture({
    countTokens: async () => 90,
    summarize: async () => { thresholdSummaryCalls += 1; return summary(); }
  });
  await api.runContextCompaction(atThreshold.input);
  assert.equal(thresholdSummaryCalls, 1);
  assert.equal(hasEvent(atThreshold.events, 'context_summary_completed'), true);
  assert.equal(atThreshold.flushes.length, 1);
});

test('deterministic edits keep a short tool result paired and leave caller messages unchanged', async () => {
  const system = new SystemMessage('System context');
  const user = withIteration(new HumanMessage('Keep this user constraint.'), 0);
  const toolCall = withIteration(new AIMessage({
    id: 'assistant-call',
    content: '',
    tool_calls: [{id: 'call-1', name: 'search_docs', args: {query: 'history'}, type: 'tool_call'}]
  }), 0);
  const toolResult = withIteration(new ToolMessage({
    id: 'tool-result',
    tool_call_id: 'call-1',
    name: 'search_docs',
    content: 'A persisted result that must remain paired with its tool call.'
  }), 0);
  const messages = [
    system,
    user,
    toolCall,
    toolResult,
    withIteration(new AIMessage('Older response.'), 1),
    withIteration(new AIMessage('Next response.'), 2),
    withIteration(new AIMessage('Recent response.'), 3),
    withIteration(new AIMessage('Newest response.'), 4)
  ];
  const originalMessages = [...messages];
  let tokenCalls = 0;
  const fixture = createFixture({
    messages,
    countTokens: async () => (++tokenCalls <= 3 ? 100 : 89)
  });

  const compacted = await api.runContextCompaction(fixture.input);
  const callIndex = compacted.indexOf(toolCall);
  assert.notEqual(callIndex, -1);
  assert.strictEqual(compacted[callIndex + 1], toolResult);
  assert.equal(compacted.some(message => message.id === 'tool-result'), true);
  const contract = compacted.find(message => message.id === 'roc-context-contract');
  assert.deepEqual(JSON.parse(String(contract.content)).workspaceVersions, ['workspace-hash']);
  assert.deepEqual(messages, originalMessages);
  assert.equal(hasEvent(fixture.events, 'context_summary_skipped'), true);
});

test('large text content blocks are recoverable while adjacent media blocks remain usable', async () => {
  const largeText = 'Verified PDF evidence with Unicode 汉字.\n'.repeat(1200);
  const image = {type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo='};
  for (const mixed of [false, true]) {
    const blocks = [{type: 'text', text: largeText}, ...(mixed ? [image, {type: 'text', text: 'Image caption.'}] : [])];
    const call = new AIMessage({content: '', tool_calls: [
      {id: 'structured-read', name: 'read_file', args: {file_path: '/workspace/article.pdf'}, type: 'tool_call'}
    ]});
    const original = new ToolMessage({id: 'structured-result', tool_call_id: 'structured-read', name: 'read_file',
      status: 'success', content: blocks, additional_kwargs: {source: 'workspace'}});
    const fixture = createFixture({messages: [new HumanMessage('Review the supplied papers.'), call, original],
      countTokens: async () => 89});
    const compacted = await api.runContextCompaction(fixture.input);
    assert.equal(fixture.persisted.length, 1);
    assert.equal(fixture.persisted[0].content, largeText);
    const retained = compacted.find(message => message.id === original.id);
    assert.ok(ToolMessage.isInstance(retained));
    assert.equal(retained.tool_call_id, original.tool_call_id);
    assert.equal(retained.status, original.status);
    assert.equal(retained.additional_kwargs.source, 'workspace');
    assert.match(JSON.stringify(retained.content), /read_context_artifact/);
    assert.ok(!JSON.stringify(retained.content).includes(largeText));
    if (mixed) {
      assert.deepEqual(retained.content[1], image);
      assert.deepEqual(retained.content[2], {type: 'text', text: 'Image caption.'});
    }
    const artifact = fixture.persistedArtifacts[0];
    const reader = artifactToolApi.createContextArtifactReadTool({artifactStore: fixture.artifactStore,
      threadId: 'thread-1', workspaceHash: 'workspace-hash'});
    let offset = 0, recovered = '';
    while (offset !== null) {
      const page = JSON.parse(await reader.invoke({artifactId: artifact.artifactId, sha256: artifact.sha256, offset, limit: 3000}));
      recovered += page.content;
      offset = page.nextOffset;
    }
    assert.equal(recovered, largeText);
    assert.deepEqual(original.content, blocks);
    assert.equal(hasEvent(fixture.events, 'context_summary_skipped'), true);
  }
});

test('context compaction completes after an empty structured summary and accounts for both calls', async () => {
  const original = [new HumanMessage('Keep the current task coherent.'),
    ...Array.from({length: 8}, (_, index) => new AIMessage(`Historical response ${index}.`)),
    new HumanMessage('Continue the current task.')];
  const fixture = createFixture({messages: original});
  delete fixture.input.summarize;
  const modelCalls = [], usageCalls = [];
  fixture.input.model = {
    withStructuredOutput() {return {async invoke(messages, config) {
      modelCalls.push({method: 'structured', messages, config});
      return {parsed: null, raw: new AIMessage({content: '',
        response_metadata: {finish_reason: 'stop'},
        usage_metadata: {input_tokens: 1393, output_tokens: 1472, total_tokens: 2865}})};
    }};},
    async invoke(messages, config) {
      modelCalls.push({method: 'plain', messages, config});
      return new AIMessage({content: JSON.stringify(summary()),
        usage_metadata: {input_tokens: 1300, output_tokens: 200, total_tokens: 1500}});
    }
  };
  fixture.input.usageObserver = {
    withContextCycle: (_cycleId, invoke) => invoke(),
    async invoke(call) {
      const response = await call.invoke();
      usageCalls.push({purpose: call.purpose, usage: call.responseMessage(response).usage_metadata});
      return response;
    }
  };
  const compacted = await api.runContextCompaction(fixture.input);
  assert.deepEqual(modelCalls.map(call => call.method), ['structured', 'plain']);
  assert.deepEqual(modelCalls[1].messages, modelCalls[0].messages);
  assert.deepEqual(modelCalls[1].config.tags, modelCalls[0].config.tags);
  assert.deepEqual(usageCalls.map(call => [call.purpose, call.usage.total_tokens]), [['summary', 2865], ['summary', 1500]]);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), true);
  assert.equal(hasEvent(fixture.events, 'context_compaction_failed'), false);
  assert.equal(fixture.flushes.length, 1);
  assert.match(fixture.flushes[0].content, /Keep the current task coherent/);
  assert.ok(compacted.some(message => message.additional_kwargs.roc_context_digest));
  assert.ok(compacted.some(message => message.id === 'roc-context-contract'));
  assert.equal(original.length, 10);
});

test('summary failure stops execution and preserves original evidence for retry', async () => {
  const largeResult = 'search result '.repeat(400);
  const toolCall = new AIMessage({
    id: 'assistant-call',
    content: '',
    tool_calls: [{id: 'call-large', name: 'search_docs', args: {query: 'source'}, type: 'tool_call'}]
  });
  const toolResult = new ToolMessage({
    id: 'large-tool-result',
    tool_call_id: 'call-large',
    name: 'search_docs',
    content: largeResult
  });
  let summaryInput;
  const fixture = createFixture({
    messages: [
      new SystemMessage('System context'),
      new HumanMessage('Preserve the source evidence.'),
      toolCall,
      toolResult,
      new HumanMessage('Continue after checking the source.')
    ],
    countTokens: async () => 90,
    toolResultPersistChars: 100,
    summarize: async input => {
      summaryInput = input;
      throw new Error('context_summary_failed');
    }
  });

  await assert.rejects(api.runContextCompaction(fixture.input), /context_summary_failed/u);
  assert.equal(fixture.persisted.length, 1);
  assert.equal(fixture.persisted[0].kind, 'tool_result');
  assert.equal(fixture.persisted[0].toolCallId, 'call-large');
  assert.equal(summaryInput.artifactReferences.length, 1);
  const readArtifact = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore,
    threadId: 'thread-1',
    workspaceHash: 'workspace-hash'
  });
  const reference = fixture.persistedArtifacts[0];
  const firstSlice = JSON.parse(await readArtifact.invoke({artifactId: reference.artifactId, sha256: reference.sha256}));
  assert.equal(firstSlice.complete, false);
  assert.equal(firstSlice.nextOffset, firstSlice.content.length);
  const finalSlice = JSON.parse(await readArtifact.invoke({
    artifactId: reference.artifactId,
    sha256: reference.sha256,
    offset: firstSlice.nextOffset,
    limit: 12_000
  }));
  assert.equal(finalSlice.complete, true);
  assert.equal(firstSlice.content + finalSlice.content, largeResult);
  assert.equal(hasEvent(fixture.events, 'context_tool_result_persisted'), true);
  assert.equal(hasEvent(fixture.events, 'context_compaction_failed'), true);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
  assert.equal(fixture.flushes.length, 0);
  assert.equal(String(toolResult.content), largeResult);
});

test('framework preserves oversized results for Roc scoped artifact recovery without writing unsupported routes', async () => {
  const content = '完整 source evidence 🧪\n'.repeat(5000);
  const writes = [];
  const middleware = filesystemApi.createCapabilityFilesystemMiddleware({
    write: async path => { writes.push(path); return {error: 'unsupported_route'}; }
  }, [], {tools: [{modelVisibleName: 'read_file', executionScopes: ['main']}]}, 'main');
  const original = new ToolMessage({
    id: 'large-result', tool_call_id: 'call-large', name: 'search_docs', content,
    status: 'success', additional_kwargs: {source: 'fixture'}
  });
  const forwarded = await middleware.wrapToolCall({
    toolCall: {name: 'search_docs', id: 'call-large', args: {}}, state: {}, runtime: {}
  }, async () => original);
  assert.ok(forwarded === original, 'framework must retain the original ToolMessage for Roc compaction');
  assert.deepEqual(writes, []);
  const fixture = createFixture({
    messages: [new HumanMessage('Inspect the source.'), new AIMessage({content: '',
      tool_calls: [{id: 'call-large', name: 'search_docs', args: {}, type: 'tool_call'}]}), forwarded],
    countTokens: async () => 89
  });
  const compacted = await api.runContextCompaction(fixture.input);
  assert.equal(fixture.persisted.length, 1);
  assert.ok(fixture.persisted[0].content === content);
  const reference = fixture.persistedArtifacts[0];
  const result = compacted.find(message => message.id === original.id);
  assert.match(result.content, /read_context_artifact/);
  assert.equal(result.tool_call_id, original.tool_call_id);
  assert.equal(result.status, original.status);
  const reader = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore, threadId: 'thread-1', workspaceHash: 'workspace-hash'
  });
  let recovered = '', offset = 0;
  while (offset !== null) {
    const page = JSON.parse(await reader.invoke({artifactId: reference.artifactId, sha256: reference.sha256, offset}));
    assert.ok(page.content.length <= 4000);
    assert.equal(page.offset, offset);
    assert.equal(page.nextOffset, page.complete ? null : offset + page.content.length);
    recovered += page.content;
    offset = page.nextOffset;
  }
  assert.ok(recovered === content, 'UTF-16 pagination must reconstruct the complete result');
});

test('disabled artifact recovery keeps the complete tool result in memory', async () => {
  const largeResult = 'complete tool result '.repeat(200);
  const toolResult = new ToolMessage({
    id: 'large-tool-result',
    tool_call_id: 'call-large',
    name: 'search_docs',
    content: largeResult
  });
  const fixture = createFixture({
    messages: [new HumanMessage('Retain this result.'), toolResult],
    countTokens: async () => 89,
    artifactRecoveryEnabled: false,
    toolResultPersistChars: 10
  });
  const compacted = await api.runContextCompaction(fixture.input);
  assert.equal(fixture.persisted.length, 0);
  assert.equal(compacted.some(message => message.id === 'large-tool-result' && message.content === largeResult), true);
  assert.equal(hasEvent(fixture.events, 'context_summary_skipped'), true);
});

test('summary pins old user constraints and runtime facts while enforcing the hard budget', async () => {
  const firstConstraint = new HumanMessage('Never change the public API.');
  const oldConstraint = new HumanMessage('Preserve the original data format.');
  const messages = [
    new SystemMessage('System context'),
    firstConstraint,
    withIteration(new AIMessage('Old response 0.'), 0),
    oldConstraint,
    withIteration(new AIMessage('Old response 1.'), 1),
    withIteration(new AIMessage('Old response 2.'), 2),
    withIteration(new AIMessage('Old response 3.'), 3),
    withIteration(new AIMessage('Old response 4.'), 4),
    withIteration(new AIMessage('Old response 5.'), 5),
    withIteration(new AIMessage('Recent response 6.'), 6),
    new HumanMessage('Continue with the approved implementation.'),
    withIteration(new AIMessage('Recent response 7.'), 7)
  ];
  const controlState = {
    acceptanceIds: ['acceptance-7'],
    acceptanceConditions: [{ id: 'acceptance-7', description: 'Keep the final report within the approved scope.' }],
    pendingEffects: ['effect-3'],
    pendingApprovals: ['approval-2'],
    pendingCorrections: [{ id: 'correction-4', content: 'Use the corrected workspace root.' }]
  };
  const fixture = createFixture({
    messages,
    countTokens: async inputMessages => inputMessages.some(message => message.id === 'roc-context-contract')
      ? inputMessages.length * 20
      : 90,
    controlState
  });

  const compacted = await api.runContextCompaction(fixture.input);
  const contract = compacted.find(message => message.id === 'roc-context-contract');
  assert.ok(contract, 'runtime contract should survive summary and hard-limit compaction');
  const contractData = JSON.parse(String(contract.content));
  assert.deepEqual(contractData.userConstraints, ['Preserve the original data format.']);
  assert.deepEqual(contractData.acceptanceIds, ['acceptance-7']);
  assert.deepEqual(contractData.acceptanceConditions, [{ id: 'acceptance-7', description: 'Keep the final report within the approved scope.' }]);
  assert.deepEqual(contractData.pendingEffects, ['effect-3']);
  assert.deepEqual(contractData.pendingApprovals, ['approval-2']);
  assert.deepEqual(contractData.pendingCorrections, [{ id: 'correction-4', content: 'Use the corrected workspace root.' }]);
  assert.deepEqual(contractData.workspaceVersions, ['workspace-hash']);
  const compactedEvent = fixture.events.find(event => event.type === 'context_summary_completed');
  assert.equal(compactedEvent.contractAudit.acceptanceConditionCount, 1);
  assert.equal(compactedEvent.contractAudit.pendingCorrectionCount, 1);
  assert.equal(JSON.stringify(fixture.events).includes('Use the corrected workspace root.'), false);
  assert.ok(compacted.includes(firstConstraint));
  assert.ok(compacted.some(message => message.id === 'roc-context-contract'));
  assert.ok(compacted.length <= 5, 'the hard limit should remove unprotected history');
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), true);
  assert.equal(hasEvent(fixture.events, 'context_compaction_failed'), false);
  assert.equal(fixture.flushes.length, 1);
  assert.equal(fixture.flushes[0].threadId, 'thread-1');
});

test('protected context that alone exceeds the hard budget fails explicitly', async () => {
  const fixture = createFixture({
    messages: [new SystemMessage('Protected system context.'), new HumanMessage('Protected user request.')],
    countTokens: async inputMessages => inputMessages.some(message => message.id === 'roc-context-contract') ? 200 : 90,
    controlState: {
      acceptanceIds: ['acceptance-9'],
      acceptanceConditions: [{ id: 'acceptance-9', description: 'Preserve the required contract.' }],
      pendingEffects: [],
      pendingApprovals: [],
      pendingCorrections: []
    }
  });
  await assert.rejects(api.runContextCompaction(fixture.input), /context_window_exceeded/u);
  assert.equal(hasEvent(fixture.events, 'context_compaction_failed'), true);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
});

test('non-recoverable summary errors remain visible to the caller', async () => {
  const fixture = createFixture({
    countTokens: async () => 90,
    summarize: async () => { throw new Error('summary_state_corrupt'); }
  });
  await assert.rejects(api.runContextCompaction(fixture.input), /summary_state_corrupt/u);
  assert.equal(hasEvent(fixture.events, 'context_compaction_failed'), true);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
  assert.equal(fixture.flushes.length, 0);
});

test('lossy summary rejects bounded-contract overflow instead of dropping required user constraints', async () => {
  const messages = [
    new HumanMessage({ id: 'goal', content: 'Complete the bounded task without dropping requirements.' }),
    ...Array.from({ length: 140 }, (_, index) => new HumanMessage({
      id: `required-${index}`,
      content: `Required user constraint ${index}.`
    })),
    ...Array.from({ length: 6 }, (_, index) => new AIMessage({
      id: `recent-${index}`,
      content: 'Recent unprotected assistant notes.'
    }))
  ];
  const originalMessages = [...messages];
  let summaryCalls = 0;
  const fixture = createFixture({
    messages,
    countTokens: async () => 90,
    summarize: async () => {
      summaryCalls++;
      return summary({ facts: [], decisions: [], verification: [], nextActions: [] });
    }
  });

  await assert.rejects(api.runContextCompaction(fixture.input), /context_contract_required_data_lost/u);
  assert.equal(summaryCalls, 1);
  const deterministicEvent = fixture.events.find(event => event.type === 'context_deterministic_compacted');
  assert.equal(deterministicEvent.contractAudit.missingConstraintCount, 0);
  const failureEvent = fixture.events.find(event => event.type === 'context_compaction_failed');
  assert.ok(failureEvent, 'contract loss must emit a failure diagnostic');
  assert.equal(failureEvent.stage, 'summary');
  assert.equal(failureEvent.contractAudit.missingConstraintCount, 11);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
  assert.equal(fixture.flushes.length, 0);
  assert.deepEqual(messages, originalMessages);
});

test('an old pending approval call and its completed sibling survive both compaction passes and resume', async () => {
  let tokenCalls = 0;
  const pending = withIteration(new AIMessage({id: 'pending', content: '', tool_calls: [
    {id: 'complete', name: 'read_source', args: {}, type: 'tool_call'},
    {id: 'approval', name: 'write_file', args: {path: 'result.txt'}, type: 'tool_call'}
  ]}), 0);
  const sibling = withIteration(new ToolMessage({id: 'sibling', tool_call_id: 'complete', content: 'source receipt'}), 0);
  const fixture = createFixture({messages: [new HumanMessage('Wait for my approval.'), pending, sibling,
    ...Array.from({length: 20}, (_, i) => withIteration(new AIMessage(`Unprotected turn ${i}`), i + 1))],
    controlState: {acceptanceIds: [], acceptanceConditions: [], pendingEffects: [], pendingApprovals: ['approval'], pendingCorrections: []},
    countTokens: async () => ++tokenCalls <= 3 ? 89 : 90});
  const compacted = await api.runContextCompaction(fixture.input);
  assert.ok(compacted.includes(pending));
  assert.ok(compacted.includes(sibling));
  assert.ok(compacted.indexOf(sibling) > compacted.indexOf(pending));
  const resumed = await api.runContextCompaction({...fixture.input, messages: compacted, countTokens: async () => 89});
  assert.ok(resumed.includes(pending));
  assert.ok(resumed.includes(sibling));
  const completed = fixture.events.find(event => event.type === 'context_summary_completed');
  assert.equal(completed.record.reason, 'context_pressure');
  assert.match(completed.record.sourceHash, /^[a-f0-9]{64}$/);
  assert.match(completed.record.summaryHash, /^[a-f0-9]{64}$/);
  assert.ok(completed.record.artifactRefs.length > 0);
  assert.deepEqual(completed.record.risks, ['lossy_summary']);
});

test('resume rereads original evidence and missing content cannot be replaced by a summary', async () => {
  const fixture = createFixture({messages: [new HumanMessage('Check the original source.'),
    new AIMessage({content: '', tool_calls: [{id: 'source', name: 'read_source', args: {}, type: 'tool_call'}]}),
    new ToolMessage({tool_call_id: 'source', content: 'source evidence '.repeat(100)})],
    toolResultPersistChars: 100, countTokens: async () => 89});
  const compacted = await api.runContextCompaction(fixture.input);
  assert.ok(fixture.persistedArtifacts.length > 0);
  const restoredStore = {...fixture.artifactStore, readArtifact: () => null};
  await assert.rejects(api.runContextCompaction({...fixture.input, artifactStore: restoredStore,
    messages: compacted, toolResultPersistChars: 100_000}), /context_evidence_unverifiable/);
  const failure = fixture.events.find(event => event.type === 'context_compaction_failed');
  assert.deepEqual(failure.record.risks, ['evidence_unverifiable']);
  assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
});

test('repeated compaction indexes old evidence and still checks every archived leaf on resume', async () => {
  const fixture = createFixture();
  let messages = fixture.input.messages;
  for (let cycle = 0; cycle < 60; cycle++) {
    messages = await api.runContextCompaction({...fixture.input, messages: [...messages,
      ...Array.from({length: 7}, (_, i) => new AIMessage(`Observation ${cycle}.${i}`))]});
  }
  const locators = JSON.parse(messages.find(m => m.id === 'roc-context-contract').content).sourceSpans;
  assert.ok(locators.length <= 32);
  assert.ok(locators.some(locator => locator.includes('source: summary_index:')));
  const reader = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore, threadId: 'thread-1', workspaceHash: 'workspace-hash'
  });
  const recovered = new Set();
  const pending = [...locators];
  while (pending.length) {
    const lines = pending.pop().split('\n');
    const artifactId = lines[1].slice('artifactId: '.length), sha256 = lines[2].slice('sha256: '.length);
    assert.ok(!recovered.has(artifactId), 'a source should have one path through the index');
    recovered.add(artifactId);
    let content = '', offset = 0, page;
    do {
      page = JSON.parse(await reader.invoke({artifactId, sha256, offset}));
      content += page.content;
      offset = page.nextOffset;
    } while (!page.complete);
    if (page.kind === 'summary_index') pending.push(...JSON.parse(content));
  }
  assert.equal(recovered.size, fixture.persistedArtifacts.length);
  const event = fixture.events.at(-1);
  assert.equal(event.contractAudit.missingEvidenceLocatorCount, 0);
  assert.equal(event.record.artifactRefs.length, locators.length);
  const missing = fixture.persistedArtifacts[0];
  const store = {...fixture.artifactStore, readArtifact: req =>
    req.artifactId === missing.artifactId ? null : fixture.artifactStore.readArtifact(req)};
  await assert.rejects(api.runContextCompaction({...fixture.input, messages, artifactStore: store}),
    /context_evidence_unverifiable/);
  assert.equal(fixture.flushes.length, 60);
});

test('deterministic compaction archives old paired text and text blocks once, retaining siblings and media', async () => {
  const parent = withIteration(new AIMessage({content: '', tool_calls: ['a', 'b'].map(id =>
    ({id, name: 'read_file', args: {file_path: id}, type: 'tool_call'}))}), 0);
  const media = {type: 'image_url', image_url: {url: 'https://example.invalid/file.png'}};
  const large = 'evidence record '.repeat(1100);
  const results = ['a', 'b'].map(id => withIteration(new ToolMessage({id, tool_call_id: id, name: 'read_file',
    status: id === 'a' ? 'error' : 'success', content: id === 'a' ? large : [{type: 'text', text: large}, media]}), 0));
  const tail = [withIteration(new AIMessage('recent'), 1), withIteration(new AIMessage('latest'), 2)];
  const fixture = createFixture({messages: [new HumanMessage('Compare.'), parent, ...results, ...tail],
    countTokens: async ms => ms.some(m => results.includes(m)) ? 98 : 45,
    summarize: () => assert.fail('sufficient deterministic savings must skip summarization')});
  const compacted = await api.runContextCompaction(fixture.input);
  const pair = compacted.slice(compacted.indexOf(parent) + 1, compacted.indexOf(parent) + 3);
  assert.deepEqual(pair.map(m => [m.id, m.tool_call_id, m.status]), [['a', 'a', 'error'], ['b', 'b', 'success']]);
  assert.deepEqual(pair[1].content[1], media);
  assert.equal(fixture.persisted.length, 2);
  for (const [i, artifact] of fixture.persistedArtifacts.entries()) {
    assert.equal(artifact.content, large);
    assert.ok(JSON.stringify(pair[i].content).includes(artifact.artifactId));
  }
  assert.ok(fixture.events.find(e => e.type === 'context_deterministic_compacted').removedChars > 20000);
  assert.equal(results[0].content, large);
  assert.equal(results[1].content[0].text, large);
  await api.runContextCompaction({...fixture.input, messages: compacted, countTokens: async () => 85});
  assert.equal(fixture.persisted.length, 2, 'avoid re-archiving references on later turns');
});

test('summary tail keeps every result when the cutoff starts inside a parallel tool group', async () => {
  const call = new AIMessage({id: 'parallel', content: '', tool_calls: [
    {id: 'first', name: 'read_file', args: {path: 'a'}, type: 'tool_call'},
    {id: 'second', name: 'read_file', args: {path: 'b'}, type: 'tool_call'}
  ]});
  const first = new ToolMessage({id: 'first-result', tool_call_id: 'first', content: 'First source.'});
  const second = new ToolMessage({id: 'second-result', tool_call_id: 'second', content: 'Second source.'});
  const fixture = createFixture({messages: [new HumanMessage('Compare both sources.'), call, first, second,
    ...Array.from({length: 5}, (_, i) => new AIMessage(`Later observation ${i}.`))]});
  const compacted = await api.runContextCompaction(fixture.input);
  assert.ok(compacted.includes(call));
  for (const result of [first, second]) {
    assert.ok(compacted.includes(result), `retained parallel call needs ${result.tool_call_id}`);
    assert.ok(compacted.indexOf(result) > compacted.indexOf(call));
  }
});

test('repeated summarization supplies the previous digest as attributed history', async () => {
  const fixture = createFixture({messages: [new HumanMessage('Finish the existing report.'),
    ...Array.from({length: 10}, (_, i) => new AIMessage(`Old observation ${i}.`))],
    summarize: async () => summary({facts: ['A hard-won observation from the oldest context.']})});
  const first = await api.runContextCompaction(fixture.input);
  let nextInput;
  await api.runContextCompaction({...fixture.input, messages: [...first,
    ...Array.from({length: 8}, (_, i) => new AIMessage(`New observation ${i}.`)),
    new HumanMessage('Continue the report.')], summarize: async input => {nextInput = input; return summary();}});
  const prior = nextInput.messages.filter(message => message.additional_kwargs.roc_context_digest);
  assert.equal(prior.length, 1);
  assert.match(prior[0].content, /hard-won observation/);
  const transcript = fixture.persisted.filter(artifact => artifact.kind === 'transcript').at(-1);
  assert.match(transcript.content, /hard-won observation/);
});

test('deterministic refresh does not replace observations retained by the preceding summary', async () => {
  const fixture = createFixture({messages: [new HumanMessage('Continue the investigation.'),
    ...Array.from({length: 10}, (_, i) => new AIMessage(`Old observation ${i}.`))],
    summarize: async () => summary({facts: Array.from({length: 12}, (_, i) => `Saved observation ${i}.`)})});
  const first = await api.runContextCompaction(fixture.input);
  const oldDigest = first.find(message => message.additional_kwargs.roc_context_digest);
  const beforeContent = oldDigest.content;
  const input = [...first, withIteration(new AIMessage('Decision: Use the safe boundary.'), 0),
    ...Array.from({length: 5}, (_, i) => withIteration(new AIMessage(`Recent step ${i}.`), i + 1))];
  const compacted = await api.runContextCompaction({...fixture.input, messages: input, countTokens: async () => 89});
  const retained = compacted.find(message => message.additional_kwargs.roc_context_digest);
  for (let i = 0; i < 12; i++) assert.ok(retained.content.includes(`Saved observation ${i}.`));
  assert.equal(oldDigest.content, beforeContent, 'deterministic editing must not mutate the previous checkpoint');
});

test('repeated deterministic refreshes keep legacy model observations and a bounded recent hint set', async () => {
  // The previous model checkpoint used only roc_context_digest metadata.
  const observations = Array.from({length: 12}, (_, i) => `Model observation ${i}: exact  spacing.\nReceipt kept.`);
  const fixture = createFixture({messages: [new HumanMessage('Continue the report.')],
    summarize: async () => summary({facts: observations})});
  const first = await api.runContextCompaction(fixture.input);
  let digest = first.find(message => message.additional_kwargs.roc_context_digest);
  const stable = [...digest.additional_kwargs.roc_context_digest.facts];
  assert.deepEqual(stable, ['Current goal: Keep the current task coherent.', ...observations]);

  // Each cycle supplies a different eligible hint; original hint messages may
  // already have been dropped. Carry precisely the checkpointed digest forward.
  for (let i = 0; i < 20; i++) {
    const messages = [fixture.input.messages[0], digest,
      withIteration(new AIMessage(`Fact: Deterministic hint ${i}.\nNext: Follow-up ${i}.`), 0),
      ...Array.from({length: 4}, (_, j) => withIteration(new AIMessage(`Recent step ${i}:${j}.`), j + 1))];
    const compacted = await api.runContextCompaction({...fixture.input, messages, countTokens: async () => 89});
    digest = compacted.find(message => message.additional_kwargs.roc_context_digest);
    // Rehydrate a new message between refreshes: no in-memory identity or
    // WeakMap state can identify which entries are stable and which are hints.
    digest = new AIMessage({id: digest.id, content: digest.content,
      additional_kwargs: structuredClone(digest.additional_kwargs)});
  }
  assert.deepEqual(digest.additional_kwargs.roc_context_digest.facts, [
    ...stable, ...Array.from({length: 8}, (_, i) => `Deterministic hint ${i + 12}.`)
  ]);
  assert.deepEqual(digest.additional_kwargs.roc_context_digest.nextActions, [
    'Continue with the next task', ...Array.from({length: 8}, (_, i) => `Follow-up ${i + 12}.`)
  ]);
});

test('over-budget summaries retain the previous digest and the most recent complete history', async () => {
  const marker = 'The previous compaction retained this unique observation.';
  const fixture = createFixture({messages: [new HumanMessage('Write the existing report.')],
    summarize: async () => summary({facts: [marker]})});
  const first = await api.runContextCompaction(fixture.input);
  let nextInput;
  const result = await api.runContextCompaction({...fixture.input, messages: [...first,
    ...Array.from({length: 8}, (_, i) => new AIMessage(`New observation ${i}.`))],
    countTokens: async messages => {
      if (messages[0]?.type !== 'system') return 90;
      const envelope = JSON.parse(messages[1].content);
      return envelope.messages.length > 2 ? 1_500 : 500;
    },
    summarize: async input => {nextInput = input; return summary();}
  });
  assert.equal(nextInput.messages.length, 2);
  assert.ok(nextInput.messages[0].content.includes(marker));
  assert.equal(nextInput.messages[1].content, 'New observation 1.', 'the newest six remain outside the summary');
  const transcript = fixture.persistedArtifacts.filter(artifact => artifact.kind === 'transcript').at(-1);
  assert.ok(nextInput.artifactReferences.some(locator => locator.includes(transcript.artifactId)));
  const contract = JSON.parse(result.find(message => message.id === 'roc-context-contract').content);
  assert.ok(contract.sourceSpans.some(locator => locator.includes(transcript.artifactId)));
  const reader = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore, threadId: 'thread-1', workspaceHash: 'workspace-hash'
  });
  const recovered = JSON.parse(await reader.invoke({artifactId: transcript.artifactId, sha256: transcript.sha256}));
  assert.equal(recovered.complete, true);
  const priorDigest = JSON.parse(recovered.content).find(message => message.id === 'roc-context-digest');
  assert.ok(priorDigest.content.includes(marker));
});

test('an oversized previous digest keeps goal, decisions, blockers and next actions with a recoverable full copy', async () => {
  const largeFact = 'Archived proof '.repeat(1600);
  const fixture = createFixture({messages: [new HumanMessage('Write a report.')],
    summarize: async () => summary({goal: 'Review results', facts: [largeFact], decisions: ['Exclude duplicates'],
      openQuestions: ['Check compiler'], nextActions: ['Report pending checks']})});
  const first = await api.runContextCompaction(fixture.input);
  let prompt;
  const result = await api.runContextCompaction({...fixture.input, messages: [...first,
    ...Array.from({length: 8}, (_, i) => new AIMessage(`New observation ${i}.`))],
    capacityProfile: {...fixture.input.capacityProfile, summaryInputTokens: 3000},
    countTokens: async messages => {
      if (messages[0]?.type !== 'system') return 90;
      prompt = JSON.parse(messages[1].content);
      return messages[1].content.length;
    },
    summarize: async input => {
      assert.ok(input.estimatedInputTokens <= 3000);
      const previous = prompt.messages.find(message => message.id === 'roc-context-digest');
      for (const marker of ['Review results', 'Exclude duplicates', 'Check compiler', 'Report pending checks']) {
        assert.ok(previous.content.includes(marker), marker);
      }
      assert.equal(prompt.messages.at(-1).content, 'New observation 1.');
      return summary();
    }
  });
  const original = fixture.persistedArtifacts.at(-1);
  assert.ok(original.content.includes(largeFact));
  assert.ok(result.find(m => m.id === 'roc-context-contract').content.includes(original.artifactId));
});

test('lossy summaries keep observed write receipts and missing prerequisites despite a huge latest tool group', async () => {
  const source = 'irrelevant '.repeat(4500);
  const history = [
    new HumanMessage('Write the review.'),
    new AIMessage({content: '', tool_calls: [
      {id: 'save', name: 'write_file', args: {file_path: '/workspace/main.tex', content: source}},
      {id: 'failed', name: 'write_file', args: {file_path: '/workspace/failed.tex'}}
    ]}),
    new ToolMessage({tool_call_id: 'save', name: 'write_file', content: "Successfully wrote to '/workspace/main.tex'"}),
    new ToolMessage({tool_call_id: 'failed', name: 'write_file', content: 'write failed', status: 'error'}),
    new AIMessage({content: '', tool_calls: [{id: 'check', name: 'run_isolated_read_command', args: {}}]}),
    new ToolMessage({tool_call_id: 'check', name: 'run_isolated_read_command',
      content: JSON.stringify({result: {output: 'xelatex not found', exitCode: 0}})}),
    new AIMessage({content: '', tool_calls: [{id: 'read', name: 'read_file', args: {file_path: 'big.pdf'}}]}),
    new ToolMessage({tool_call_id: 'read', name: 'read_file', content: [{type: 'text', text: source}]}),
    ...Array.from({length: 6}, () => new AIMessage('recent'))
  ];
  let prompt;
  const fixture = createFixture({messages: history, toolResultPersistChars: 100000, summaryInputTokens: 6000,
    countTokens: async ms => {
      if (ms[0]?.type !== 'system') return 95;
      prompt = JSON.parse(ms[1].content);
      return ms[1].content.length;
    }, summarize: async info => {
      assert.ok(info.estimatedInputTokens <= 6000);
      assert.ok(prompt.messages.length > 0);
      assert.match(JSON.stringify(prompt), /main\.tex/);
      assert.match(JSON.stringify(prompt), /xelatex not found/);
      return summary();
    }});
  const result = await api.runContextCompaction(fixture.input);
  const digest = result.find(m => m.id === 'roc-context-digest').additional_kwargs.roc_context_digest;
  assert.ok(digest.filesTouched.includes('/workspace/main.tex'));
  assert.ok(!digest.filesTouched.includes('/workspace/failed.tex'));
  assert.match(digest.verifications.join(' '), /xelatex not found/);
  assert.ok(fixture.persisted[0].content.includes(source));
  const next = await api.runContextCompaction({...fixture.input, messages: [...result,
    ...Array.from({length: 8}, () => new AIMessage('new observation'))], summarize: async () => summary()});
  const retained = next.find(m => m.id === 'roc-context-digest').additional_kwargs.roc_context_digest;
  assert.ok(retained.filesTouched.includes('/workspace/main.tex'));
  assert.match(retained.verifications.join(' '), /xelatex not found/);
});

test('a prerequisite observed beyond an archived preview survives a later summary', async () => {
  const name = 'run_isolated_read_command';
  const content = JSON.stringify({result: {output: `${'listing '.repeat(1500)}\nxelatex not found`, exitCode: 1}});
  const fixture = createFixture({messages: [
    new HumanMessage('Verify the report.'),
    withIteration(new AIMessage({content: '', tool_calls: [{name, id: 'check', args: {}}]}), 0),
    withIteration(new ToolMessage({name, tool_call_id: 'check', content}), 0),
    withIteration(new AIMessage('Next step'), 1),
    withIteration(new AIMessage('Latest'), 2)
  ], countTokens: async () => 70});
  const first = await api.runContextCompaction(fixture.input);
  assert.equal(fixture.flushes.length, 0);
  assert.equal(fixture.persisted[0].content, content);
  assert.doesNotMatch(first.find(m => m.tool_call_id === 'check').text, /xelatex/);
  const result = await api.runContextCompaction({...fixture.input, messages: first, countTokens: async () => 90,
    summarize: async input => {
      assert.match(input.progress.observations.join(' '), /xelatex not found/);
      return summary();
    }});
  assert.match(result.find(m => m.id === 'roc-context-digest').text, /xelatex not found/);
});

test('hard-limit shedding archives complete recent groups and verifies the final context contract', async () => {
  const user = new HumanMessage({id: 'active-user', content: 'Keep the pending approval intact.'});
  const pending = withIteration(new AIMessage({id: 'pending', content: '', tool_calls: [
    {id: 'already-read', name: 'read_file', args: {}, type: 'tool_call'},
    {id: 'awaiting-approval', name: 'write_file', args: {}, type: 'tool_call'}
  ]}), 0);
  const pendingSibling = withIteration(new ToolMessage({id: 'pending-sibling',
    tool_call_id: 'already-read', content: 'Original receipt of the pending group.'}), 0);
  const parallel = withIteration(new AIMessage({id: 'closed-recent', content: '', tool_calls: [
    {id: 'source-a', name: 'read_file', args: {path: 'a'}, type: 'tool_call'},
    {id: 'source-b', name: 'read_file', args: {path: 'b'}, type: 'tool_call'}
  ]}), 2);
  const sourceA = withIteration(new ToolMessage({id: 'source-a-result', tool_call_id: 'source-a',
    content: 'Exact first result.', status: 'success'}), 2);
  const sourceB = withIteration(new ToolMessage({id: 'source-b-result', tool_call_id: 'source-b',
    content: 'Exact second result, including the error.', status: 'error'}), 2);
  const latest = withIteration(new AIMessage({id: 'latest-recent', content: 'Most recent short note.'}), 3);
  const messages = [user, pending, pendingSibling, parallel, sourceA, sourceB, latest];
  const fixture = createFixture({messages,
    controlState: {acceptanceIds: [], acceptanceConditions: [], pendingEffects: ['write-checkpoint'],
      pendingApprovals: ['awaiting-approval'], pendingCorrections: []},
    countTokens: async messages => {
      if (!messages.some(message => message.additional_kwargs.roc_context_digest)) return 90;
      const contract = messages.find(message => message.id === 'roc-context-contract');
      if (contract === undefined) return 20; // flush token accounting measures the digest alone
      return 60 + (messages.includes(parallel) ? 90 : 0) + (messages.includes(latest) ? 20 : 0)
        + JSON.parse(contract.content).sourceSpans.length * 10;
    }});

  const compacted = await api.runContextCompaction(fixture.input);
  for (const retained of [user, pending, pendingSibling, latest]) assert.ok(compacted.includes(retained));
  for (const removed of [parallel, sourceA, sourceB]) assert.ok(!compacted.includes(removed));
  const contract = JSON.parse(compacted.find(message => message.id === 'roc-context-contract').content);
  assert.deepEqual(contract.pendingApprovals, ['awaiting-approval']);
  assert.deepEqual(contract.pendingEffects, ['write-checkpoint']);
  assert.equal(fixture.persistedArtifacts.length, 1, 'archive recent tool data only when hard shedding occurs');
  const archive = fixture.persistedArtifacts[0];
  assert.equal(archive.kind, 'transcript');
  assert.equal(contract.sourceSpans.length, 1);
  assert.ok(contract.sourceSpans[0].includes(archive.artifactId));
  const reader = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore, threadId: 'thread-1', workspaceHash: 'workspace-hash'
  });
  const recovered = JSON.parse(await reader.invoke({artifactId: archive.artifactId, sha256: archive.sha256}));
  assert.equal(recovered.complete, true);
  const transcript = JSON.parse(recovered.content);
  assert.deepEqual(transcript.filter(message => ['closed-recent', 'source-a-result', 'source-b-result'].includes(message.id))
    .map(message => [message.id, message.content, message.tool_call_id, message.tool_status]), [
    ['closed-recent', '', undefined, undefined],
    ['source-a-result', sourceA.content, 'source-a', 'success'],
    ['source-b-result', sourceB.content, 'source-b', 'error']
  ]);
  assert.deepEqual(transcript.find(message => message.id === 'closed-recent').tool_calls, parallel.tool_calls);
  assert.ok(!transcript.some(message => message.id === 'pending' || message.id === 'pending-sibling'));
  const event = fixture.events.find(event => event.type === 'context_summary_completed');
  assert.equal(event.inputTokens, 90);
  assert.equal(event.contractAudit.evidenceLocatorCount, 1);
  assert.equal(event.contractAudit.missingPendingApprovalCount, 0);
  assert.deepEqual(event.record.artifactRefs, [{artifactId: archive.artifactId, sha256: archive.sha256}]);
  assert.deepEqual(messages, [user, pending, pendingSibling, parallel, sourceA, sourceB, latest]);
});

test('hard-limit shedding never commits a flush without a usable in-budget recovery locator', async t => {
  for (const scenario of ['disabled', 'persistence-failed', 'out-of-scope', 'reference-over-budget']) {
    await t.test(scenario, async () => {
      const user = new HumanMessage({id: 'user', content: 'Continue this task.'});
      const recent = new AIMessage({id: 'recent', content: 'Important unsummarized recent result.'});
      const fixture = createFixture({messages: [user, recent], artifactRecoveryEnabled: scenario !== 'disabled',
        countTokens: async messages => {
          if (!messages.some(message => message.additional_kwargs.roc_context_digest)) return 90;
          if (messages.includes(recent)) return 130;
          const contract = messages.find(message => message.id === 'roc-context-contract');
          return scenario === 'reference-over-budget' && contract !== undefined &&
            JSON.parse(contract.content).sourceSpans.length > 0 ? 101 : 80;
        }});
      if (scenario === 'persistence-failed') {
        fixture.artifactStore.persistArtifact = () => { throw new Error('context_artifact_write_failed'); };
      }
      if (scenario === 'out-of-scope') fixture.artifactStore.readArtifact = () => null;
      const expected = {disabled: /context_summary_recovery_unavailable/,
        'persistence-failed': /context_artifact_write_failed/, 'out-of-scope': /context_evidence_unverifiable/,
        'reference-over-budget': /context_window_exceeded/}[scenario];
      await assert.rejects(api.runContextCompaction(fixture.input), expected);
      const failure = fixture.events.find(event => event.type === 'context_compaction_failed');
      assert.equal(failure.stage, 'summary');
      assert.equal(hasEvent(fixture.events, 'context_summary_completed'), false);
      assert.equal(fixture.flushes.length, 0);
      assert.deepEqual(fixture.input.messages, [user, recent]);
    });
  }
});

test('a summary already within the hard budget does not archive its retained recent tail', async () => {
  const recent = new AIMessage({id: 'retained-recent', content: 'Current evidence.'});
  const fixture = createFixture({messages: [new HumanMessage('Continue the task.'), recent]});
  const compacted = await api.runContextCompaction(fixture.input);
  assert.ok(compacted.includes(recent));
  assert.equal(fixture.persistedArtifacts.length, 0);
});

test('old middle human turns enter the attributed transcript when no longer retained as messages', async () => {
  const first = new HumanMessage({id: 'first-request', content: 'Write an evidence-backed report.'});
  const earlierCorrection = new HumanMessage({id: 'user-scope-correction',
    content: 'Use only the newer March export. Leave all original source files unchanged.'});
  const latest = new HumanMessage({id: 'latest-user', content: 'Continue with the findings section.'});
  let inputToSummarizer;
  const fixture = createFixture({messages: [first, new AIMessage('Planning the draft.'), earlierCorrection,
    ...Array.from({length: 7}, (_, i) => new AIMessage(`Progress note ${i}.`)), latest],
    summarize: async input => {inputToSummarizer = input; return summary();}});

  const compacted = await api.runContextCompaction(fixture.input);
  assert.ok(inputToSummarizer.messages.includes(earlierCorrection));
  assert.ok(compacted.includes(first));
  assert.ok(compacted.includes(latest));
  assert.ok(!compacted.includes(earlierCorrection), 'old user messages should not consume the raw window forever');
  const archived = JSON.parse(fixture.persistedArtifacts[0].content);
  assert.deepEqual(archived.find(message => message.id === 'user-scope-correction'), {
    id: earlierCorrection.id, content: earlierCorrection.content, type: 'human'
  });
  assert.ok(archived.every(message => message.id !== first.id && message.id !== latest.id));
  const contract = JSON.parse(compacted.find(message => message.id === 'roc-context-contract').content);
  assert.deepEqual(contract.userConstraints, [earlierCorrection.content]);
});

test('artifact read pages cap escaped UTF-8 wire bytes, retain Unicode boundaries, and reconstruct source', async () => {
  const fixture = createFixture();
  const content = '🧪汉字\u0000\u0001"\\\r\n'.repeat(2500);
  const artifact = fixture.artifactStore.persistArtifact({kind:'tool_result',content,threadId:'t',runId:'r',workspaceHash:'same-workspace'});
  const reader = artifactToolApi.createContextArtifactReadTool({
    artifactStore: fixture.artifactStore, threadId:'t',workspaceHash:'same-workspace'
  });
  const args = {artifactId:artifact.artifactId,sha256:artifact.sha256};
  let offset = 0, reconstructed = '';
  while (offset !== null) {
    const raw = await reader.invoke({...args,offset,limit:12_000});
    assert.ok(Buffer.byteLength(raw) <= 16 * 1024);
    const page = JSON.parse(raw);
    assert.ok(page.content.isWellFormed());
    assert.ok(page.content.length > 0 && page.content.length <= 12_000);
    assert.equal(page.originalChars,content.length);
    assert.equal(page.offset,offset);
    assert.equal(page.nextOffset,page.complete ? null : offset + page.content.length);
    reconstructed += page.content;
    offset = page.nextOffset;
  }
  assert.equal(reconstructed,content);
  assert.equal(JSON.parse(await reader.invoke({...args,offset:content.length})).complete,true);
  await assert.rejects(reader.invoke({...args,offset:1}), /offset_splits_code_point/);
  await assert.rejects(reader.invoke({...args,limit:1}), /limit_splits_code_point/);
  await assert.rejects(reader.invoke({...args,offset:content.length+1}), /offset_out_of_range/);
  await assert.rejects(reader.invoke({...args,threadId:'forged'}), /schema/);
});
