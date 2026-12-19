import { ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile, type RocCommandToolName } from './command-tool-contract.ts';

const SELECTED_WORKSPACE_ROOT = 'selected workspace root';
const VIRTUAL_WORKSPACE_ROUTE = '/workspace';
const VIRTUAL_WORKSPACE_DELIMITERS = new Set([' ', '\t', '\r', '\n', '"', "'", '`', '=', '(', '{', '[', ';', '&', '|', ',']);

export const ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION =
  'One nonempty macOS zsh command. Use paths relative to cwd; never pass the virtual /workspace route. Use file tools for direct file changes.';
export const ROC_SHELL_CWD_SCHEMA_DESCRIPTION =
  'Existing directory inside the selected workspace. Prefer a workspace-relative directory (e.g. src); omit for the workspace root. Do not pass the virtual /workspace route.';

export type ShellPolicyReason = 'virtual_workspace_path' | 'shell_file_operation_forbidden'
  | 'shell_run_not_authorized' | 'background_shell_command_not_pre_authorized';
export type ShellPolicyVerdict = { verdict: 'allow' } | { verdict: 'deny'; reason: ShellPolicyReason; message: string };
export type ShellAllowedCommandConfig = {
  commands?: readonly string[];
  mode: 'chat' | 'plan' | 'task';
  taskSource: 'background_schedule' | 'workbench' | null;
};
export type ShellPolicyInput = {
  profile: RocCommandProfile;
  command: string;
  cwd?: string | null;
  defaultCwd?: string | null;
  allowedCommands?: readonly string[];
};

export function evaluateShellPolicy(input: ShellPolicyInput): ShellPolicyVerdict {
  const defaultCwd = input.defaultCwd ?? SELECTED_WORKSPACE_ROOT;
  for (const value of [input.command, input.cwd]) {
    if (value !== undefined && value !== null && containsVirtualWorkspacePath(value)) {
      const toolName = ROC_COMMAND_TOOL_CONTRACTS[input.profile].name;
      return { verdict: 'deny', reason: 'virtual_workspace_path',
        message: `${toolName} 使用真实本机 cwd，不接受 DeepAgents 文件工具路由 /workspace/...。请改用默认 cwd 下的相对路径，或真实本机路径。默认 cwd: ${defaultCwd}` };
    }
  }
  const mutation = evaluateDirectFileMutationCommand(input.command, input.profile);
  if (mutation.verdict === 'deny') return mutation;
  if (input.allowedCommands === undefined) return { verdict: 'allow' };
  const command = normalizeShellCommand(input.command);
  if (input.allowedCommands.some((allowed) => normalizeShellCommand(allowed) === command)) return { verdict: 'allow' };
  const noPreauthorization = input.allowedCommands.length === 0;
  return { verdict: 'deny', reason: noPreauthorization ? 'background_shell_command_not_pre_authorized' : 'shell_run_not_authorized',
    message: noPreauthorization ? 'Error: this background shell command is not durably pre-authorized.'
      : 'Error: this shell command is not durably pre-authorized.' };
}

export function parseShellAllowedCommands(input: ShellAllowedCommandConfig): string[] | undefined {
  if (input.commands === undefined) return input.taskSource === 'background_schedule' ? [] : undefined;
  if (input.mode !== 'task' || (input.taskSource !== 'background_schedule' && input.taskSource !== 'workbench')) {
    throw new Error('agent_shell_preauthorization_source_invalid');
  }
  const commands: string[] = [];
  const seen = new Set<string>();
  for (const command of input.commands) {
    const value = command.trim();
    if (value.length === 0) throw new Error('agent_shell_preauthorization_command_empty');
    if (!seen.has(value)) { seen.add(value); commands.push(value); }
  }
  return commands;
}

export function normalizeShellCommand(command: string): string { return command.trim(); }

function containsVirtualWorkspacePath(value: string): boolean {
  const lowerValue = value.toLowerCase();
  let index = lowerValue.indexOf(VIRTUAL_WORKSPACE_ROUTE);
  while (index !== -1) {
    const next = value[index + VIRTUAL_WORKSPACE_ROUTE.length];
    if ((next === undefined || next === '/') && (index === 0 || value[index - 1] === ':' ||
      VIRTUAL_WORKSPACE_DELIMITERS.has(value[index - 1]!))) return true;
    index = lowerValue.indexOf(VIRTUAL_WORKSPACE_ROUTE, index + VIRTUAL_WORKSPACE_ROUTE.length);
  }
  return false;
}

/** Only a routing hint for obvious direct mutations; the broker and OS sandbox enforce security. */
function evaluateDirectFileMutationCommand(command: string, profile: RocCommandProfile): ShellPolicyVerdict {
  // Match command positions, not `rm` mentioned in a Git commit message or search query.
  const directMutation = /(?:^|[;&|\n({])\s*(?:\/[^\s;|&]+\/)?(?:touch|rm|mkdir|cp|mv)\b/u;
  const gitRemove = /(?:^|[;&|\n({])\s*git\s+rm\b/u;
  const fileRedirection = /\s+(?:>{1,2}&?|&>)\s*[\w.\-/]/u;
  if (directMutation.test(command) || gitRemove.test(command) || fileRedirection.test(command)) {
    const toolName: RocCommandToolName = ROC_COMMAND_TOOL_CONTRACTS[profile].name;
    return { verdict: 'deny', reason: 'shell_file_operation_forbidden',
      message: profile === 'isolated_read'
        ? `${toolName} 的工作区是只读的。按操作选择已授权的扩展：authoring 中的 write_file / edit_file，或 delete 组中的 delete。不用 shell 代替直接文件修改。`
        : `${toolName} 不接受直接文件修改命令。按操作选择已授权的扩展：authoring 中的 write_file / edit_file，或 delete 组中的 delete。不用其他 shell 工具重试。` };
  }
  return { verdict: 'allow' };
}
