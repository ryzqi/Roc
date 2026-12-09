import {randomUUID} from 'node:crypto';
import {ToolMessage} from '@langchain/core/messages';
import {DynamicStructuredTool, type StructuredToolInterface, type ToolRunnableConfig} from '@langchain/core/tools';
import {z} from 'zod';
import {runCapabilityManifestToolSchema} from '../../../shared/schemas/agent';
import {literatureGetImportToolSchema} from '../../../shared/schemas/literature-import';
import {listPaperAcquisitionToolSchema} from '../../../shared/schemas/literature-acquisition';
import {scientificContextBudgetSchema} from '../../../shared/schemas/research-scientific-context';
import {wikiSectionReadSchema} from '../../../shared/schemas/research-wiki-pages';
import type {RunCapabilityExecutionScopeV1, RunCapabilityManifestToolV1} from '../../../shared/types';
import type {RunModelConfig, RunUsageLedger} from '../../services/deep-agent/run-usage-ledger';
import type {RunUsageObserver} from '../../services/deep-agent/run-usage-observer';
import {hashToolInput} from '../../services/deep-agent/tool-effect-store';
import {freezeCatalogValue} from '../../services/deep-agent/tools/catalog/schema';
import type {ToolCatalogObservation} from '../../services/deep-agent/tools/runtime-catalog';
import type {ToolRoleReceipt} from '../../services/deep-agent/tools/roles';

export const RESEARCH_BATCH_READ_TOOL_NAME = 'research_batch_read';
export const RESEARCH_BATCH_READ_TARGETS = Object.freeze({
  literature_status: 'research_literature_status',
  artifact_read: 'research_read_artifact',
  scientific_context: 'research_read_scientific_context',
  wiki_read_section: 'research_wiki_read_section'
} as const);
export const RESEARCH_BATCH_READ_TARGET_NAMES = Object.freeze([
  ...Object.values(RESEARCH_BATCH_READ_TARGETS), 'research_wiki_read_content'
] as const);

/** Only selectors for existing read tools. Run, project and capability names are never model input. */
export const researchBatchReadOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('literature_status'),
    metadataImport: literatureGetImportToolSchema.optional(),
    processing: listPaperAcquisitionToolSchema.optional()
  }).strict().refine(request => request.metadataImport === undefined ||
    (request.processing?.operationId === undefined && request.processing?.destination === undefined),
  'literature_status_import_controls_processing_scope'),
  z.object({
    kind: z.literal('artifact_read'), artifactId: z.string().trim().min(1).max(2048),
    markdownOffset: z.number().int().nonnegative().optional(),
    markdownLimit: z.number().int().min(1).max(12_000).optional(),
    claimsOffset: z.number().int().nonnegative().optional(),
    claimsLimit: z.number().int().min(1).max(40).optional()
  }).strict(),
  z.object({
    kind: z.literal('scientific_context'), searchId: z.string().min(1).max(2048),
    candidateIds: z.array(z.string().min(1).max(2048)).max(100).optional(),
    budget: scientificContextBudgetSchema.optional()
  }).strict(),
  wikiSectionReadSchema.omit({projectId: true}).extend({kind: z.literal('wiki_read_section')}).strict()
]);
export type ResearchBatchReadOperation = z.infer<typeof researchBatchReadOperationSchema>;
type ReadKind = ResearchBatchReadOperation['kind'];
const readStatusSchema = z.enum(['completed', 'failed', 'denied', 'cancelled', 'timed_out', 'output_limit', 'skipped']);
const stopReasonSchema = z.enum(['cancelled', 'time_budget', 'output_budget']);
type ReadStatus = z.infer<typeof readStatusSchema>;
type StopReason = z.infer<typeof stopReasonSchema>;
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const researchBatchReadReceiptSchema = z.object({
  callId: z.string().min(1).max(64), toolName: z.enum(RESEARCH_BATCH_READ_TARGET_NAMES), inputHash: hashSchema,
  status: readStatusSchema, execution: z.enum(['not_started', 'settled', 'unknown']), cancellationRequested: z.boolean(),
  durationMs: z.number().int().nonnegative(), outputBytes: z.number().int().nonnegative().nullable(),
  outputHash: hashSchema.nullable(), errorCode: z.string().regex(/^[a-z][a-z0-9_:-]{1,100}$/i).nullable()
}).strict();
const operationResultSchema = z.object({
  index: z.number().int().min(0).max(15), kind: z.enum(['literature_status', 'artifact_read', 'scientific_context', 'wiki_read_section']),
  status: readStatusSchema, data: z.json().describe('The complete serialized child read result, or null when it is omitted or unavailable.'),
  receipt: researchBatchReadReceiptSchema
}).strict();
export type ResearchBatchReadReceipt = Readonly<z.infer<typeof researchBatchReadReceiptSchema>>;
export type ResearchBatchReadResult = z.infer<typeof operationResultSchema>;
export const researchBatchReadOutputSchema = z.object({
  batchId: z.string().uuid(), status: z.enum(['completed', 'partial', 'failed', 'cancelled', 'timed_out']),
  statusScope: z.literal('read_operations'), stopReason: stopReasonSchema.nullable(),
  results: z.array(operationResultSchema).min(1).max(16)
}).strict().superRefine((output, ctx) => {
  const completed = output.results.filter(result => result.status === 'completed').length;
  const expected = completed === output.results.length ? 'completed' : completed > 0 ? 'partial'
    : output.stopReason === 'cancelled' ? 'cancelled' : output.stopReason === 'time_budget' ? 'timed_out' : 'failed';
  if (output.status !== expected || (output.status === 'completed' && output.stopReason !== null)) {
    ctx.addIssue({code: 'custom', path: ['status'], message: 'research_batch_read_status_mismatch'});
  }
  output.results.forEach((result, index) => {
    const receipt = result.receipt;
    const completedOrLimited = result.status === 'completed' || result.status === 'output_limit';
    const interrupted = result.status === 'timed_out' || result.status === 'cancelled';
    if (result.index !== index || receipt.callId !== `${output.batchId}:${index}` || receipt.status !== result.status ||
      (receipt.toolName !== RESEARCH_BATCH_READ_TARGETS[result.kind] &&
        !(result.kind === 'wiki_read_section' && receipt.toolName === 'research_wiki_read_content')) ||
      (result.status !== 'completed' && result.data !== null) ||
      (completedOrLimited && (receipt.execution !== 'settled' || receipt.outputHash === null || receipt.outputBytes === null)) ||
      ((result.status === 'denied' || result.status === 'skipped') && receipt.execution !== 'not_started') ||
      (result.status === 'failed' && receipt.execution !== 'settled') ||
      (interrupted && receipt.execution === 'settled') ||
      (receipt.execution !== 'settled' && (receipt.outputBytes !== null || receipt.outputHash !== null)) ||
      (receipt.cancellationRequested !== (interrupted && receipt.execution === 'unknown')) ||
      ((result.status === 'completed') !== (receipt.errorCode === null))) {
      ctx.addIssue({code: 'custom', path: ['results', index], message: 'research_batch_read_receipt_mismatch'});
    }
  });
});
export type ResearchBatchReadOutput = z.infer<typeof researchBatchReadOutputSchema>;

function batchReadExemplars() {
  const batchId = '11111111-1111-4111-8111-111111111111';
  const input = {operations: [{kind: 'artifact_read' as const, artifactId: 'notes', markdownLimit: 200, claimsLimit: 1}]};
  const data = {artifact: {id: 'notes', stage: 'reading', kind: 'reading_notes', title: 'Notes', status: 'draft',
    path: 'notes.md', updatedAt: '2026-12-08T00:00:00.000Z'}, hasContent: true, markdown: 'Read evidence.',
    markdownOffset: 0, markdownChars: 14, nextMarkdownOffset: null, claimsOffset: 0,
    totalClaims: 0, nextClaimsOffset: null, claims: [], sections: []};
  const child: ResearchBatchReadResult = {index: 0, kind: 'artifact_read', status: 'completed', data,
    receipt: {callId: `${batchId}:0`, toolName: RESEARCH_BATCH_READ_TARGETS.artifact_read,
      inputHash: hashToolInput({name: RESEARCH_BATCH_READ_TARGETS.artifact_read,
        args: {artifactId: 'notes', markdownLimit: 200, claimsLimit: 1}}),
      status: 'completed', execution: 'settled', cancellationRequested: false, durationMs: 1,
      outputBytes: Buffer.byteLength(JSON.stringify(data), 'utf8'), outputHash: hashToolInput(data), errorCode: null}};
  const completed: ResearchBatchReadOutput = {batchId, status: 'completed', statusScope: 'read_operations', stopReason: null, results: [child]};
  const missing: ResearchBatchReadResult = {index: 1, kind: 'artifact_read', status: 'failed', data: null,
    receipt: {...child.receipt, callId: `${batchId}:1`,
      inputHash: hashToolInput({name: child.receipt.toolName, args: {artifactId: 'missing'}}),
      status: 'failed', outputBytes: null, outputHash: null, errorCode: 'research_artifact_not_found'}};
  const unknown: ResearchBatchReadOutput = {...completed, status: 'timed_out', stopReason: 'time_budget',
    results: [{...child, status: 'timed_out', data: null, receipt: {...child.receipt, status: 'timed_out',
      execution: 'unknown', cancellationRequested: true, outputBytes: null, outputHash: null,
      errorCode: 'research_batch_read_time_budget'}}]};
  const source = 'tests/unit/research-batch-tools.test.mjs: declared output metadata and examples';
  return [
    {source, input, output: completed},
    {source, input: {operations: [...input.operations, {kind: 'artifact_read', artifactId: 'missing'}]},
      output: {...completed, status: 'partial', results: [child, missing]}},
    {source, input, output: unknown}
  ];
}

const limitsSchema = z.object({
  maxOperations: z.number().int().min(1).max(16).default(8),
  timeoutMs: z.number().int().min(1).max(30_000).default(10_000),
  operationTimeoutMs: z.number().int().min(1).max(30_000).default(3000),
  maxOutputBytes: z.number().int().min(2048).max(262_144).default(65_536),
  maxOperationOutputBytes: z.number().int().min(1).max(65_536).default(16_384)
}).strict();
export type ResearchBatchReadLimits = z.infer<typeof limitsSchema>;
const contextSchema = z.object({
  projectId: z.string().trim().min(1).max(300), runId: z.string().trim().min(1).max(300),
  threadId: z.string().trim().min(1).max(300).optional()
}).strict();
export type ResearchBatchReadContext = Readonly<z.infer<typeof contextSchema>>;

export type ResearchBatchReadObservation = Readonly<{
  batchId: string; callId: string; parentToolCallId: string | null; operationIndex: number;
  kind: ReadKind; toolName: string; inputHash: string; startedAt: string;
  context: ResearchBatchReadContext; scope: RunCapabilityExecutionScopeV1;
  contract: Readonly<RunCapabilityManifestToolV1> | null;
}>;
export type ResearchBatchReadObserver = {
  /** Synchronous durable reservation. Throwing prevents dispatch. */
  start(observation: ResearchBatchReadObservation): void;
  /** Includes denials, skipped operations and unknown outcomes; failures are not swallowed. */
  finish(observation: ResearchBatchReadObservation, receipt: ResearchBatchReadReceipt): void;
};

/** An adapter to the run's existing ledger, never an independent batch ledger. */
export function createResearchBatchReadUsageObserver(input: {
  ledger: Pick<RunUsageLedger, 'reserve' | 'settle'>; runId: string; limits: RunModelConfig;
  usageObserver?: Pick<RunUsageObserver, 'emitStatus'>;
  /** Trusted host lookup, evaluated per child reservation; it never grants dispatch authority. */
  describeTool?: (name: string) => (ToolCatalogObservation & {roleReceipt?: ToolRoleReceipt}) | undefined;
}): ResearchBatchReadObserver {
  return {
    start(observation) {
      if (observation.context.runId !== input.runId) throw new Error('research_batch_read_run_mismatch');
      const {contract, ...envelope} = observation;
      const described = input.describeTool?.(observation.toolName);
      if (described && (!contract || described.canonicalToolId !== contract.canonicalIdentity)) {
        throw new Error('research_batch_read_catalog_identity_mismatch');
      }
      const roleReceipt = described?.roleReceipt;
      if (roleReceipt && (roleReceipt.runId !== observation.context.runId || roleReceipt.executionScope !== observation.scope)) {
        throw new Error('research_batch_read_role_context_mismatch');
      }
      input.ledger.reserve(input.runId, input.limits, {
        id: observation.callId, kind: 'tool', tokens: 0, inputHash: observation.inputHash,
        envelope: {...envelope, ...(described ? {
          catalogVersion: described.catalogVersion, schemaHash: described.schemaHash,
          outputSchemaHash: described.outputSchemaHash, catalogExposureReason: described.exposureReason,
          ...(described.retrievalScore === undefined ? {} : {retrievalScore: described.retrievalScore}),
          ...(roleReceipt ? {roleReceipt} : {})
        } : {}), name: observation.toolName, parentTool: RESEARCH_BATCH_READ_TOOL_NAME,
          canonicalToolId: contract?.canonicalIdentity ?? null, toolVersion: contract?.toolVersion ?? null,
          effectClass: contract?.effectClass ?? null, exposureReason: 'batch_read_child'}
      });
    },
    finish(observation, receipt) {
      if (observation.context.runId !== input.runId) throw new Error('research_batch_read_run_mismatch');
      input.ledger.settle(input.runId, observation.callId, 0,
        receipt.execution === 'unknown' ? 'unknown' : 'settled', receipt.outputHash ?? undefined,
        {outcomeStatus: receipt.status, batchReadReceipt: receipt});
      input.usageObserver?.emitStatus();
    }
  };
}

export type ResearchBatchReadDispatchRequest = {
  tool: StructuredToolInterface; args: Record<string, unknown>; config: ToolRunnableConfig;
  observation: ResearchBatchReadObservation;
};

export type ResearchBatchReadFactoryInput = {
  /** Exact instances already bound to context and allowed in this role; keeps scientific handle caches. */
  authorizedTools: readonly StructuredToolInterface[];
  contracts: readonly RunCapabilityManifestToolV1[];
  scope: RunCapabilityExecutionScopeV1;
  context: ResearchBatchReadContext;
  signal: AbortSignal;
  observer: ResearchBatchReadObserver;
  limits?: Partial<ResearchBatchReadLimits>;
  /** Host resource guards must follow the full child promise, including after the batch wait times out. */
  dispatchRead?: (request: ResearchBatchReadDispatchRequest) => Promise<unknown>;
  /** Required for network_read/tool_call contracts. The host must enter its existing Effect Store middleware. */
  dispatchWithEffects?: (request: ResearchBatchReadDispatchRequest) => Promise<unknown>;
};

/**
 * Reads execute sequentially and stop scheduling after cancellation or a timeout.
 * The child signal is passed through invoke(), but existing factories can capture
 * a different run signal. A stopped wait therefore records unknown execution,
 * not a claim that the underlying capability or provider has stopped.
 */
export function createResearchBatchReadTool(input: ResearchBatchReadFactoryInput): StructuredToolInterface {
  const limits = Object.freeze(limitsSchema.parse(input.limits ?? {}));
  const context = Object.freeze(contextSchema.parse(input.context));
  const scope = z.enum(['main', 'subagent']).parse(input.scope);
  if (typeof input.observer?.start !== 'function' || typeof input.observer.finish !== 'function') {
    throw new Error('research_batch_read_observer_required');
  }
  const targets = new Set<string>(RESEARCH_BATCH_READ_TARGET_NAMES);
  const tools = new Map<string, StructuredToolInterface>();
  for (const candidate of input.authorizedTools) {
    if (!targets.has(candidate.name)) continue;
    if (tools.has(candidate.name)) throw new Error('research_batch_read_duplicate_tool');
    tools.set(candidate.name, candidate);
  }
  const contracts = new Map<string, RunCapabilityManifestToolV1>();
  for (const value of input.contracts) {
    if (!targets.has(value.modelVisibleName)) continue;
    if (contracts.has(value.modelVisibleName)) throw new Error('research_batch_read_duplicate_contract');
    contracts.set(value.modelVisibleName, freezeCatalogValue(runCapabilityManifestToolSchema.parse(value)));
  }
  const budgetSchema = z.object({
    timeoutMs: z.number().int().min(1).max(limits.timeoutMs).optional(),
    operationTimeoutMs: z.number().int().min(1).max(limits.operationTimeoutMs).optional(),
    maxOutputBytes: z.number().int().min(2048).max(limits.maxOutputBytes).optional(),
    maxOperationOutputBytes: z.number().int().min(1).max(limits.maxOperationOutputBytes).optional()
  }).strict();
  const schema = z.object({
    operations: z.array(researchBatchReadOperationSchema).min(1).max(limits.maxOperations),
    budget: budgetSchema.optional()
  }).strict().refine(request => (request.budget?.maxOutputBytes ?? limits.maxOutputBytes) >= metadataBudget(request.operations.length),
    'research_batch_read_receipt_budget_insufficient');
  const exemplars = batchReadExemplars().filter(example => schema.safeParse(example.input).success);

  // Unlike tool(), this does not discard partial results when config.signal aborts.
  return new DynamicStructuredTool({
    name: RESEARCH_BATCH_READ_TOOL_NAME, schema,
    metadata: {modelMetadataSource: 'roc', outputSchema: {...z.toJSONSchema(researchBatchReadOutputSchema),
      examples: exemplars.map(example => example.output)}, toolCatalog: {
      domain: 'research', taskTags: ['batch', 'read', 'status'], aliases: ['批量读取'],
      exemplars
    }},
    description: '有界批量只读，operations 只接受 literature_status、artifact_read、scientific_context、wiki_read_section。使用已有准确 ID 与分页参数，不能传项目/运行身份或任意工具名。逐项检查授权并返回状态和回执；completed 仅指读取完成，不代表后台任务或科学结论完成。超量结果整体省略为 output_limit，请缩小分页/上下文预算重读。超时或取消后停止调度，execution=unknown 不证明底层已停止。',
    func: async (request, _manager, config): Promise<ResearchBatchReadOutput> => {
      const runtimeConfig: ToolRunnableConfig | undefined = config;
      const budget = {...limits, ...request.budget};
      const batchId = randomUUID(), deadline = performance.now() + budget.timeoutMs;
      const signals = [input.signal, config?.signal].filter((signal): signal is AbortSignal => signal !== undefined);
      const results: ResearchBatchReadResult[] = [];
      let stopReason: StopReason | null = null, usedDataBytes = 0;
      for (const [index, operation] of request.operations.entries()) {
        const {kind, ...selectors} = operation;
        // Preserve exact historical bindings. New manifests explicitly authorize
        // the consolidated reader, whose section view has the same selectors.
        const legacyName = RESEARCH_BATCH_READ_TARGETS[kind];
        const toolName = kind === 'wiki_read_section' && !contracts.has(legacyName) &&
          contracts.has('research_wiki_read_content') ? 'research_wiki_read_content' : legacyName;
        const args = toolName === 'research_wiki_read_content' ? {...selectors, view: 'section' as const} : selectors;
        const target = tools.get(toolName);
        const contract = contracts.get(toolName) ?? null;
        const started = performance.now();
        const observation: ResearchBatchReadObservation = Object.freeze({
          batchId, callId: `${batchId}:${index}`, parentToolCallId: runtimeConfig?.toolCall?.id ?? null,
          operationIndex: index, kind, toolName, inputHash: hashToolInput({name: toolName, args}),
          startedAt: new Date().toISOString(), context, scope, contract
        });
        input.observer.start(observation);
        let status: ReadStatus = 'skipped', execution: ResearchBatchReadReceipt['execution'] = 'not_started';
        let errorCode: string | null = null, data: ResearchBatchReadResult['data'] = null;
        let outputBytes: number | null = null, outputHash: string | null = null, cancellationRequested = false;
        if (signals.some(signal => signal.aborted)) stopReason = 'cancelled';
        if (stopReason === null && performance.now() >= deadline) stopReason = 'time_budget';
        const denied = authorityFailure(target, contract, toolName, scope, typeof input.dispatchWithEffects === 'function');
        if (stopReason !== null) {
          errorCode = `research_batch_read_${stopReason}`;
        } else if (denied !== null) {
          status = 'denied'; errorCode = denied;
        } else {
          const outcome = await waitForRead(signals, Math.min(budget.operationTimeoutMs, deadline - performance.now()), signal => {
            const childConfig: ToolRunnableConfig = {...config, runId: undefined, signal,
              toolCall: {type: 'tool_call', id: observation.callId, name: toolName, args}};
            const dispatchRequest = {tool: target!, args, config: childConfig, observation};
            return contract!.idempotencyStrategy === 'tool_call'
              ? input.dispatchWithEffects!(dispatchRequest)
              : input.dispatchRead ? input.dispatchRead(dispatchRequest) : target!.invoke(args, childConfig);
          });
          execution = outcome.execution;
          if (outcome.kind === 'cancelled' || outcome.kind === 'timed_out') {
            status = outcome.kind; cancellationRequested = execution !== 'not_started';
            stopReason = outcome.kind === 'cancelled' ? 'cancelled' : 'time_budget';
            errorCode = `research_batch_read_${stopReason}`;
          } else if (outcome.kind === 'failed') {
            status = 'failed'; errorCode = safeFailureCode(outcome.error);
          } else if (outcome.kind === 'completed') {
            try {
              const value = readToolResult(outcome.value);
              const serialized = JSON.stringify(value);
              if (serialized === undefined) throw new Error('research_batch_read_result_not_serializable');
              const snapshot = JSON.parse(serialized);
              outputBytes = Buffer.byteLength(serialized, 'utf8');
              outputHash = hashToolInput(snapshot);
              const available = budget.maxOutputBytes - metadataBudget(request.operations.length) - usedDataBytes;
              if (outputBytes > budget.maxOperationOutputBytes || outputBytes > available) {
                status = 'output_limit'; errorCode = 'research_batch_read_output_limit';
                if (outputBytes > available) stopReason = 'output_budget';
              } else {
                status = 'completed'; data = snapshot; usedDataBytes += outputBytes;
              }
            } catch (error) {
              status = 'failed'; errorCode = safeFailureCode(error);
            }
          }
        }
        const receipt: ResearchBatchReadReceipt = Object.freeze({
          callId: observation.callId, toolName, inputHash: observation.inputHash, status, execution,
          cancellationRequested, durationMs: Math.max(0, Math.round(performance.now() - started)),
          outputBytes, outputHash, errorCode
        });
        input.observer.finish(observation, receipt);
        results.push({index, kind, status, data, receipt});
      }
      const completed = results.filter(result => result.status === 'completed').length;
      const status = completed === results.length ? 'completed' : completed > 0 ? 'partial'
        : stopReason === 'cancelled' ? 'cancelled' : stopReason === 'time_budget' ? 'timed_out' : 'failed';
      return researchBatchReadOutputSchema.parse({batchId, status, statusScope: 'read_operations', stopReason, results});
    }
  });
}

// Receipts contain fixed fields, UUIDs/hashes, bounded codes and finite numbers.
// Reserve their envelope separately so output limits never discard a child receipt.
function metadataBudget(operations: number): number { return 1024 + operations * 1024; }

function authorityFailure(tool: StructuredToolInterface | undefined, contract: RunCapabilityManifestToolV1 | null,
  name: string, scope: RunCapabilityExecutionScopeV1, effectDispatcher: boolean): string | null {
  if (tool === undefined || contract === null) return 'research_batch_read_not_authorized';
  if (tool.name !== name || contract.canonicalIdentity !== `research:${name}` ||
    contract.provenance.kind !== 'builtin' || contract.provenance.source !== 'roc' || contract.mcpContract !== undefined) {
    return 'research_batch_read_identity_mismatch';
  }
  if (!contract.executionScopes.includes(scope)) return 'research_batch_read_scope_denied';
  if (contract.effectClass !== 'none' && contract.effectClass !== 'network_read') return 'research_batch_read_effect_denied';
  if (contract.approvalPolicy.kind !== 'none') return 'research_batch_read_approval_required';
  if (contract.effectClass === 'none' && contract.idempotencyStrategy !== 'none') return 'research_batch_read_contract_invalid';
  if (contract.effectClass === 'network_read' && (contract.idempotencyStrategy !== 'tool_call' ||
    contract.reconcileStrategy === undefined || contract.reconcileStrategy === 'none')) return 'research_batch_read_contract_invalid';
  if (contract.idempotencyStrategy === 'tool_call' && !effectDispatcher) return 'research_batch_read_effect_dispatcher_required';
  return null;
}

type ReadOutcome =
  | {kind: 'completed'; execution: 'settled'; value: unknown}
  | {kind: 'failed'; execution: 'settled'; error: unknown}
  | {kind: 'cancelled' | 'timed_out'; execution: 'unknown' | 'not_started'};

async function waitForRead(signals: readonly AbortSignal[], timeoutMs: number,
  invoke: (signal: AbortSignal) => Promise<unknown>): Promise<ReadOutcome> {
  if (signals.some(signal => signal.aborted)) return {kind: 'cancelled', execution: 'not_started'};
  if (timeoutMs <= 0) return {kind: 'timed_out', execution: 'not_started'};
  const controller = new AbortController();
  let stop!: (value: ReadOutcome) => void;
  const stopped = new Promise<ReadOutcome>(resolve => {stop = resolve;});
  const interrupt = (kind: 'cancelled' | 'timed_out') => {
    stop({kind, execution: 'unknown'});
    controller.abort(new Error(`research_batch_read_${kind}`));
  };
  const cancel = () => interrupt('cancelled');
  for (const signal of signals) signal.addEventListener('abort', cancel, {once: true});
  const timer = setTimeout(() => interrupt('timed_out'), timeoutMs);
  try {
    // Both continuations consume late settlements; timed-out reads cannot rewrite receipts.
    const running = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return invoke(controller.signal);
    }).then<ReadOutcome, ReadOutcome>(
      value => ({kind: 'completed', execution: 'settled', value}),
      error => ({kind: 'failed', execution: 'settled', error}));
    return await Promise.race([stopped, running]);
  } finally {
    clearTimeout(timer);
    for (const signal of signals) signal.removeEventListener('abort', cancel);
  }
}

function readToolResult(value: unknown): unknown {
  if (!ToolMessage.isInstance(value)) return value;
  if (value.status === 'error') throw new Error('research_batch_read_child_tool_error');
  let content: unknown = value.content;
  if (typeof content === 'string') {
    try {content = JSON.parse(content);} catch { /* Text results remain text. */ }
  }
  return value.artifact === undefined ? content : {content, artifact: value.artifact};
}

function safeFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9_:-]{1,100}$/i.test(message) ? message : 'research_batch_read_child_failed';
}
