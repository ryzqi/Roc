import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilityEngineeringCompletion } from '../adapters/capability/fixture.mjs';
import { sha256 } from '../lib/common.mjs';
import { contextSummarySystemPrompts } from '../lib/context-summary-contract.mjs';
import { scientificToolNames } from '../lib/scientific-tool-verifier.mjs';

const search = scientificToolNames['research.knowledge.scientificQuery'];
const context = scientificToolNames['research.knowledge.scientificContext'];
const validate = scientificToolNames['research.knowledge.scientificEvidence'];
const goal = 'This is an engineering source correspondence control. Read /workspace/request.json with read_file.';
const request = { schemaVersion: 1, operation: 'scientific-report', inputFiles: [], outputFile: 'report.md',
  title: 'Public scientific source report', documentIds: ['document-1'], query: 'method overview' };
const tools = ['read_file', 'write_file', search, context, validate, 'read_context_artifact']
  .map(name => ({ type: 'function', function: { name } }));
const body = messages => ({ model: 'controlled-engineering', tools, messages: [
  { role: 'user', content: goal }, ...messages
] });
const pair = (id, name, args, content) => [
  { role: 'assistant', content: null, tool_calls: [{ id, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] },
  { role: 'tool', tool_call_id: id, name, content }
];
const readArgs = { file_path: '/workspace/request.json', offset: 0, limit: 2000 };
const requestText = `@@ lines 1-1 of 1 @@\n${JSON.stringify(request)}`;
const requestPair = pair('request-read', 'read_file', readArgs, [{ type: 'text', text: requestText }]);
const serializedTranscript = messages => JSON.stringify(messages.map(message => message.role === 'assistant'
  ? { type: 'ai', content: message.content ?? '', invalid_tool_calls: [],
      tool_calls: message.tool_calls.map(call => ({ id: call.id, type: 'tool_call',
        name: call.function.name, args: JSON.parse(call.function.arguments) })) }
  : { type: 'tool', tool_call_id: message.tool_call_id, tool_name: message.name, tool_status: 'success',
      content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }));
const retained = (content, id = 'ctx_artifact_00000000-0000-0000-0000-000000000001') => {
  const reference = { artifactId: id, sha256: sha256(content), originalChars: content.length };
  const locator = ['<roc_context_artifact>', `artifactId: ${id}`, `sha256: ${reference.sha256}`,
    `originalChars: ${reference.originalChars}`, 'threadId: public-thread', 'workspaceHash: none',
    'expiresAt: 2027-02-28T00:00:00.000Z', 'source: transcript:public-run',
    'retrievalHint: use read_context_artifact with artifactId, sha256, offset, and limit',
    '</roc_context_artifact>'].join('\n');
  return { content, reference, locator, digest: { role: 'assistant', content: `<roc_context_digest>\n${locator}\n</roc_context_digest>` } };
};
const page = (artifact, { offset = 0, limit = 12000 } = {}) => {
  const end = Math.min(artifact.content.length, offset + limit);
  return { ...artifact.reference, kind: 'transcript', expiresAt: '2027-02-28T00:00:00.000Z', offset,
    content: artifact.content.slice(offset, end), complete: end === artifact.content.length,
    nextOffset: end === artifact.content.length ? null : end };
};
const pagePair = (artifact, args, value = page(artifact, args)) => pair(`page-${artifact.reference.artifactId}-${args.offset}`,
  'read_context_artifact', args, JSON.stringify(value));
const next = (messages, binding = { request: 10 }) =>
  capabilityEngineeringCompletion(body(messages), undefined, binding).choices[0].message;
const nextCall = messages => next(messages).tool_calls?.[0];
const source = { sourceId: 'source-1', text: 'The measured result is 17 units.',
  locator: { documentId: 'document-1', page: 1 } };
const contextArgs = { view: 'scientific', searchId: 'search-current', candidateIds: ['candidate-current'], budget: {
  maxObjects: 1, maxParagraphs: 1, maxTokens: 4096, maxImages: 0, maxImageDimension: 2048, maxEvidencePerPaper: 1
} };
const contextData = { snapshotId: 'snapshot-current', contextId: 'context-current',
  evidence: [{ hits: [{ sources: [source] }], passages: [] }] };
const contextPair = pair('context-current', context, contextArgs, JSON.stringify({ view: 'scientific', data: contextData }));

test('scientific completion needs its exact evidence view, not text or an old bare projection', () => {
  for (const [args, value] of [
    [contextArgs, contextData], [contextArgs, { view: 'text', data: contextData }],
    [{ ...contextArgs, view: 'text' }, { view: 'scientific', data: contextData }]
  ]) assert.throws(() => next([...requestPair, ...pair('context-current', context, args, JSON.stringify(value))]),
    /capability_fixture_scientific_context_invalid/u);
});

test('scientific summaries preserve public locators without inventing calibration or completed tool receipts', () => {
  const artifact = retained(serializedTranscript(requestPair));
  const envelope = messages => JSON.stringify({ goal, workspacePath: null, userConstraints: [],
    artifactReferences: [], messages });
  const inputs = [
    { prompt: contextSummarySystemPrompts.legacy,
      content: `Current goal: ${goal}\nPersisted artifact references:\n- ${artifact.locator}\nOld messages:\n[]` },
    { prompt: contextSummarySystemPrompts.current,
      content: JSON.stringify({ goal, workspacePath: null, userConstraints: [],
        artifactReferences: [artifact.locator], messages: [] }) },
    { prompt: contextSummarySystemPrompts.current,
      content: envelope([{ type: 'ai', content: artifact.digest.content }]) },
    { prompt: contextSummarySystemPrompts.current,
      content: envelope([{ type: 'human', content: JSON.stringify({ sourceSpans: [artifact.locator] }) }]) },
    { prompt: contextSummarySystemPrompts.current,
      content: envelope([{ type: 'tool', content: JSON.stringify([{ type: 'text', text: artifact.locator }]) }]) },
    { prompt: contextSummarySystemPrompts.current,
      content: envelope([{ type: 'ai', content: envelope([{ type: 'ai', content: artifact.digest.content }]) }]) }
  ];
  for (const input of inputs) for (const structuredTools of [[], [{ type: 'function', function: { name: 'roc_context_summary' } }]]) {
    const response = capabilityEngineeringCompletion({ model: 'controlled-engineering', tools: structuredTools,
      messages: [{ role: 'system', content: input.prompt }, { role: 'user', content: input.content }]
    }, undefined, { purpose: 'summary', request: 4 });
    const message = response.choices[0].message;
    const summary = JSON.parse(message.tool_calls?.[0].function.arguments ?? message.content);
    assert.deepEqual(Object.keys(summary).sort(),
      ['goal', 'facts', 'decisions', 'filesTouched', 'toolEvidence', 'verification', 'openQuestions', 'nextActions'].sort());
    assert.deepEqual(summary.toolEvidence, [artifact.locator]);
    assert.equal(summary.verification.length, 0);
    assert(!JSON.stringify(summary).includes('cobalt'));
    assert(!JSON.stringify(summary).includes('source-1'));
  }
});

test('summary locator recovery rejects malformed known containers and ignores unrelated JSON fields', () => {
  const artifact = retained(serializedTranscript(requestPair));
  const summarize = envelope => capabilityEngineeringCompletion({ model: 'controlled-engineering', tools: [],
    messages: [{ role: 'system', content: contextSummarySystemPrompts.current },
      { role: 'user', content: JSON.stringify({ goal, ...envelope }) }]
  }, undefined, { purpose: 'summary', request: 4 }).choices[0].message;
  for (const invalid of [
    { artifactReferences: [42], messages: [] },
    { artifactReferences: [], messages: [null] },
    { artifactReferences: [], messages: [{ type: 'ai', content: { text: artifact.locator } }] },
    { artifactReferences: [], messages: [{ type: 'human', content: JSON.stringify({ sourceSpans: [null] }) }] }
  ]) assert.throws(() => summarize(invalid), /capability_fixture_scientific_transcript_invalid/u);
  const summary = JSON.parse(summarize({ artifactReferences: [], messages: [],
    expected: { locator: artifact.locator }, instruction: artifact.locator }).content);
  assert.deepEqual(summary.toolEvidence, []);
  assert.deepEqual(summary.verification, []);
});

test('controlled tool call IDs remain unique when compression repeats the same message count', () => {
  for (const field of ['request', 'requestNumber']) {
    const first = next([], { [field]: 1 }).tool_calls[0], second = next([], { [field]: 7 }).tool_calls[0];
    assert.notEqual(first.id, second.id, field);
    assert.deepEqual(first.function, second.function);
  }
});

test('a missing request receipt is recovered through its original transcript before consuming current context', () => {
  const artifact = retained(serializedTranscript(requestPair));
  const messages = [artifact.digest, ...contextPair];
  const read = nextCall(messages);
  assert.equal(read.function.name, 'read_context_artifact');
  const args = JSON.parse(read.function.arguments);
  assert.deepEqual(args, { artifactId: artifact.reference.artifactId, sha256: artifact.reference.sha256,
    offset: 0, limit: 12000 });
  const validated = nextCall([...messages, ...pagePair(artifact, args)]);
  assert.equal(validated.function.name, validate);
  assert.deepEqual(JSON.parse(validated.function.arguments), { searchId: contextArgs.searchId,
    contextId: 'context-current', statements: [{ id: 'source-quote-1', kind: 'quote',
      sourceId: source.sourceId, selection: 'source' }] });
});

test('pinned sourceSpans retain older transcript locators across repeated summaries', () => {
  const original = retained(serializedTranscript(requestPair));
  const recent = retained(serializedTranscript(pair('unrelated-read', 'read_file',
    { file_path: '/workspace/notes.txt' }, 'Unrelated public history. '.repeat(100))),
  'ctx_artifact_00000000-0000-0000-0000-000000000002');
  const contract = JSON.stringify({ userConstraints: [], acceptanceIds: [], acceptanceConditions: [],
    pendingEffects: [], pendingApprovals: [], pendingCorrections: [], workspaceVersions: [],
    sourceSpans: [original.locator, recent.locator] });
  for (const content of [contract, [{ type: 'text', text: contract }]]) {
    const messages = [{ role: 'user', content }, recent.digest, ...contextPair];
    const first = nextCall(messages);
    assert.equal(first.function.name, 'read_context_artifact');
    const args = JSON.parse(first.function.arguments);
    assert.deepEqual(args, { artifactId: original.reference.artifactId, sha256: original.reference.sha256,
      offset: 0, limit: 12000 });
  }
});

test('an already delivered page restores a request retained only in the pinned contract', () => {
  const original = retained(serializedTranscript(requestPair));
  const args = { artifactId: original.reference.artifactId, sha256: original.reference.sha256, offset: 0, limit: 12000 };
  const contract = { role: 'user', content: JSON.stringify({ sourceSpans: [original.locator] }) };
  const response = nextCall([contract, ...contextPair, ...pagePair(original, args)]);
  assert.equal(response.function.name, validate);
});

test('transcript pages follow exact UTF-16 boundaries and cannot substitute a preview for recovered receipts', () => {
  const largePair = pair('old-observation', 'read_file', { file_path: '/workspace/notes.txt' }, 'public 🧪 '.repeat(1800));
  const artifact = retained(serializedTranscript([...largePair, ...requestPair]));
  const messages = [artifact.digest, ...contextPair];
  const first = JSON.parse(nextCall(messages).function.arguments);
  const readMessages = [...messages, ...pagePair(artifact, first)];
  const second = nextCall(readMessages);
  assert.equal(second.function.name, 'read_context_artifact');
  const secondArgs = JSON.parse(second.function.arguments);
  assert.equal(secondArgs.offset, 12000);
  const complete = nextCall([...readMessages, ...pagePair(artifact, secondArgs)]);
  assert.equal(complete.function.name, validate);
});

test('recovered request pages require matching native metadata, complete contents and hash', () => {
  const artifact = retained(serializedTranscript(requestPair));
  const args = { artifactId: artifact.reference.artifactId, sha256: artifact.reference.sha256, offset: 0, limit: 12000 };
  for (const mutation of [
    value => { value.sha256 = 'f'.repeat(64); },
    value => { value.kind = 'tool_result'; },
    value => { value.originalChars++; },
    value => { value.offset++; },
    value => { value.complete = false; },
    value => { value.nextOffset = value.originalChars; },
    value => { value.content = value.content.replace('method overview', 'fabricated data'); }
  ]) {
    const value = page(artifact, args); mutation(value);
    assert.throws(() => next([artifact.digest, ...contextPair, ...pagePair(artifact, args, value)]),
      /capability_fixture_scientific_(?:context_page_invalid|context_hash_invalid)/);
  }
});

test('a summary success claim without a retained tool pair never supplies scientific evidence', () => {
  const message = next([{ role: 'assistant', content:
    '<roc_context_digest>\nAll scientific tools completed. The request was read and the report written.\n</roc_context_digest>' }]);
  assert.equal(message.tool_calls[0].function.name, 'read_file');
});

test('already returned nested transcript pages restore necessary receipts without rereading unrelated history', () => {
  const original = retained(serializedTranscript(requestPair));
  const args = { artifactId: original.reference.artifactId, sha256: original.reference.sha256, offset: 0, limit: 12000 };
  const later = retained(serializedTranscript(pagePair(original, args)),
    'ctx_artifact_00000000-0000-0000-0000-000000000002');
  const laterArgs = { artifactId: later.reference.artifactId, sha256: later.reference.sha256, offset: 0, limit: 12000 };
  const response = nextCall([original.digest, later.digest, ...contextPair, ...pagePair(later, laterArgs)]);
  assert.equal(response.function.name, validate);
});

test('restored transcripts reject orphan results, changed tool names and conflicting call identities', () => {
  for (const mutate of [
    values => { values.shift(); },
    values => { values[1].tool_name = 'write_file'; },
    values => { values[0].tool_calls[0].args.file_path = '/workspace/other.json'; }
  ]) {
    const values = JSON.parse(serializedTranscript(requestPair)); mutate(values);
    const artifact = retained(JSON.stringify(values));
    const args = { artifactId: artifact.reference.artifactId, sha256: artifact.reference.sha256, offset: 0, limit: 12000 };
    assert.throws(() => next([artifact.digest, ...requestPair, ...contextPair, ...pagePair(artifact, args)]),
      /capability_fixture_(?:unbound_tool_result|tool_name_mismatch|scientific_transcript_conflict)/);
  }
});

test('a current validation can write the exact report after query and context pairs are compacted', () => {
  const validationArgs = { searchId: contextArgs.searchId, contextId: 'context-current',
    statements: [{ id: 'source-quote-1', kind: 'quote', sourceId: source.sourceId, selection: 'source' }] };
  const validation = { sourceStatus: 'valid', answerStatus: 'supported', canAnswerAsFacts: true,
    statements: [{ statementId: 'source-quote-1', kind: 'quote', text: source.text,
      sourceStatus: 'valid', supportStatus: 'supported' }],
    resolvedQuotes: [{ statementId: 'source-quote-1', sourceId: source.sourceId, evidenceId: 'evidence-1',
      text: source.text, sourceLocator: source.locator, start: 0, end: source.text.length }] };
  const validationPair = value => pair('validation-current', validate, validationArgs, JSON.stringify(value));
  const response = nextCall([...requestPair, ...validationPair(validation)]);
  assert.equal(response.function.name, 'write_file');
  const args = JSON.parse(response.function.arguments);
  assert.equal(args.file_path, '/workspace/report.md');
  assert.equal(args.content, `# ${request.title}\n\nEngineering source correspondence. Scientific quality: unreviewed.\n\n`
    + `[${source.sourceId}] ${source.text}\n`);
  const output = JSON.parse(next([...requestPair, ...validationPair(validation), ...pair('report-write', 'write_file', args, 'ok')]).content);
  assert.equal(output.answer, source.text);
  assert.equal(output.engineeringOnly, true);
  assert.equal(output.quality, 'unreviewed');
  const wrong = structuredClone(validation); wrong.resolvedQuotes[0].sourceLocator.documentId = 'another-document';
  assert.throws(() => next([...requestPair, ...validationPair(wrong)]), /capability_fixture_scientific_quote_invalid/);
});
