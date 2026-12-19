/** One source for execution tool identities and model/UI descriptions. */
export const ROC_COMMAND_SESSION_TOOL_VERSION = 'roc-command-session-v2';

export const ROC_COMMAND_TOOL_CONTRACTS = {
  isolated_read: {
    name: 'run_isolated_read_command',
    modelDescription: 'Run Git inspection or complex read-only diagnostics in a network-isolated macOS sandbox. Check result.exitCode and truncated output in the receipt. Prefer read_file, ls, glob, or grep for ordinary inspection.',
    cardDescription: '在工作区只读、网络禁止的隔离环境中执行诊断、Git 检查或复杂搜索；工作区写入由系统沙箱拒绝。'
  },
  isolated_write: {
    name: 'execute',
    modelDescription: 'Run tests, builds, or scripts in a network-isolated macOS sandbox. May change workspace files. Check result.exitCode; completed does not mean success. Verify an unknown outcome before retrying. Use file tools for direct edits.',
    cardDescription: '在隔离工作区内执行测试、构建和脚本；允许受限工作区副作用，网络默认禁止，直接文件修改使用 Roc 文件工具。'
  },
  trusted_host: {
    name: 'run_trusted_host_command',
    modelDescription: 'Request one-time user approval to run a macOS zsh command with host user permissions. Use only when isolated tools cannot perform the task. This is not a fallback for denied file operations.',
    cardDescription: '请求一次本机 Shell 执行；运行前展示完整命令和工作目录并等待明确确认，直接文件修改仍使用专用工具。'
  }
} as const;

export type RocCommandProfile = keyof typeof ROC_COMMAND_TOOL_CONTRACTS;
export type RocCommandToolName = (typeof ROC_COMMAND_TOOL_CONTRACTS)[RocCommandProfile]['name'];
