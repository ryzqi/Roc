import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as policy from '../../src/main/services/deep-agent/shell-policy-core.ts';

const toolProfiles = {
  isolated_read: 'run_isolated_read_command',
  isolated_write: 'execute',
  trusted_host: 'run_trusted_host_command'
};

test('read-only and workspace shell allow legitimate inspection commands', () => {
  const commands = [
    'cat README.md', 'ls -la', 'git ls-files', 'git status', 'git diff --stat',
    'rg -n "TODO" src', 'echo diagnostics', 'git commit -m "mention rm in message"'
  ];
  for (const profile of Object.keys(toolProfiles)) {
    for (const command of commands) {
      assert.deepEqual(policy.evaluateShellPolicy({ profile, command }), { verdict: 'allow' }, `${profile}: ${command}`);
    }
  }
});

test('explicit direct mutations stay restricted with the correct tool name', () => {
  for (const [profile, toolName] of Object.entries(toolProfiles)) {
    for (const command of ['rm -rf generated', 'mkdir generated', 'echo result > result.txt',
      'git rm --cached item.txt', 'git status && touch extra.txt', 'git status\nrm -rf generated']) {
      const result = policy.evaluateShellPolicy({ profile, command });
      assert.equal(result.verdict, 'deny', `${profile}: ${command}`);
      assert.equal(result.reason, 'shell_file_operation_forbidden');
      assert.ok(result.message.startsWith(toolName), `${profile}: ${result.message}`);
      assert.match(result.message, /authoring.*write_file.*edit_file.*delete/u);
      assert.doesNotMatch(result.message, /delete_file/u);
    }
  }
});

test('shell path and durable command grants retain their existing boundaries', () => {
  for (const profile of Object.keys(toolProfiles)) {
    const rejectedPath = policy.evaluateShellPolicy({ profile, command: 'git status /workspace/file' });
    assert.equal(rejectedPath.reason, 'virtual_workspace_path');
    assert.match(rejectedPath.message, new RegExp(`^${toolProfiles[profile]}`));
    assert.equal(policy.evaluateShellPolicy({ profile, command: 'git status', cwd: '/workspace' }).reason, 'virtual_workspace_path');
    assert.deepEqual(policy.evaluateShellPolicy({ profile, command: 'git status', cwd: '/workspaces/project' }), { verdict: 'allow' });
    assert.deepEqual(policy.evaluateShellPolicy({ profile, command: 'git status', allowedCommands: ['git status'] }), { verdict: 'allow' });
    assert.equal(policy.evaluateShellPolicy({ profile, command: 'git diff', allowedCommands: ['git status'] }).reason, 'shell_run_not_authorized');
    assert.equal(policy.evaluateShellPolicy({ profile, command: 'git status', allowedCommands: [] }).reason, 'background_shell_command_not_pre_authorized');
  }
});
