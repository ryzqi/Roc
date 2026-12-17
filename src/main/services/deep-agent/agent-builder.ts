import {
  GENERAL_PURPOSE_SUBAGENT,
  createDeepAgent
} from 'deepagents';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ClientTool } from '@langchain/core/tools';
import type { SubAgent } from 'deepagents';
import { MessagesValue, StateSchema, type BaseCheckpointSaver, type BaseStore } from '@langchain/langgraph';
import { z } from 'zod';
import { describeHarnessTools, harnessImplementationHash, rocContextPolicyVersion } from './harness-revision';
import { dependencies } from '../../../../package.json';
import { hashToolInput } from './tool-effect-store';
import type { InterruptDecisionType, RunCapabilityManifestV1, RunExecutionSnapshot } from '../../../shared/types';
import type { RocHookMiddlewareOptions } from '../hooks';
import type { RescueToolCandidate } from '../forge-guardrails';
import type { RocCompositeBackend } from './backend';
import {
  createRocFilesystemPermissions,
  createRocReadOnlyFilesystemPermissions
} from './filesystem-tool-contract';
import { ensureRocHarnessProfilesRegistered } from './harness-profiles';
import {
  type ContextCompactionWiring,
  type MiddlewareStackContext,
  resolveMiddlewareStack,
  readMiddlewareName
} from './middleware-stack';
import { createEffectiveToolPolicy, type EffectiveToolPolicy } from './model-tool-exposure';
import { createCapabilityFilesystemMiddleware } from './framework-capability-middleware';
import type { AgentToolEffectStore } from './tool-effect-store';
import type { RunUsageLedger } from './run-usage-ledger';
import type { RunUsageObserver } from './run-usage-observer';
import type { ToolAdmissionObserver } from './tool-resource-coordinator';
import { DEEP_AGENT_BUILT_IN_TOOLS, type RuntimeSubagent } from './types';
import { DEEP_AGENT_RESERVED_TOOL_NAMES } from './base-tool-declarations';
import { createRuntimeToolCatalog } from './tools/runtime-catalog';
import type {ResearchTaskContext} from '../../../shared/schemas/research-task-facts';
import { TOOL_ROLE_IDS, type ToolRole } from './tools/roles';
import { ROC_GENERAL_PURPOSE_SUBAGENT_PROMPT, validateRuntimeSubagents } from './subagents';
import {bindResearchBatchReadTool} from '../../plugins/agent/research-batch-runtime';
import {RESEARCH_BATCH_READ_TOOL_NAME} from '../../plugins/agent/research-batch-tools';

export type DeepAgentBuildInput = {
  snapshot: RunExecutionSnapshot;
  usageLedger: RunUsageLedger;
  usageObserver: RunUsageObserver;
  model: BaseChatModel;
  systemPrompt: string;
  backend: RocCompositeBackend;
  store: BaseStore;
  memorySources: string[];
  skillSources: string[];
  subagents: RuntimeSubagent[];
  tools: ClientTool[];
  checkpointer: BaseCheckpointSaver | undefined;
  hookMiddleware?: RocHookMiddlewareOptions;
  toolEffectStore?: AgentToolEffectStore;
  observeToolAdmission?: ToolAdmissionObserver;
  contextCompaction: ContextCompactionWiring;
  loadResearchTaskContext?: () => Promise<ResearchTaskContext | null>;
  signal?: AbortSignal;
  initialToolGroup?: string;
};

type SubagentTools = NonNullable<SubAgent['tools']>;

type DeepAgentBuildPolicy = {
  runId: string;
  threadId: string;
  mode: RunExecutionSnapshot['mode'];
  capabilityManifest: RunCapabilityManifestV1;
  /**
   * 运行时注册进 ToolNode 的工具名全集：自定义工具 ∪ deepagents 内置工具。
   * 保留框架名称用于识别越权调用，即使 Plan 模式已排除写工具。
   */
  boundToolNames: readonly string[];
  filesystemPermissions: ReturnType<typeof createRocFilesystemPermissions>;
  interruptOn: NonNullable<Parameters<typeof createDeepAgent>[0]>['interruptOn'];
  workspaceHash: string | null;
  workspacePath: string | null;
  workspaceIdentity: RunExecutionSnapshot['workspaceIdentity'];
  researchProjectId: RunExecutionSnapshot['researchProjectId'];
};

/**
 * langchain 的 interruptOn 只接受 approve/edit/reject；Roc 的能力清单多一个科研闸门的
 * 'revise'（由闸门工具在 resume 后自己解析）。这里在交给 langchain 前收敛，
 * 并保证至少保留 approve/reject，避免全部被过滤后触发 langchain 建 schema 失败。
 */
function toLangchainAllowedDecisions(
  allowedDecisions: readonly InterruptDecisionType[]
): Array<'approve' | 'edit' | 'reject'> {
  const decisions = allowedDecisions.filter(
    (decision): decision is 'approve' | 'edit' | 'reject' => decision !== 'revise'
  );
  if (decisions.length > 0) {
    return decisions;
  }
  return allowedDecisions.includes('reject') ? ['reject'] : ['approve'];
}

function compileDeepAgentBuildPolicy(input: DeepAgentBuildInput): DeepAgentBuildPolicy {
  const { snapshot } = input;
  return {
    runId: snapshot.runId,
    threadId: snapshot.threadId,
    mode: snapshot.mode,
    capabilityManifest: snapshot.capabilityManifest,
    boundToolNames: [
      ...new Set([...input.tools.map((tool) => tool.name), ...DEEP_AGENT_BUILT_IN_TOOLS])
    ],
    filesystemPermissions: snapshot.mode === 'plan'
      ? createRocReadOnlyFilesystemPermissions()
      : createRocFilesystemPermissions(),
    interruptOn: compileInterruptPolicy(snapshot),
    workspaceHash: snapshot.workspace === null ? null : snapshot.workspace.hash,
    workspacePath: snapshot.workspace === null ? null : snapshot.workspace.path,
    workspaceIdentity: snapshot.workspaceIdentity,
    researchProjectId: snapshot.researchProjectId ?? null
  };
}

function compileInterruptPolicy(
  snapshot: RunExecutionSnapshot
): DeepAgentBuildPolicy['interruptOn'] {
  const interruptOn: NonNullable<DeepAgentBuildPolicy['interruptOn']> = {};
  for (const tool of snapshot.capabilityManifest.tools) {
    if (tool.approvalPolicy.kind === 'required') {
      interruptOn[tool.modelVisibleName] = {
        allowedDecisions: toLangchainAllowedDecisions(tool.approvalPolicy.allowedDecisions)
      };
    }
  }
  if (
    snapshot.runOrigin === 'workbench_creation' &&
    (snapshot.workflowHint === 'propose_background_task' || snapshot.workflowHint === 'background_task_change')
  ) {
    interruptOn.update_background_task = {
      allowedDecisions: ['approve', 'edit', 'reject']
    };
    interruptOn.cancel_background_task = {
      allowedDecisions: ['approve', 'edit', 'reject']
    };
  }
  return Object.keys(interruptOn).length === 0 ? undefined : interruptOn;
}

export function buildDeepAgent(input: DeepAgentBuildInput): { agent: ReturnType<typeof createDeepAgent>; revision: string } {
  ensureRocHarnessProfilesRegistered();
  let initialGroup = input.initialToolGroup;
  if (initialGroup === undefined) {
    if (input.snapshot.mode === 'plan') initialGroup = 'workspace';
    else if (input.snapshot.workflowHint === 'propose_background_task') initialGroup = 'schedule';
    else if (input.snapshot.workflowHint === 'background_task_change') initialGroup = 'schedule_change';
    else initialGroup = input.snapshot.researchProjectId ? 'project' : 'conversation';
  }
  const mainTools = createEffectiveToolPolicy(input.snapshot.capabilityManifest, 'main', input.snapshot.mode, {runId: input.snapshot.runId, initialGroup});
  const selectTools = mainTools.createSelectToolsTool();
  const runtimeTools = bindResearchBatchReadTool({
    tools: [...input.tools, ...(selectTools ? [selectTools] : [])], policy: mainTools, snapshot: input.snapshot,
    ledger: input.usageLedger, usageObserver: input.usageObserver, signal: input.signal
  });
  const policy = compileDeepAgentBuildPolicy({...input, tools: runtimeTools});
  const tools = policy.mode === 'plan' ? runtimeTools.filter(tool =>
    mainTools.allowedTools.has(tool.name) && !DEEP_AGENT_RESERVED_TOOL_NAMES.has(tool.name)
  ) : runtimeTools;
  const {subagents, childToolPolicies} = createDeepAgentSubagentSpecs(input, policy, tools);
  const knownToolCandidates = () => [...tools.map(createRescueToolCandidate), ...DEEP_AGENT_BUILT_IN_TOOLS];
  const middleware = resolveMiddlewareStack(
    {...createMiddlewareStackContext(input, policy, mainTools, knownToolCandidates), childToolPolicies,
      executeTool: tools.find(tool => tool.name === 'execute')}
  );
  const revision = input.usageLedger.freezeRevision(input.snapshot.runId, {
    schemaVersion: 1, implementation: harnessImplementationHash, adapterVersion: 1, frameworkVersions: dependencies, model: input.snapshot.model,
    manifest: input.snapshot.capabilityManifest, contextPolicyVersion: rocContextPolicyVersion,
    promptHash: hashToolInput(input.systemPrompt),
    tools: describeHarnessTools(tools),
    toolGroups: mainTools.describeDiscovery(),
    middleware: middleware.map(readMiddlewareName),
    permissions: policy.filesystemPermissions,
    subagents: subagents.map(spec => ({
      name: spec.name, description: spec.description, systemPrompt: spec.systemPrompt,
      skills: spec.skills ?? [],
      tools: (spec.tools ?? []).map(tool => typeof tool === 'string' ? tool : tool.name),
      permissions: spec.permissions ?? policy.filesystemPermissions,
      rolePolicy: childToolPolicies.get(spec.name)?.rolePolicy
    }))
  });
  const agent = createDeepAgent({
    // Roc independently verifies the message history from each saved root checkpoint.
    stateSchema: new StateSchema({ messages: MessagesValue }),
    model: input.model,
    systemPrompt: input.systemPrompt,
    backend: input.backend,
    store: input.store,
    memory: policy.mode === 'plan' ? [] : input.memorySources,
    skills: input.skillSources,
    subagents,
    tools: tools.filter(tool => tool.name !== 'execute'),
    permissions: policy.filesystemPermissions,
    interruptOn: policy.interruptOn,
    checkpointer: input.checkpointer,
    middleware
  });
  return { agent, revision };
}

function createMiddlewareStackContext(
  input: DeepAgentBuildInput,
  policy: DeepAgentBuildPolicy,
  toolPolicy: EffectiveToolPolicy,
  knownToolCandidates: () => RescueToolCandidate[]
): MiddlewareStackContext {
  return {
    backend: input.backend,
    usageLedger: input.usageLedger,
    modelConfig: input.snapshot.modelConfig,
    usageObserver: input.usageObserver,
    contextCompaction: input.contextCompaction,
    executionScope: toolPolicy.scope,
    toolPolicy,
    hookMiddleware: input.hookMiddleware,
    knownToolCandidates,
    memorySources: input.memorySources,
    model: input.model,
    policy,
    observeToolAdmission: input.observeToolAdmission,
    toolEffectStore: input.toolEffectStore,
    taskContract: input.snapshot.taskContract,
    loadResearchTaskContext: input.loadResearchTaskContext
  };
}

/**
 * 子代理拿不到主 agent 的工具全集，所以 rescue 不装在 subagent scope；spec 已经按 scope 把它挡掉，
 * 这里只需给出一个永不被调用的候选集来源，用抛错替代空数组，免得将来 spec 改了却静默拿到空候选。
 */
function subagentToolCandidates(): () => RescueToolCandidate[] {
  return () => {
    throw new Error('agent_subagent_rescue_candidates_unavailable');
  };
}

function createDeepAgentSubagentSpecs(input: DeepAgentBuildInput, policy: DeepAgentBuildPolicy, tools: ClientTool[]) {
  const declarativeSubagents = requireDeclarativeSubagents(input.subagents);
  const parentPolicy = createEffectiveToolPolicy(policy.capabilityManifest, 'subagent', policy.mode);
  const scopedTools = tools.filter(tool => parentPolicy.allowedTools.has(tool.name) && tool.name !== 'select_tools');
  const roleCatalog = createRuntimeToolCatalog(policy.capabilityManifest.tools, scopedTools, parentPolicy.allowedTools);
  const permissions = createRocReadOnlyFilesystemPermissions();
  const specs = [
    { ...GENERAL_PURPOSE_SUBAGENT,
      description: 'Read supplied context and workspace files for a bounded general task.',
      systemPrompt: ROC_GENERAL_PURPOSE_SUBAGENT_PROMPT,
      // SAFETY: These are client tools filtered to the subagent scope, with names resolved at runtime.
      tools: scopedTools as unknown as SubagentTools, skills: [] },
    ...declarativeSubagents
  ];
  validateRuntimeSubagents(specs);
  const childToolPolicies = new Map<string, EffectiveToolPolicy>();
  const subagents = specs.map(spec => {
    if (!(TOOL_ROLE_IDS as readonly string[]).includes(spec.name)) throw new Error(`tool_role_unknown:${spec.name}`);
    // Explicit custom tools plus framework reads. Readonly filesystem defaults
    // also remove write names from discovery/dispatch, even with an older write grant.
    const declaredNames = new Set((spec.tools ?? scopedTools).map(tool => typeof tool === 'string' ? tool : tool.name));
    const availableNames = [...new Set([...declaredNames, 'ls', 'read_file', 'glob', 'grep', 'select_tools', RESEARCH_BATCH_READ_TOOL_NAME])]
      .filter(name => parentPolicy.allowedTools.has(name) && !['write_file', 'edit_file', 'delete', 'delete_file', 'execute'].includes(name));
    const toolPolicy = createEffectiveToolPolicy(policy.capabilityManifest, 'subagent', policy.mode, {
      runId: input.snapshot.runId, allowedToolNames: availableNames, role: spec.name as ToolRole, roleCatalog
    });
    childToolPolicies.set(spec.name, toolPolicy);
    const scopedSpecTools = (spec.tools ?? scopedTools).filter(tool => {
      const name = typeof tool === 'string' ? tool : tool.name;
      return name !== 'select_tools' && name !== RESEARCH_BATCH_READ_TOOL_NAME && toolPolicy.allowedTools.has(name);
    });
    const childTools = bindResearchBatchReadTool({
      tools: scopedSpecTools.map(tool => {
        if (typeof tool !== 'string') return tool;
        const implementation = scopedTools.find(candidate => candidate.name === tool);
        if (!implementation) throw new Error(`subagent_tool_implementation_missing:${tool}`);
        return implementation;
      }), policy: toolPolicy, snapshot: input.snapshot, ledger: input.usageLedger,
      usageObserver: input.usageObserver, signal: input.signal
    });
    const selectTools = toolPolicy.createSelectToolsTool();
    if (selectTools) childTools.push(selectTools);
    // Each child gets its own stateful guardrails. Deep Agents installs skills,
    // tool-call repair and provider caching around the declared Roc policy.
    const childPolicy = {...policy, filesystemPermissions: permissions, boundToolNames: [...toolPolicy.allowedTools]};
    const guardrails = resolveMiddlewareStack(createMiddlewareStackContext(input, childPolicy, toolPolicy, subagentToolCandidates()));
    const filesystem = createCapabilityFilesystemMiddleware(input.backend, permissions, policy.capabilityManifest, 'subagent', toolPolicy.allowedTools);
    return {
      ...spec,
      mode: 'isolated' as const,
      // SAFETY: Child tools are resolved against the role manifest before binding the dynamic tuple.
      tools: childTools as unknown as SubagentTools,
      permissions,
      ...(policy.interruptOn === undefined ? {} : { interruptOn: policy.interruptOn }),
      middleware: [
        ...(spec.middleware ?? []),
        {...filesystem, tools: filesystem.tools?.filter(tool => toolPolicy.allowedTools.has(tool.name))},
        ...guardrails
      ]
    };
  });
  return {subagents, childToolPolicies};
}

function requireDeclarativeSubagents(subagents: RuntimeSubagent[]): SubAgent[] {
  return subagents.map(subagent => {
    if (!isSubAgentSpec(subagent)) {
      throw new Error(`agent_subagent_safety_contract_unsupported:${subagent.name}`);
    }
    return subagent;
  });
}

function isSubAgentSpec(subagent: RuntimeSubagent): subagent is SubAgent {
  return 'systemPrompt' in subagent;
}

function createRescueToolCandidate(tool: ClientTool): RescueToolCandidate {
  const schema = 'schema' in tool ? tool.schema : undefined;
  if (!(schema instanceof z.ZodObject)) {
    return tool.name;
  }
  return {
    name: tool.name,
    acceptsBareArgs: (args) => acceptsBareArgs(schema, args)
  };
}

function acceptsBareArgs(schema: z.ZodObject, args: Record<string, unknown>): boolean {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    return false;
  }
  return Object.keys(args).every((key) => Object.prototype.hasOwnProperty.call(parsed.data, key));
}
