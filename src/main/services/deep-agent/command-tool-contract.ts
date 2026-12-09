/** One source for execution tool identities and model/UI descriptions. */
export const ROC_COMMAND_SESSION_TOOL_VERSION = 'roc-command-session-v2';

export const ROC_COMMAND_TOOL_CONTRACTS = {
  isolated_read: {
    name: 'run_isolated_read_command',
    modelDescription: 'Run read-only workspace diagnostics in a network-isolated macOS zsh sandbox. Use for git status/diff/ls-files, complex searches and read-only scripts. Prefer read_file, ls, glob or grep for ordinary file inspection. Workspace writes are denied by the sandbox; use real workspace-relative paths, never the virtual /workspace route.',
    cardDescription: '在工作区只读、网络禁止的隔离环境中执行诊断、Git 检查或复杂搜索；工作区写入由系统沙箱拒绝。'
  },
  isolated_write: {
    name: 'run_shell_command',
    modelDescription: 'Run tests, builds and scripts in a network-isolated macOS zsh sandbox with workspace-scoped write access. Use dedicated file tools for direct file creation, editing or deletion. The command can have workspace side effects; use real workspace-relative paths, never the virtual /workspace route.',
    cardDescription: '在隔离工作区内执行测试、构建和脚本；允许受限工作区副作用，网络默认禁止，直接文件修改使用 Roc 文件工具。'
  },
  trusted_host: {
    name: 'run_trusted_host_command',
    modelDescription: 'Request explicit, one-time user approval before executing a macOS zsh command with host user permissions. Use only when isolated tools cannot perform the task. Direct file mutations still use Roc file tools; do not use the virtual /workspace route.',
    cardDescription: '请求一次本机 Shell 执行；运行前展示完整命令和工作目录并等待明确确认，直接文件修改仍使用专用工具。'
  }
} as const;

export type RocCommandProfile = keyof typeof ROC_COMMAND_TOOL_CONTRACTS;
export type RocCommandToolName = (typeof ROC_COMMAND_TOOL_CONTRACTS)[RocCommandProfile]['name'];

export const ROC_COMMAND_COMMON_PROMPT_LINES = [
  'Shell uses the selected real macOS workspace as its default cwd. Never use the virtual /workspace path in shell commands or cwd.',
  'Prefer the available dedicated filesystem tools for ordinary inspection and direct file changes.',
  'Choose the least-privileged command tool suitable for the task. Tool schemas describe each execution profile and its approval requirements.'
] as const;
