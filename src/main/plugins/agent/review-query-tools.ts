import type {z} from 'zod';
import type {RocCapabilityRegistry} from '../../kernel/types';
import type {ExecutionGrantBroker} from '../../services/deep-agent/execution-grant-broker';
import {withReviewSearchDispatch} from '../../services/research-review-dispatch-context';
import {withReviewSearchOwner} from '../../services/research-review-owner-context';
import type {RunCapabilityManifestV1} from '../../../shared/types';
import type {researchReviewSearchGetSchema,ResearchReviewSearchStart,ResearchReviewSearchCancel,ResearchReviewOwnedSearchInspection} from '../../../shared/schemas/research-review-search';

export type ReviewQueryDispatch =
  | {action: 'start'; request: ResearchReviewSearchStart}
  | {action: 'get'; request: z.infer<typeof researchReviewSearchGetSchema>}
  | {action: 'cancel'; request: ResearchReviewSearchCancel};
export type DispatchReviewQuery = (query: ReviewQueryDispatch) => Promise<ResearchReviewOwnedSearchInspection>;

/** Only the main harness supplies this execution context. Tool arguments carry no authority. */
export async function dispatchReviewQuery(input: {
  query: ReviewQueryDispatch;
  projectId: string;
  runId: string;
  threadId: string;
  manifest: RunCapabilityManifestV1;
  broker: ExecutionGrantBroker;
  capabilities: RocCapabilityRegistry;
  signal: AbortSignal;
}): Promise<ResearchReviewOwnedSearchInspection> {
  input.signal.throwIfAborted();
  const {query} = input;
  if (query.request.projectId !== input.projectId) throw new Error('research_review_project_mismatch');
  const binding = {runId: input.runId, threadId: input.threadId, projectId: input.projectId, manifest: input.manifest};
  switch (query.action) {
    case 'start': {
      const reference = input.broker.issueReviewSearchDispatch({...binding, request: query.request});
      return await withReviewSearchDispatch({reference, signal: input.signal}, () =>
        input.capabilities.invoke('research.reviewSearch.startOwned', query.request));
    }
    case 'get': {
      const owner = input.broker.authorizeReviewSearchOwner({...binding, operation: 'review.search.get'});
      return await withReviewSearchOwner(owner, () =>
        input.capabilities.invoke('research.reviewSearch.getOwned', query.request));
    }
    case 'cancel': {
      const owner = input.broker.authorizeReviewSearchOwner({...binding, operation: 'review.search.cancel'});
      return await withReviewSearchOwner(owner, () =>
        input.capabilities.invoke('research.reviewSearch.cancelOwned', query.request));
    }
  }
}
