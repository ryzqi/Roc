import assert from 'node:assert/strict';
import { join } from 'node:path';
import { before, test } from 'node:test';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

let chatStartRunIpcRequestSchema;
let shellExecutionIpcRequestSchema;
let parseIpcRequestArgs;
before(async () => {
  const options = { platform: 'node', external: [], tempDir: join(process.cwd(), '.runtime/tmp') };
  ({ chatStartRunIpcRequestSchema } = await importTypeScriptModule('src/shared/schemas/chat.ts', options));
  ({ shellExecutionIpcRequestSchema } = await importTypeScriptModule('src/shared/schemas/ipc-workspace.ts', options));
  ({ parseIpcRequestArgs } = await importTypeScriptModule('src/shared/ipc-registry.ts', options));
});

test('renderer run-start cannot select task source, workspace or shell allowlist', () => {
  const base = { input: 'inspect this', mode: 'chat', enabledCapabilities: { mcpServers: [], skills: [] } };
  assert.equal(chatStartRunIpcRequestSchema.safeParse(base).success, true);
  for (const field of ['taskSource', 'workspacePath', 'shellAllowedCommands']) {
    assert.equal(chatStartRunIpcRequestSchema.safeParse({ ...base, [field]: 'renderer-controlled' }).success, false, field);
  }
});

test('renderer shell IPC is terminal-scoped and cannot provide run identity', () => {
  const base = { command: 'pwd', cwd: '/tmp' };
  assert.equal(shellExecutionIpcRequestSchema.safeParse(base).success, true);
  for (const [field, value] of Object.entries({
    source: 'agent',
    runId: 'run-1',
    threadId: 'thread-1',
    signal: {},
    allowedCommands: ['pwd']
  })) {
    assert.equal(shellExecutionIpcRequestSchema.safeParse({ ...base, [field]: value }).success, false, field);
  }
});


test('renderer exception reports accept a bounded location and error type only', () => {
  const channel = 'roc:app:renderer-error';
  const base = { kind: 'error', name: 'TypeError', line: 20 };
  assert.deepEqual(parseIpcRequestArgs(channel, [base]), [base]);
  for (const field of ['message', 'stack', 'runId']) {
    assert.throws(() => parseIpcRequestArgs(channel, [{ ...base, [field]: 'renderer-controlled' }]));
  }
  assert.throws(() => parseIpcRequestArgs(channel, [{ ...base, line: -1 }]));
});
