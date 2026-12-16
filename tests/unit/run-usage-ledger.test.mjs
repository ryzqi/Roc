import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadResearchTestApi } from './fixtures/research-test-kit.mjs';
import { createHash } from 'node:crypto';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';

async function createLedger(location = ':memory:') {
  const api = await loadResearchTestApi();
  const db = new Database(location);
  db.pragma('foreign_keys = ON');
  api.applyAgentDatabaseSchema(db);
  db.exec(`
    INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
      VALUES ('thread','chat','Usage fixture','Usage fixture','active','2026-11-03T00:00:00.000Z','2026-11-03T00:00:00.000Z');
    INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
      VALUES ('run','thread',1,'Usage fixture','running','2026-11-03T00:00:00.000Z','{}','chat');
  `);
  return {
    dispose: api.dispose,
    db,
    RunUsageObserver: api.RunUsageObserver,
    ledger: new api.RunUsageLedger(db)
  };
}

test('persisted model receipt retains redacted message arrays and binds their complete JSON', async () => {
  const { dispose, db, ledger, RunUsageObserver } = await createLedger();
  try {
    const observer = new RunUsageObserver(ledger, 'run', makeLimits(), 'revision');
    const secret = 'sk-' + 'receipt-array-fixture';
    await observer.invoke({
      purpose: 'agent',
      messages: [new HumanMessage('Read the result.'), new ToolMessage({tool_call_id: 'read',
        content: [{type: 'text', text: `Measured 42; api_key=${secret}`}],
        artifact: {nested: [1, undefined, {credential: `Bearer ${secret}`}], omitted: undefined}})],
      invoke: async () => new AIMessage('Done'), responseMessage: value => value
    });
    const row = db.prepare("SELECT input_hash, envelope_json FROM agent_calls WHERE kind='model'").get();
    const envelope = JSON.parse(row.envelope_json);
    assert.deepEqual(envelope.messages.map(message => message.type), ['human', 'tool']);
    assert.deepEqual(envelope.messages[1].data.content, [{type: 'text', text: 'Measured 42; api_key=[REDACTED]'}]);
    assert.deepEqual(envelope.messages[1].data.artifact, {nested: [1, null, {credential: '[REDACTED]'}]});
    assert.equal(row.envelope_json.includes(secret), false);
    const canonical = value => Array.isArray(value) ? value.map(canonical) : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
    assert.equal(row.input_hash, hash({purpose: envelope.purpose, messages: envelope.messages}));
    envelope.messages[0].data.content = 'Changed after recording.';
    assert.notEqual(row.input_hash, hash({purpose: envelope.purpose, messages: envelope.messages}));
  } finally {db.close(); dispose();}
});

function makeLimits(overrides = {}) {
  return {
    policyVersion: 1,
    contextWindowTokens: 1000,
    maxOutputTokens: 250,

    ...overrides
  };
}

function reservation(id, overrides = {}) {
  return {
    id,
    kind: 'model',
    tokens: 1400,
    inputHash: `hash-${id}`,
    envelope: { callId: id },
    ...overrides
  };
}

test('widely spaced identical reads signal stalled progress without blocking new results or other roles', async () => {
  const {db, ledger, dispose} = await createLedger();
  try {
    function read(content, scope) {
      return ledger.recordProgress('run', 'read_file', {file_path: 'main.tex'}, {status: 'success', content}, scope);
    }
    for (let i = 0; i < 2; i++) {
      assert.equal(read('same'), undefined);
      for (let j = 0; j < 40; j++) read(`other-${i}-${j}`);
    }
    assert.equal(read('same', 'independent-child'), undefined);
    assert.equal(read('updated'), undefined);
    assert.equal(read('same'), 'repeated_result');
    const check = i => ledger.recordProgress('run', 'run_isolated_read_command', {command: 'which xelatex'},
      {content: JSON.stringify({sessionId: String(i), result: {output: 'xelatex not found', exitCode: 1}})});
    for (let i = 0; i < 3; i++) {
      if (i === 2) assert.equal(check(i), 'repeated_result');
      else check(i);
      for (let j = 0; j < 12; j++) read(`different-${i}-${j}`);
    }
    for (const value of ['a', 'b', 'a']) read(value);
    assert.throws(() => read('b'), /tool_call_loop_detected/);
  } finally { db.close(); dispose(); }
});

test('a repeated missing executable is a hint across different compound commands, never a hard loop', async () => {
  const {db, ledger, dispose} = await createLedger();
  try {
    function probe(i, output, cwd = '/workspace', scope) {
      const command = `which xelatex && echo ${i}`;
      return ledger.recordProgress('run', 'run_isolated_read_command', {command}, {
        content: JSON.stringify({sessionId: String(i), result: {command, output, cwd, exitCode: 1}})
      }, scope);
    }
    assert.equal(probe(1, 'xelatex not found\nlatexmk not found'), undefined);
    assert.equal(probe(2, 'new output\nxelatex not found'), undefined);
    assert.equal(probe(3, 'xelatex not found', '/other'), undefined);
    assert.equal(probe(4, 'xelatex not found', '/workspace', 'child'), undefined);
    assert.equal(probe(5, 'the xelatex not found error has been fixed'), undefined);
    assert.equal(probe(6, 'zsh:1: command not found: xelatex'), 'repeated_result');
    assert.equal(probe(7, 'xelatex not found\nother new output'), 'repeated_result');
    assert.equal(probe(8, '/usr/local/bin/xelatex'), undefined);
    const rows = db.prepare('SELECT fingerprint FROM agent_tool_progress').all();
    assert.equal(rows.length, 8);
    assert.ok(rows.every(row => !row.fingerprint.includes('xelatex')));
  } finally { db.close(); dispose(); }
});

test('run input consumption isolates run-scoped IDs and accepts only unambiguous legacy checkpoints', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    ledger.enqueueCorrection('run', 'shared', 'Original correction.');
    ledger.enqueueCorrection('run', 'legacy-only', 'An older checkpoint.');
    ledger.enqueueCorrection('run', 'input:with/slashes', 'Encoded identity.');
    db.prepare("UPDATE agent_runs SET status = 'completed' WHERE id = 'run'").run();
    db.prepare(`INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
      VALUES ('next-run','thread',2,'Next input','running','2026-11-03T01:00:00.000Z','{}','chat')`).run();
    ledger.enqueueCorrection('next-run', 'shared', 'Different correction.');
    ledger.consumeCorrections('next-run', ['roc-run-input:run:shared', 'roc-correction:shared']);
    assert.equal(ledger.readRunInputs('next-run')[0].status, 'queued');
    ledger.consumeCorrections('next-run', ['roc-run-input:next-run:shared']);
    assert.equal(ledger.readRunInputs('next-run')[0].status, 'consumed');
    assert.equal(ledger.readRunInputs('run')[0].status, 'queued');
    ledger.consumeCorrections('run', ['roc-correction:legacy-only']);
    assert.equal(ledger.readRunInputs('run').find(item => item.submissionId === 'legacy-only').status, 'consumed');
    ledger.consumeCorrections('run', ['roc-run-input:run:input%3Awith%2Fslashes']);
    assert.equal(ledger.readRunInputs('run').find(item => item.submissionId === 'input:with/slashes').status, 'consumed');
  } finally { db.close(); dispose(); }
});

test('model calls continue after legacy cumulative token quota is exceeded', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    const limits = makeLimits();
    ledger.reserve('run', limits, reservation('previous'));
    ledger.settle('run', 'previous', 2801, 'settled');
    assert.doesNotThrow(() => ledger.reserve('run', limits, reservation('next')));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agent_calls').get().count, 2);
  } finally { db.close(); dispose(); }
});

test('run usage ledger reserves before requests, ignores legacy limits and preserves unknown usage', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    const limits = makeLimits();
    ledger.reserve('run', limits, reservation('call-1', {  }));
    ledger.reserve('run', limits, reservation('parallel', { tokens: 0, kind: 'tool', }));
    ledger.settle('run', 'parallel', 0, 'settled');

    ledger.settle('run', 'call-1', 700, 'settled');
    ledger.reserve('run', limits, reservation('call-2', { tokens: 1400,  }));
    ledger.reconcileStartup();

    const status = ledger.readUsageStatus('run');
    assert.equal(status.tokens.settled, 700);
    assert.equal(status.tokens.unknown, 1400);
    assert.equal(status.tokens.reserved, 0);
    assert.equal(status.calls.models.total, 2);
    assert.equal(status.calls.models.reserved, 0);
  } finally {
    db.close();
    dispose();
  }
});

test('unknown partial usage retains the greater of observed and reserved amounts', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    const limits = makeLimits();
    ledger.reserve('run', limits, reservation('partial', {  }));
    ledger.settle('run', 'partial', 100, 'unknown');
    const status = ledger.readUsageStatus('run');
    assert.equal(status.tokens.unknown, 1400);
    assert.doesNotThrow(() => ledger.reserve('run', limits, reservation('next-call', {  })));
  } finally { db.close(); dispose(); }
});

test('unknown observed usage above reservation remains recorded in full', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    const limits = makeLimits();
    ledger.reserve('run', limits, reservation('over-observed', { }));
    ledger.settle('run', 'over-observed', 1500, 'unknown');
    const status = ledger.readUsageStatus('run');
    assert.equal(status.tokens.unknown, 1500);
    assert.doesNotThrow(() => ledger.reserve('run', limits, reservation('too-many')));
  } finally { db.close(); dispose(); }
});

test('settlement receipt permits identical retries after reopen and rejects changed accounting', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'roc-usage-receipt-'));
  const location = join(directory, 'agent.sqlite');
  const { dispose, db, ledger } = await createLedger(location);
  try {
    ledger.reserve('run', makeLimits(), reservation('receipt-call'));
    ledger.settle('run', 'receipt-call', 50, 'settled', 'output-hash', { output: 'ok' });
    db.close();
    const reopened = new Database(location);
    try {
      const api = await loadResearchTestApi();
      try {
        const restored = new api.RunUsageLedger(reopened);
        restored.settle('run', 'receipt-call', 50, 'settled', 'output-hash', { output: 'ok' });
        assert.throws(() => restored.settle('run', 'receipt-call', 51, 'settled', 'output-hash', { output: 'ok' }), /run_call_settlement_invalid/);
        assert.equal(reopened.prepare('SELECT actual_tokens FROM agent_calls WHERE call_id = ?').get('receipt-call').actual_tokens, 50);
        reopened.prepare("UPDATE agent_calls SET actual_tokens = 49 WHERE call_id = 'receipt-call'").run();
        assert.throws(() => restored.settle('run', 'receipt-call', 50, 'settled', 'output-hash', { output: 'ok' }), /run_call_settlement_invalid/);
        assert.throws(() => restored.settle('run', 'receipt-call', 50, 'settled', 'output-hash', { output: 'ok' }), /run_call_settlement_invalid/);
      } finally { api.dispose(); }
    } finally { reopened.close(); }
  } finally {
    if (db.open) db.close();
    dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('many model, tool and child calls continue without cumulative limits', async () => {
  const { dispose, db, ledger } = await createLedger();
  try {
    const limits = makeLimits();
    for (let i = 0; i < 15; i++) {
      ledger.reserve('run', limits, reservation(`call-${i}`, {
        kind: ['model', 'tool', 'child'][i % 3], tokens: 100_000, }));
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agent_calls').get().count, 15);
  } finally { db.close(); dispose(); }
});
