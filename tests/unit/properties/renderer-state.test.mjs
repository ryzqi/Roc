import assert from 'node:assert/strict';
import {before} from 'node:test';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {fc, property} from '../../property-support.mjs';

let scopes, disclosures, transcript, runState, retained;
before(async () => {
  [scopes, disclosures, transcript, runState, retained] = await Promise.all([
    'src/renderer/shared/view-transition-scope.ts',
    'src/renderer/shared/disclosure-state.ts',
    'src/renderer/assistant/transcript.ts',
    'src/renderer/assistant/run-state.ts',
    'src/renderer/assistant/blocks/disclosure-state.tsx'
  ].map(entry => importTypeScriptModule(entry, {platform: 'node'})));
});

property(['4e6f4d9'], 'capture claims settle exactly the active ancestor and descendant owners', [
  fc.array(fc.record({path: fc.array(fc.integer({min: 0, max: 3}), {maxLength: 4}), release: fc.boolean()}), {minLength: 1, maxLength: 100})
], operations => {
  const active = new Map(), releases = [], settled = [];
  const overlaps = (a, b) => a.every((value, i) => b[i] === value) || b.every((value, i) => a[i] === value);
  try {
    for (const [id, operation] of operations.entries()) {
      const expected = [...active].filter(([, path]) => overlaps(operation.path, path)).map(([key]) => key);
      const start = settled.length;
      const root = {path: operation.path, contains(other) {return this.path.every((value, i) => other.path[i] === value);}};
      const release = scopes.claimViewTransitionScope(root, () => settled.push(id));
      releases.push(release);
      assert.deepEqual(settled.slice(start), expected);
      for (const key of expected) active.delete(key);
      active.set(id, operation.path);
      if (operation.release) {release(); active.delete(id);}
    }
  } finally {for (const release of releases) release();}
});

property(['4e6f4d9'], 'reading snapshots prefer pending logical disclosure input until its registration is released', [
  fc.array(fc.record({native: fc.boolean(), logical: fc.boolean(), registered: fc.boolean()}), {minLength: 1, maxLength: 80})
], operations => {
  const element = {open: false}; let logical = false, release;
  for (const operation of operations) {
    release?.(); element.open = operation.native; logical = operation.logical;
    release = operation.registered ? disclosures.registerDisclosureState(element, () => logical) : undefined;
    assert.equal(disclosures.readDisclosureOpen(element), operation.registered ? logical : element.open);
  }
  release?.(); assert.equal(disclosures.readDisclosureOpen(element), element.open);
});

const answer = fc.array(fc.stringMatching(/^[a-zA-Z0-9 ]{1,20}$/), {minLength: 2, maxLength: 15});
property(['319f5c0'], 'terminal replies remain complete through every partial persistence prefix and transfer once', [
  answer, fc.constantFrom('completed', 'cancelled', 'failed'), fc.boolean()
], (chunks, status, trim) => {
  const content = chunks.join(''), project = transcript.createChatTranscriptProjector();
  const input = {events: [], pendingUserInput: null, threadId: 'thread', historyWindowEpoch: 0};
  const previous = {...runState.createEmptyChatRunState(), threadId: 'thread', runId: 'old', status, assistantMessage: content};
  project({...input, liveRun: previous});
  const next = {...previous, runId: 'next', status: 'running', assistantMessage: 'Next answer'};
  const event = text => ({id: 'partial', threadId: 'thread', runId: 'old', sequence: 1,
    type: 'assistant_block', payload: {kind: 'text', blockId: 'old-text', phase: 'delta', text}, createdAt: '2026-07-10T00:00:00.000Z'});
  let prefix = '';
  for (const chunk of ['', ...chunks]) {
    prefix += chunk;
    const messages = project({...input, events: prefix ? [event(prefix)] : [], liveRun: next});
    const old = messages.filter(message => message.key === 'assistant-old');
    assert.equal(old.length, 1); assert.equal(old[0].content, content);
    assert.equal(messages.filter(message => message.key === 'assistant-next').length, 1);
  }
  const persisted = status === 'completed' ? {...event(content), type: 'message', payload: {role: 'assistant', content}} : event(content);
  const nextRun = {...event('Next question'), id: 'next-input', runId: 'next', sequence: 2,
    type: 'message', payload: {role: 'user', content: 'Next question'}};
  const messages = project({...input, events: [persisted, nextRun], liveRun: next});
  assert.equal(messages.find(message => message.key === 'assistant-old').source, 'persisted');
  const released = project({...input, liveRun: next, ...(trim ? {historyTailTrimmed: true} : {historyWindowEpoch: 1})});
  assert.deepEqual(released.map(message => message.key), ['assistant-next']);
});

property(['ad235c6', '786a08b'], 'retained disclosure state is bounded to current messages and retry edges are rearmed', [
  fc.uniqueArray(fc.integer({min: 0, max: 50}), {minLength: 1, maxLength: 12}),
  fc.array(fc.record({keep: fc.boolean(), failed: fc.boolean(), streaming: fc.boolean()}), {minLength: 1, maxLength: 30})
], (ids, operations) => {
  const store = new Map();
  const messagesFor = operation => ids.filter((id, index) => operation.keep || index % 2 === 0).map(id => ({
    key: `message-${id}`, isStreaming: operation.streaming, reasoning: null,
    blocks: [{id: `tool-${id}`, kind: 'tool_call', status: operation.failed ? 'error' : 'running'}]
  }));
  for (const operation of operations) {
    const messages = messagesFor(operation), old = new Map(store);
    retained.retainDisclosureState(store, messages);
    assert.deepEqual([...store.keys()].sort(), messages.map(message => message.key).sort());
    for (const message of messages) {
      const state = store.get(message.key), previous = old.get(message.key);
      if (previous) assert.strictEqual(state, previous, 'virtual remount must reuse retained state');
      assert.equal(state.hasStreamed, Boolean(previous?.hasStreamed || operation.streaming));
      const key = JSON.stringify(['block', message.blocks[0].id]);
      if (state.blocks.has(key) && !operation.failed) assert.equal(state.blocks.get(key).revealOn, false);
      state.blocks.set(key, {open: false, revealOn: true, streaming: false, autoCloseAt: null});
      state.blocks.set('evicted-block', {open: true, revealOn: false, streaming: false, autoCloseAt: null});
      retained.retainDisclosureState(store, messages);
      assert.equal(state.blocks.has('evicted-block'), false);
      assert.equal(state.blocks.get(key).open, false, 'manual collapse survives retention');
      assert.equal(state.blocks.get(key).revealOn, operation.failed);
    }
  }
  retained.retainDisclosureState(store, []); assert.equal(store.size, 0);
});
