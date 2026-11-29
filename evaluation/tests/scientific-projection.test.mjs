import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from '../lib/common.mjs';
import { scientificToolNames, verifyScientificProjectionDelivery } from '../lib/scientific-tool-verifier.mjs';

const serialized = (name, kwargs) => ({ lc: 1, type: 'constructor',
  id: ['langchain_core', 'messages', name], kwargs });
const proposal = (id, name, args, requestNumber) => ({ id, requestNumber,
  function: { name, arguments: JSON.stringify(args) } });

function projectionFixture({ offloaded = true } = {}) {
  const view = { text: 'source 🧪 '.repeat(480) }, content = JSON.stringify(view);
  const tool = proposal('query', scientificToolNames['research.knowledge.scientificQuery'], {}, 1);
  const artifact = { id: 'retained-query', kind: 'tool_result', tool_call_id: tool.id,
    tool_name: tool.function.name, thread_id: 'thread', workspace_hash: null,
    created_at: '2026-11-30T00:00:00.000Z', content, sha256: sha256(content),
    original_chars: content.length, preview: content.slice(0, 2000) };
  const expiresAt = new Date(Date.parse(artifact.created_at) + 90 * 86400000).toISOString();
  const reference = [
    '<roc_context_artifact>', `artifactId: ${artifact.id}`, `sha256: ${artifact.sha256}`,
    `originalChars: ${artifact.original_chars}`, `threadId: ${artifact.thread_id}`,
    'workspaceHash: none', `expiresAt: ${expiresAt}`, `source: ${artifact.tool_name}:${tool.id}`,
    'retrievalHint: use read_context_artifact with artifactId, sha256, offset, and limit',
    'preview:', artifact.preview, '</roc_context_artifact>'
  ].join('\n');
  const messages = [
    serialized('AIMessage', { tool_calls: [{ id: tool.id, name: tool.function.name, args: {} }] }),
    serialized('ToolMessage', { tool_call_id: tool.id, name: tool.function.name, content })
  ];
  const transport = { proposed: [tool], requests: [{ index: 1, body: { messages: [
    { role: 'tool', tool_call_id: tool.id, content: offloaded ? reference : content }
  ] } }] };
  const checkpointEvidence = { artifacts: offloaded ? [artifact] : [],
    checkpoints: [{ id: 'saved-checkpoint', raw: { channel_values: { messages } } }] };
  const read = ({ id, offset, limit, requestNumber, deliveredAt }) => {
    const args = { artifactId: artifact.id, sha256: artifact.sha256, offset, limit };
    const call = proposal(id, 'read_context_artifact', args, requestNumber);
    const end = Math.min(artifact.original_chars, offset + limit), raw = {
      artifactId: artifact.id, sha256: artifact.sha256, kind: artifact.kind, expiresAt,
      originalChars: artifact.original_chars, offset, content: artifact.content.slice(offset, end),
      nextOffset: end >= artifact.original_chars ? null : end, complete: end >= artifact.original_chars
    };
    const ai = serialized('AIMessage', { tool_calls: [{ id, name: call.function.name, args }] });
    const result = serialized('ToolMessage', { tool_call_id: id, name: call.function.name, content: JSON.stringify(raw) });
    const wire = { role: 'tool', tool_call_id: id, content: JSON.stringify(raw) };
    transport.proposed.push(call); messages.push(ai, result);
    transport.requests.push({ index: deliveredAt - 1, body: { messages: [wire] } });
    return { call, ai, result, wire, raw };
  };
  return { proposal: tool, view, transport, checkpointEvidence, artifact, reference, read };
}
const checked = fixture => verifyScientificProjectionDelivery(fixture);

test('direct scientific projections become visible at their actual model request and retain exact bytes', () => {
  const fixture = projectionFixture({ offloaded: false });
  assert.equal(checked(fixture).fullModelDelivery, true);
  assert.equal(checked(fixture).deliveredAt, 2);
  fixture.transport.requests[0].body.messages[0].content = JSON.stringify({ text: 'changed' });
  assert.throws(() => checked(fixture), /scientific_tool_wire_projection_changed/u);
});

test('an offload preview cannot borrow visibility from pages delivered after an earlier use', () => {
  const fixture = projectionFixture();
  assert.equal(checked(fixture).fullModelDelivery, false);
  assert.equal(checked(fixture).deliveredAt, null);
  fixture.read({ id: 'page-1', offset: 2000, limit: 1200, requestNumber: 2, deliveredAt: 4 });
  assert.equal(checked(fixture).fullModelDelivery, false);
  fixture.read({ id: 'page-2', offset: 3200, limit: 12000, requestNumber: 4, deliveredAt: 6 });
  const result = checked(fixture);
  assert.equal(result.fullModelDelivery, true); assert.equal(result.deliveredAt, 6);
  assert.equal(result.visibleRanges.find(range => range.start === 3200).deliveredAt, 6);
});

test('offload delivery requires original native page metadata, proposals, checkpoints and wire results', () => {
  for (const mutation of [
    read => { read.result.kwargs.content = JSON.stringify({ ...read.raw, complete: false }); },
    read => { read.ai.kwargs.tool_calls = []; },
    read => { read.result.kwargs.name = 'another_tool'; },
    read => { read.result.kwargs.status = 'error'; },
    read => { read.wire.content = JSON.stringify({ ...read.raw, content: 'fabricated' }); }
  ]) {
    const fixture = projectionFixture();
    const read = fixture.read({ id: 'complete-page', offset: 0, limit: 12000, requestNumber: 2, deliveredAt: 4 });
    mutation(read);
    assert.equal(checked(fixture).fullModelDelivery, false);
    assert.equal(checked(fixture).deliveredAt, null);
  }
});

test('disjoint pages and reads proposed before a reference cannot establish full projection delivery', () => {
  const hole = projectionFixture();
  hole.read({ id: 'tail', offset: 3000, limit: 12000, requestNumber: 2, deliveredAt: 4 });
  assert.equal(checked(hole).fullModelDelivery, false);
  const future = projectionFixture();
  future.read({ id: 'before-reference', offset: 0, limit: 12000, requestNumber: 1, deliveredAt: 6 });
  assert.equal(checked(future).fullModelDelivery, false);
  future.transport.requests.push({ index: 7, body: { messages: [
    { role: 'tool', tool_call_id: future.proposal.id, content: JSON.stringify(future.view) }
  ] } });
  assert.equal(checked(future).fullModelDelivery, true);
  assert.equal(checked(future).deliveredAt, 8);
});
