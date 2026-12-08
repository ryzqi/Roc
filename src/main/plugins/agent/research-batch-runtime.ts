import {DynamicStructuredTool, type ClientTool, type StructuredToolInterface} from '@langchain/core/tools';
import type {RunExecutionSnapshot} from '../../../shared/types';
import type {EffectiveToolPolicy} from '../../services/deep-agent/model-tool-exposure';
import {registerPendingRead} from '../../services/deep-agent/prepared-tool-effect';
import type {RunUsageLedger} from '../../services/deep-agent/run-usage-ledger';
import type {RunUsageObserver} from '../../services/deep-agent/run-usage-observer';
import {readToolRoleExecution} from '../../services/deep-agent/tools/role-execution';
import {createToolRoleReceipt} from '../../services/deep-agent/tools/roles';
import type {ResearchToolDescriptor} from './research-tools';
import {createResearchBatchReadTool, createResearchBatchReadUsageObserver,
  RESEARCH_BATCH_READ_TARGETS, RESEARCH_BATCH_READ_TOOL_NAME} from './research-batch-tools';

/** Runtime factories need the role policy and durable ledger, unlike ordinary research factories. */
export const RESEARCH_RUNTIME_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [{
  name: RESEARCH_BATCH_READ_TOOL_NAME, scope: 'memory', effectClass: 'none', riskLevel: 'low',
  executionScopes: ['main', 'subagent']
}];

const targets = new Set<string>(Object.values(RESEARCH_BATCH_READ_TARGETS));
const auditedReads = new WeakMap<StructuredToolInterface, {
  name: string; invoke: StructuredToolInterface['invoke']; func: DynamicStructuredTool['func']; schema: unknown;
}>();

/** Called only by the actual project-bound factory, after its closures and handle caches exist. */
export function registerResearchBatchReadTargets<T extends StructuredToolInterface>(tools: T[]): T[] {
  for (const candidate of tools) {
    if (!targets.has(candidate.name)) continue;
    if (!(candidate instanceof DynamicStructuredTool) || Object.getPrototypeOf(candidate) !== DynamicStructuredTool.prototype ||
      candidate.defaultConfig !== undefined) throw new Error('research_batch_read_wrapper_unsupported');
    auditedReads.set(candidate, {name: candidate.name, invoke: candidate.invoke, func: candidate.func, schema: candidate.schema});
  }
  return tools;
}

export function bindResearchBatchReadTool(input: {
  tools: readonly ClientTool[]; policy: EffectiveToolPolicy; snapshot: RunExecutionSnapshot;
  ledger: RunUsageLedger; usageObserver: RunUsageObserver; signal?: AbortSignal;
}): ClientTool[] {
  // A main-bound batch must never be inherited by a child.
  const tools = input.tools.filter(candidate => candidate.name !== RESEARCH_BATCH_READ_TOOL_NAME);
  if (!input.policy.allowedTools.has(RESEARCH_BATCH_READ_TOOL_NAME)) return tools;
  const projectId = input.snapshot.researchProjectId;
  if (!projectId || input.snapshot.mode === 'plan') throw new Error('research_batch_read_context_unavailable');
  const batchContract = input.policy.contracts.get(RESEARCH_BATCH_READ_TOOL_NAME);
  if (!batchContract || batchContract.canonicalIdentity !== `research:${RESEARCH_BATCH_READ_TOOL_NAME}` ||
    batchContract.provenance.kind !== 'builtin' || batchContract.provenance.source !== 'roc' ||
    batchContract.effectClass !== 'none' || batchContract.idempotencyStrategy !== 'none' ||
    batchContract.approvalPolicy.kind !== 'none' || batchContract.resourceScope !== 'memory') {
    throw new Error('research_batch_read_contract_invalid');
  }
  const authorized = tools.filter((candidate): candidate is StructuredToolInterface =>
    targets.has(candidate.name) && input.policy.allowedTools.has(candidate.name) && 'invoke' in candidate);
  const observer = createResearchBatchReadUsageObserver({
    ledger: input.ledger, runId: input.snapshot.runId, limits: input.snapshot.modelConfig,
    usageObserver: input.usageObserver,
    describeTool: name => {
      const described = input.policy.describeTool(name);
      if (!described || !input.policy.rolePolicy) return described;
      const execution = readToolRoleExecution();
      if (!execution || execution.runId !== input.snapshot.runId || execution.role !== input.policy.rolePolicy.role) {
        throw new Error('research_batch_read_role_context_missing');
      }
      return {...described, roleReceipt: createToolRoleReceipt(input.policy.rolePolicy, {
        ...execution, actualToolNames: [...input.policy.selectModelTools([])]
      })};
    }
  });
  tools.push(createResearchBatchReadTool({
    authorizedTools: authorized, contracts: [...input.policy.contracts.values()], scope: input.policy.scope,
    context: {projectId, runId: input.snapshot.runId, threadId: input.snapshot.threadId},
    signal: input.signal ?? new AbortController().signal, observer,
    dispatchRead: ({tool, args, config, observation}) => {
      const audited = auditedReads.get(tool);
      const contract = observation.contract;
      if (!audited || !(tool instanceof DynamicStructuredTool) || tool.name !== audited.name ||
        tool.invoke !== audited.invoke || tool.invoke !== DynamicStructuredTool.prototype.invoke ||
        tool.call !== DynamicStructuredTool.prototype.call || tool.func !== audited.func || tool.schema !== audited.schema ||
        tool.defaultConfig !== undefined || !contract || contract.effectClass !== 'none' ||
        !['app', 'memory'].includes(contract.resourceScope)) {
        return Promise.reject(new Error('research_batch_read_runtime_target_invalid'));
      }
      config.signal?.throwIfAborted();
      // These four factories capture the real run signal. The independent wrapper
      // signal prevents LangChain's abort race from hiding a still-running handler.
      // The batch wait has its own deadline; admission retains the full promise.
      return registerPendingRead(() => tool.invoke(args, {...config, signal: new AbortController().signal}));
    }
    // network_read remains denied: this dispatcher does not bypass Effect Store.
  }));
  return tools;
}
