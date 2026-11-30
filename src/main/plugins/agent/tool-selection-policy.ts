import type {
  AgentCapabilityCard,
  ApprovalMode,
  ChatRunMode,
  McpServerSnapshot
} from '../../../shared/types';
import { isPlanModeModelVisibleToolName } from '../../services/deep-agent/model-tool-exposure';
import { ROC_COMMAND_TOOL_CONTRACTS } from '../../services/deep-agent/command-tool-contract';

// The manifest compiler passes research tool names from their canonical descriptors.
// Keep this module independent of the research tool factory to avoid import cycles.
const RESERVED_MCP_TOOL_NAMES = new Set([
  'ask_user', 'cancel_background_task', 'delete_file', 'edit_file', 'execute',
  'glob', 'grep', 'ls', 'memory_search', 'propose_background_task',
  'read_background_task', 'read_context_artifact', 'read_file', 'remember',
  'resolve_background_task_time', 'roc_self_config', 'run_shell_command',
  'run_isolated_read_command', 'run_trusted_host_command', 'schedule_background_task',
  'session_search', 'task', 'update_background_task', 'web_read', 'write_file', 'write_todos'
]);

export type ToolSelectionContext = {
  mode: ChatRunMode;
  deleteFileApprovalMode: ApprovalMode;
  mcpApprovalMode: ApprovalMode;
  mcpServers: McpServerSnapshot[];
  selfConfigAvailable: boolean;
  shellAllowedCommands: readonly string[] | undefined;
  trustedHostAvailable: boolean;
  reservedToolNames?: readonly string[];
};

export function selectToolCards(context: ToolSelectionContext): AgentCapabilityCard[] {
  const cards: AgentCapabilityCard[] = [];
  const reservedToolNames = new Set([...RESERVED_MCP_TOOL_NAMES, ...(context.reservedToolNames ?? [])]);

  if (context.mode !== 'plan' && (context.shellAllowedCommands === undefined || context.shellAllowedCommands.length > 0)) {
    cards.push(createRunShellCommandCard());
    cards.push(createIsolatedReadCommandCard());
  }
  if (context.mode !== 'plan' && context.trustedHostAvailable) {
    cards.push(createTrustedHostCommandCard());
  }

  cards.push(createWebReadCard());

  cards.push(createDeleteFileCard(context.deleteFileApprovalMode));

  if (context.mode !== 'plan' && context.selfConfigAvailable) {
    cards.push(createSelfConfigCard());
  }

  for (const server of context.mcpServers) {
    if (server.enabled) {
      cards.push(...createMcpToolCards(server, context.mcpApprovalMode, reservedToolNames));
    }
  }

  if (context.mode === 'plan') {
    return cards.filter((card) => isPlanModeModelVisibleToolName(card.name));
  }

  return cards;
}

function createRunShellCommandCard(): AgentCapabilityCard {
  return {
    id: 'builtin:run_shell_command',
    name: ROC_COMMAND_TOOL_CONTRACTS.isolated_write.name,
    capabilityType: 'terminal_tool',
    description: ROC_COMMAND_TOOL_CONTRACTS.isolated_write.cardDescription,
    requiredInput: 'zsh command',
    scope: 'workspace',
    dependencies: ['ExecutionGrantBroker', 'MacOsIsolatedEnvironment'],
    sideEffects: ['isolated_code_execution', 'workspace_mutation'],
    requiresApproval: false,
    supportsLongTermGrant: false,
    revokeGrantHint: 'run_shell_command 的每次执行都使用短时单次工作区隔离授权。',
    riskLevel: 'critical',
    auditCategory: 'agent_execute',
    untrustedContext: false
  };
}

function createIsolatedReadCommandCard(): AgentCapabilityCard {
  return {
    id: 'builtin:run_isolated_read_command',
    name: ROC_COMMAND_TOOL_CONTRACTS.isolated_read.name,
    capabilityType: 'terminal_tool',
    description: ROC_COMMAND_TOOL_CONTRACTS.isolated_read.cardDescription,
    requiredInput: 'zsh command',
    scope: 'workspace',
    dependencies: ['ExecutionGrantBroker', 'MacOsIsolatedEnvironment'],
    sideEffects: ['isolated_code_execution'],
    requiresApproval: false,
    supportsLongTermGrant: false,
    revokeGrantHint: 'run_isolated_read_command 的每次执行都使用短时单次授权。',
    riskLevel: 'medium',
    auditCategory: 'agent_execute',
    untrustedContext: false
  };
}

function createTrustedHostCommandCard(): AgentCapabilityCard {
  return {
    id: 'builtin:run_trusted_host_command',
    name: ROC_COMMAND_TOOL_CONTRACTS.trusted_host.name,
    capabilityType: 'terminal_tool',
    description: ROC_COMMAND_TOOL_CONTRACTS.trusted_host.cardDescription,
    requiredInput: 'zsh command',
    scope: 'external',
    dependencies: ['ExecutionGrantBroker', 'native confirmation dialog'],
    sideEffects: ['host_code_execution', 'task_trace_audit'],
    requiresApproval: true,
    supportsLongTermGrant: false,
    revokeGrantHint: '每次调用都需要新的明确确认。',
    riskLevel: 'critical',
    auditCategory: 'agent_execute',
    untrustedContext: false
  };
}

function createWebReadCard(): AgentCapabilityCard {
  return {
    id: 'web:web_read',
    name: 'web_read',
    capabilityType: 'web_read',
    description: '读取公开网页正文；返回来源、抓取时间、SHA-256 和不可信标记。',
    requiredInput: 'url',
    scope: 'network',
    dependencies: ['explicit_url'],
    sideEffects: ['network_read'],
    requiresApproval: false,
    supportsLongTermGrant: true,
    revokeGrantHint: '在设置页网页与搜索授权中撤销。',
    riskLevel: 'medium',
    auditCategory: 'web_read',
    untrustedContext: true
  };
}

function createSelfConfigCard(): AgentCapabilityCard {
  return {
    id: 'builtin:roc_self_config',
    name: 'roc_self_config',
    capabilityType: 'terminal_tool',
    description:
      '只读检查 Roc 配置：返回路径、hooks schema/契约、当前快照与脱敏 settings；可校验配置或在确认后试跑现有 handler。不写配置。',
    requiredInput: "action: describe | read | validate | dry_run（validate 需 config，dry_run 需 handlerId）",
    scope: 'app',
    dependencies: ['SelfConfigService', 'HookConfigService', 'HookCommandRunner'],
    sideEffects: ['host_code_execution'],
    requiresApproval: false,
    supportsLongTermGrant: false,
    revokeGrantHint: 'roc_self_config 由 Roc 内置服务提供，不创建长期授权；dry_run 每次都单独确认。',
    riskLevel: 'high',
    auditCategory: 'agent_self_config',
    untrustedContext: false
  };
}

function createDeleteFileCard(approvalMode: ApprovalMode): AgentCapabilityCard {
  return {
    id: 'builtin:delete_file',
    name: 'delete_file',
    capabilityType: 'terminal_tool',
    description: '删除当前工作区文件或空目录；删除前写入恢复点。',
    requiredInput: 'file_path: /workspace/...',
    scope: 'workspace',
    dependencies: ['FileService'],
    sideEffects: ['workspace_delete', 'recovery_point_write'],
    requiresApproval: approvalMode === 'default',
    supportsLongTermGrant: false,
    revokeGrantHint: 'delete_file 由 Roc 内置文件服务提供，不创建长期授权。',
    riskLevel: 'high',
    auditCategory: 'workspace_delete',
    untrustedContext: false
  };
}

function createMcpToolCards(server: McpServerSnapshot, approvalMode: ApprovalMode, reservedNames: ReadonlySet<string>): AgentCapabilityCard[] {
  const requiresApproval = approvalMode === 'default';
  const approvalHint =
    approvalMode === 'default'
      ? '当前全局策略会在 MCP 调用时弹出审批卡。'
      : '当前全局策略会直接执行 MCP 调用。';

  if (server.id === 'exa-hosted') {
    return [
      {
        id: 'mcp:exa-hosted:web_search',
        name: 'web_search',
        capabilityType: 'mcp_tool',
        description: '搜索公开网络，返回可阅读和核实的结果。',
        requiredInput: 'query',
        scope: 'external',
        dependencies: [server.id],
        sideEffects: ['external_tool_call'],
        requiresApproval,
        supportsLongTermGrant: true,
        revokeGrantHint: `${approvalHint} supportsLongTermGrant 仅表示可长期保留该能力授权。`,
        riskLevel: server.riskLevel === undefined ? 'medium' : server.riskLevel,
        auditCategory: 'mcp_call',
        untrustedContext: true
      }
    ];
  }

  if (server.allowedTools === undefined) {
    return [];
  }

  return server.allowedTools.map((toolName) => {
    if (reservedNames.has(toolName)) {
      throw new Error(`run_capability_model_visible_name_reserved:${toolName}`);
    }
    return {
      id: `mcp:${server.id}:${toolName}`,
      name: toolName,
      capabilityType: 'mcp_tool',
      description: `${server.name} 的 ${toolName} 调用入口。`,
      requiredInput: 'tool-specific structured input',
      scope: 'external',
      dependencies: [server.id],
      sideEffects: ['external_tool_call'],
      requiresApproval,
      supportsLongTermGrant: true,
      revokeGrantHint: `${approvalHint} supportsLongTermGrant 仅表示可长期保留该能力授权。`,
      riskLevel: server.riskLevel === undefined ? 'medium' : server.riskLevel,
      auditCategory: 'mcp_call',
      untrustedContext: true
    };
  });
}
