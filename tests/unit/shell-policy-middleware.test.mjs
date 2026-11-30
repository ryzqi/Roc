import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { join } from 'node:path';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

let middleware;
before(async () => {
  const module = await importTypeScriptModule('src/main/services/deep-agent/shell-policy.ts', {
    platform: 'node',
    external: ['@langchain/core/messages', 'langchain'],
    tempDir: join(process.cwd(), '.runtime/tmp')
  });
  middleware = module.createRocShellPolicyMiddleware({ workspacePath: '/real/project' });
});

test('early middleware checks all three execution tool profiles', async () => {
  for (const toolName of ['run_isolated_read_command', 'run_shell_command', 'run_trusted_host_command']) {
    let executed = false;
    const denied = await middleware.wrapToolCall({ toolCall: {
      name: toolName, id: `deny-${toolName}`, args: { command: 'rm -rf output' }
    } }, async () => { executed = true; return 'unexpected'; });
    assert.equal(executed, false);
    assert.equal(denied.status, 'error');
    assert.match(denied.content, new RegExp(`^${toolName}`));
    const allowed = await middleware.wrapToolCall({ toolCall: {
      name: toolName, id: `allow-${toolName}`, args: { command: 'git ls-files' }
    } }, async () => { executed = true; return 'passed'; });
    assert.equal(allowed, 'passed');
    assert.equal(executed, true);
  }
});
