import { createDeepAgent } from 'deepagents';
import { toolRetryMiddleware } from 'langchain';

import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode, RunExecutionSnapshot } from '../../../shared/types';
import { RTKBinaryManager, createRTKMiddleware } from '../../../rtk-integration';
import { createRocHookMiddleware } from '../hooks';
import type { RocHookMiddlewareOptions } from '../hooks';
import {
  createFilesystemToolErrorMiddleware,
  createForgeCleanupMiddleware,
  createForgeIterationTrackingMiddleware,
  createModelOutputIntegrityMiddleware,
  createRescueParsingMiddleware,
  createToolResolutionMiddleware,
  createToolRuntimeErrorMiddleware,
  handleNetworkToolRetryFailure,
  shouldRetryNetworkToolError
} from '../forge-guardrails';
import type { RescueToolCandidate } from '../forge-guardrails';
import type { RocCompositeBackend } from './backend';
import type { ContextArtifactStore } from './context/context-artifact-store';
import type { ContextCapacityProfile, ContextTokenCounter } from './context/context-capacity';
import {
  createRocContextCompactionMiddleware,
  type PreCompactionFlushRecorder,
  type RocContextCompactionOptions
} from './context/context-compaction-pipeline';
import { createRocFilesystemPathPolicyMiddleware } from './filesystem-path-policy';
import {
  createRocCapabilityToolExposureMiddleware,
  createRocPlanRuntimeToolGuardMiddleware,
  createRocPlanToolExposureMiddleware
} from './model-tool-exposure';
import { createRocPlanFilesystemDefaultPathMiddleware } from './plan-filesystem-defaults';
import { createRocPlanReadOnlyMemoryMiddleware } from './plan-readonly-tools';
import { createRocShellPolicyMiddleware } from './shell-policy';
import { createToolEffectIdempotencyMiddleware } from './tool-effect-idempotency';
import type { AgentToolEffectStore } from './tool-effect-store';
import type { RunUsageLedger, RunModelConfig } from './run-usage-ledger';
import type { TaskContract } from '../../../shared/schemas/task-acceptance';
import type { RunUsageObserver } from './run-usage-observer';
import { createRunUsageMiddleware, createRunCorrectionMiddleware } from './run-usage-middleware';
import { createResponseContractMiddleware } from './response-contract-middleware';
import { createCapabilityFilesystemMiddleware, createCapabilityMemoryMiddleware, createCapabilityTodoMiddleware } from './framework-capability-middleware';
import type { FilesystemPermission } from 'deepagents';
import { createToolProtocolMiddleware } from './tool-protocol';

import { createPreparedToolEffectMiddleware, createFinalToolGuardMiddleware, createToolAdmissionMiddleware } from './prepared-tool-effect';
import type { ToolAdmissionObserver } from './tool-resource-coordinator';
import {createResearchTaskContextMiddleware} from './research-task-context-middleware';
import {createResearchToolRouter} from './research-tool-routing';
import type {ResearchTaskContext} from '../../../shared/schemas/research-task-facts';

const NETWORK_SENSITIVE_TOOLS = ['web_read', 'web_search'] as const;

export type DeepAgentMiddleware = NonNullable<NonNullable<Parameters<typeof createDeepAgent>[0]>['middleware']>[number];

export type ContextCompactionWiring = {
  artifactStore: ContextArtifactStore;
  artifactRecoveryEnabled?: boolean;
  capacityProfile: ContextCapacityProfile;
  callbacks?: RocContextCompactionOptions['callbacks'];
  usageObserver: RunUsageObserver;
  emitEvent: RocContextCompactionOptions['emitEvent'];
  sessionHistory: PreCompactionFlushRecorder;
  tokenCounter: ContextTokenCounter;
};

/** 一次构建里所有 middleware 共用的决定：谁在哪个 scope、哪种 mode 下装配，以及各自要的依赖。 */
export type MiddlewareStackPolicy = {
  boundToolNames: readonly string[];
  capabilityManifest: RunCapabilityManifestV1;
  filesystemPermissions: FilesystemPermission[];
  mode: RunExecutionMode;
  runId: string;
  threadId: string;
  workspaceHash: string | null;
  workspacePath: string | null;
  workspaceIdentity: RunExecutionSnapshot['workspaceIdentity'];
  researchProjectId: RunExecutionSnapshot['researchProjectId'];
};

export type MiddlewareStackContext = {
  usageLedger: RunUsageLedger;
  modelConfig: RunModelConfig;
  usageObserver: RunUsageObserver;
  backend: RocCompositeBackend;
  contextCompaction: ContextCompactionWiring;
  executionScope: RunCapabilityExecutionScopeV1;
  hookMiddleware: RocHookMiddlewareOptions | undefined;
  /**
   * 供 rescue 解析用的工具候选集。惰性求值：只有 main scope 真的装 rescue 时才会调用，
   * 而候选集在 plan mode 下要按模型可见性过滤，算它并不便宜。
   */
  knownToolCandidates: () => RescueToolCandidate[];
  memorySources: readonly string[];
  model: BaseChatModel;
  policy: MiddlewareStackPolicy;
  observeToolAdmission?: ToolAdmissionObserver;
  toolEffectStore: AgentToolEffectStore | undefined;
  taskContract: TaskContract;
  loadResearchTaskContext?: () => Promise<ResearchTaskContext | null>;
};

type MiddlewareStackEntry = {
  /** 必须与 `create` 造出来的 middleware 自报的 name 一致；由 spec 一致性测试守住。 */
  name: string;
  scopes: readonly RunCapabilityExecutionScopeV1[];
  modes: readonly RunExecutionMode[];
  /** 返回 null = 这次构建不装它（依赖缺失或条件不满足）。 */
  create: (context: MiddlewareStackContext) => DeepAgentMiddleware | null;
};

const ALL_SCOPES: readonly RunCapabilityExecutionScopeV1[] = ['main', 'subagent'];
const ALL_MODES: readonly RunExecutionMode[] = ['plan', 'run', 'task'];

/**
 * Roc guardrail 栈的唯一顺序来源。
 *
 * 顺序即语义：langchain 的 before hook 按声明序执行、after hook 反序执行，wrap hook 以第一个为最外层。
 * 所以"谁在谁前面"是 interface 事实，不是排版偏好 —— 从前它散在 main / plan subagent / run subagent
 * 三个手写数组里，读者要同时对齐三处才能回答一个顺序问题。现在改一格顺序只有一处可改。
 *
 * 同名条目会在 deepagents 默认段或模型 profile 尾段的原位置替换框架条目；
 * 新增条目按这里的顺序接在默认段之后、profile 尾段之前。框架段的位置由 createDeepAgent 拥有。
 */
const MIDDLEWARE_STACK_SPEC: readonly MiddlewareStackEntry[] = [
  {
    name: 'FilesystemMiddleware', scopes: ['main'], modes: ALL_MODES,
    create: context => createCapabilityFilesystemMiddleware(context.backend, context.policy.filesystemPermissions,
      context.policy.capabilityManifest, 'main')
  },
  {
    name: 'MemoryMiddleware', scopes: ['main'], modes: ['run', 'task'],
    create: context => context.memorySources.length === 0 ? null
      : createCapabilityMemoryMiddleware(context.backend, context.memorySources, context.policy.capabilityManifest)
  },
  {name: 'RocResearchTaskContextMiddleware', scopes: ALL_SCOPES, modes: ALL_MODES,
    create: context => context.loadResearchTaskContext === undefined ? null
      : createResearchTaskContextMiddleware(context.loadResearchTaskContext)},
  { name: 'RocPreparedToolEffectMiddleware', scopes: ALL_SCOPES, modes: ALL_MODES, create: () => createPreparedToolEffectMiddleware() },
  {
    name: 'RocRunCorrectionMiddleware',
    scopes: ['main'],
    modes: ALL_MODES,
    create: context => createRunCorrectionMiddleware(context.usageLedger, context.policy.runId)
  },
  {
    name: 'RocResponseContractMiddleware',
    scopes: ['main'],
    modes: ALL_MODES,
    create: context => context.taskContract.responseContract === undefined ? null
      : createResponseContractMiddleware(context.policy.runId, context.taskContract.responseContract)
  },
  {
    name: 'todoListMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: context => createCapabilityTodoMiddleware(context.policy.capabilityManifest, context.executionScope)
  },
  {
    // main scope 收 run 级 hook 事件，subagent scope 只收 tool 级：子代理不产生 run 生命周期。
    name: 'RocHookMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => context.hookMiddleware === undefined
      ? null
      : createRocHookMiddleware({
          ...context.hookMiddleware,
          scope: context.executionScope === 'main' ? 'run' : 'tool'
        })
  },
  {
    name: 'RocPlanReadOnlyMemoryMiddleware',
    scopes: ALL_SCOPES,
    modes: ['plan'],
    create: (context) => createRocPlanReadOnlyMemoryMiddleware({
      backend: context.backend,
      memorySources: [...context.memorySources]
    })
  },
  {
    name: 'RocPlanToolExposureMiddleware',
    scopes: ALL_SCOPES,
    modes: ['plan'],
    create: () => createRocPlanToolExposureMiddleware()
  },
  {
    name: 'RocPlanRuntimeToolGuardMiddleware',
    scopes: ALL_SCOPES,
    modes: ['plan'],
    create: () => createRocPlanRuntimeToolGuardMiddleware()
  },
  {
    name: 'RocPlanFilesystemDefaultPathMiddleware',
    scopes: ALL_SCOPES,
    modes: ['plan'],
    create: () => createRocPlanFilesystemDefaultPathMiddleware()
  },
  {
    // shell 路径策略必须在 RTK 改写命令之前：RTK 改写后的命令不再是用户写的那条。
    name: 'RocShellPolicyMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => createRocShellPolicyMiddleware({ workspacePath: context.policy.workspacePath })
  },
  {
    name: 'RTKMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createRTKMiddleware(new RTKBinaryManager())
  },
  {
    name: 'RocToolProtocolMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => createToolProtocolMiddleware({
      capabilityManifest: context.policy.capabilityManifest,
      executionScope: context.executionScope,
      boundToolNames: context.policy.boundToolNames
    })
  },
  {
    name: 'ForgeIterationTrackingMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createForgeIterationTrackingMiddleware()
  },
  {
    // 路径策略先判越界，再由 filesystem 错误分类去解释失败原因。
    name: 'RocFilesystemPathPolicyMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createRocFilesystemPathPolicyMiddleware()
  },
  {
    name: 'ForgeFilesystemToolErrorMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createFilesystemToolErrorMiddleware()
  },
  {
    // Intersect framework-added tools before context sizing and usage accounting.
    name: 'RocCapabilityToolExposureMiddleware', scopes: ALL_SCOPES, modes: ALL_MODES,
    create: context => createRocCapabilityToolExposureMiddleware(
      context.policy.capabilityManifest, context.executionScope, context.policy.mode === 'run'
    )
  },
  {
    // Roc's compaction pipeline is the only middleware entry for context compaction.
    name: 'RocContextCompactionPipeline',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => createRocContextCompactionMiddleware({
      artifactStore: context.contextCompaction.artifactStore,
      readControlState: () => context.usageLedger.readContextControlState(context.policy.runId),
      artifactRecoveryEnabled: context.contextCompaction.artifactRecoveryEnabled,
      capacityProfile: context.contextCompaction.capacityProfile,
      callbacks: context.contextCompaction.callbacks,
      usageObserver: context.usageObserver,
      emitEvent: context.contextCompaction.emitEvent,
      mode: context.policy.mode,
      model: context.model,
      runId: context.policy.runId,
      sessionHistory: context.contextCompaction.sessionHistory,
      threadId: context.policy.threadId,
      tokenCounter: context.contextCompaction.tokenCounter,
      workspaceHash: context.policy.workspaceHash,
      workspacePath: context.policy.workspacePath
    })
  },
  {
    // afterModel runs in reverse order: rescue first, integrity before other completion hooks.
    name: 'RocModelOutputIntegrityMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => createModelOutputIntegrityMiddleware(context.policy.runId)
  },
  {
    // rescue 只装在 main：候选集来自主 agent 的工具全集，子代理拿不到完整视图。
    name: 'ForgeRescueParsingMiddleware',
    scopes: ['main'],
    modes: ALL_MODES,
    create: (context) => createRescueParsingMiddleware({
      availableTools: context.knownToolCandidates,
      selectToolNames: context.policy.mode === 'run'
        ? createResearchToolRouter(context.policy.capabilityManifest) : undefined
    })
  },
  {
    name: 'toolRetryMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => toolRetryMiddleware({
      maxRetries: 2,
      tools: [...NETWORK_SENSITIVE_TOOLS],
      onFailure: handleNetworkToolRetryFailure,
      retryOn: shouldRetryNetworkToolError,
      backoffFactor: 1.5
    })
  },
  {
    name: 'RocToolAdmissionMiddleware', scopes: ALL_SCOPES, modes: ALL_MODES,
    create: context => createToolAdmissionMiddleware({
      runId: context.policy.runId,
      maxConcurrent: 4,
      manifest: context.policy.capabilityManifest,
      workspaceHash: context.policy.workspaceHash,
      workspacePath: context.policy.workspacePath,
      workspaceIdentity: context.policy.workspaceIdentity,
      researchProjectId: context.policy.researchProjectId,
      observeAdmission: context.observeToolAdmission
    })
  },
  {
    name: 'RocRunUsageMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: context => createRunUsageMiddleware(
      context.usageLedger,
      context.policy.runId,
      context.modelConfig,
      context.usageObserver,
      context.toolEffectStore,
      context.taskContract,
      context.contextCompaction.tokenCounter
    )
  },
  {
    name: 'RocToolRuntimeErrorMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createToolRuntimeErrorMiddleware()
  },
  {
    name: 'ForgeToolResolutionMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: () => createToolResolutionMiddleware()
  },
  {
    // 幂等记账要包在产品错误映射之内、工具处理器之外，才能看到最终 outcome。
    name: 'RocToolEffectIdempotencyMiddleware',
    scopes: ALL_SCOPES,
    modes: ALL_MODES,
    create: (context) => context.toolEffectStore === undefined
      ? null
      : createToolEffectIdempotencyMiddleware({
          runId: context.policy.runId,
          threadId: context.policy.threadId,
          store: context.toolEffectStore,
          capabilityManifest: context.policy.capabilityManifest
        })
  },
  {
    name: 'RocFinalToolGuardMiddleware', scopes: ALL_SCOPES, modes: ALL_MODES,
    create: context => createFinalToolGuardMiddleware({ manifest: context.policy.capabilityManifest, scope: context.executionScope, boundToolNames: context.policy.boundToolNames })
  },
  {
    name: 'ForgeCleanupMiddleware',
    scopes: ['main'],
    modes: ALL_MODES,
    create: () => createForgeCleanupMiddleware()
  }
];

/** 按 scope 与 mode 解出这次构建实际要装的 Roc guardrail 栈，顺序由 spec 决定。 */
export function resolveMiddlewareStack(context: MiddlewareStackContext): DeepAgentMiddleware[] {
  const stack: DeepAgentMiddleware[] = [];
  for (const entry of MIDDLEWARE_STACK_SPEC) {
    if (!entry.scopes.includes(context.executionScope) || !entry.modes.includes(context.policy.mode)) {
      continue;
    }
    const middleware = entry.create(context);
    if (middleware !== null) {
      stack.push(middleware);
    }
  }
  return stack;
}

/**
 * spec 里每格声明的 name 必须与它造出来的 middleware 自报的 name 一致，否则 spec 就只是注释。
 * 一致性由 `resolveMiddlewareStack` 的返回值守住：它装出来的 middleware 自报什么名字，
 * 测试就拿到什么名字，与 spec 声明对不上时断言会失败。
 */
export function readMiddlewareName(middleware: DeepAgentMiddleware): string {
  if (!('name' in middleware) || typeof middleware.name !== 'string' || middleware.name.length === 0) {
    throw new Error('middleware_stack_entry_name_missing');
  }
  return middleware.name;
}
