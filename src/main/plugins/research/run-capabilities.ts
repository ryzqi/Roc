import {
  researchArtifactContentRequestSchema, researchArtifactContentSchema, researchStagePoliciesRequestSchema,
  researchStagePolicySchema, researchStageRunIdRequestSchema, researchStageRunRetryRequestSchema,
  researchStageRunSchema, researchStageRunStartRequestSchema, researchStageRunsRequestSchema, researchReviewCycleSchema
} from '../../../shared/schemas/research-runs';
import type { CapabilityDescriptor, RocPluginContext } from '../../kernel/types';
import { createCapabilityDescriptor as descriptor } from '../../kernel/capability-descriptor';
import type { ResearchRunRepository } from './run-repository';
import type { ResearchStageRuntime } from './stage-runtime';
import type { ResearchReviewRepository } from './review-repository';
import type { ExecutionGrantBroker } from '../../services/deep-agent/execution-grant-broker';
import { researchDispatchReference } from '../../services/research-dispatch-context';
import {hasResearchHumanContext} from '../../services/research-human-context';

const capabilities = {
  cycle: descriptor('research.workflow.reviewCycle', researchStagePoliciesRequestSchema, researchReviewCycleSchema.nullable()),
  policies: descriptor('research.workflow.policies', researchStagePoliciesRequestSchema, researchStagePolicySchema.array()),
  savePolicy: descriptor('research.workflow.savePolicy', researchStagePolicySchema, researchStagePolicySchema),
  start: descriptor('research.workflow.startRun', researchStageRunStartRequestSchema, researchStageRunSchema),
  get: descriptor('research.workflow.getRun', researchStageRunIdRequestSchema, researchStageRunSchema),
  list: descriptor('research.workflow.listRuns', researchStageRunsRequestSchema, researchStageRunSchema.array()),
  cancel: descriptor('research.workflow.cancelRun', researchStageRunIdRequestSchema, researchStageRunSchema),
  retry: descriptor('research.workflow.retryRun', researchStageRunRetryRequestSchema, researchStageRunSchema),
  content: descriptor('research.artifacts.content', researchArtifactContentRequestSchema, researchArtifactContentSchema.nullable())
};

export const researchRunCapabilities = Object.values(capabilities);

export function registerResearchRunCapabilities(context: RocPluginContext, repository: ResearchRunRepository, runtime: ResearchStageRuntime, reviews: ResearchReviewRepository, grants: ExecutionGrantBroker): void {
  function register<TInput, TOutput>(capability: CapabilityDescriptor<TInput, TOutput>, run: (request: TInput) => TOutput | Promise<TOutput>): void {
    context.capabilities.register(context.pluginId, capability, async (input) => run(input));
  }
  register(capabilities.cycle, (request) => reviews.get(request.projectId));
  register(capabilities.policies, (request) => repository.listPolicies(request.projectId));
  register(capabilities.savePolicy, (request) => repository.savePolicy(request));
  register(capabilities.start, (request) => {
    if (hasResearchHumanContext('research.workflow.startRun', request.projectId)) return runtime.startHuman(request);
    const reference = researchDispatchReference();
    if (reference === undefined) throw new Error('research_dispatch_grant_required');
    return runtime.start(request, grants.consumeResearchDispatch(reference, request));
  });
  register(capabilities.get, (request) => repository.get(request.runId, request.projectId));
  register(capabilities.list, (request) => repository.list(request));
  register(capabilities.cancel, (request) => runtime.cancel(request));
  register(capabilities.retry, (request) => runtime.retry(request));
  register(capabilities.content, (request) => repository.getArtifactContent(request.projectId, request.artifactId));
}
