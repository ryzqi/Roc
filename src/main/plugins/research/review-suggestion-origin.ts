import type {ResearchReviewScreeningSuggestionOrigin} from '../../../shared/schemas/research-review-screening';
import type {ResearchReviewFullTextSuggestionOrigin} from '../../../shared/schemas/research-review-fulltext-screening';

type Origin = ResearchReviewScreeningSuggestionOrigin | ResearchReviewFullTextSuggestionOrigin;

/** Replay retains the original authority, without manufacturing tool provenance for host drafts. */
export function sameReviewSuggestionOrigin(existing: Origin, current: Origin): boolean {
  if (existing.operationId !== current.operationId || existing.idempotencyKey !== current.idempotencyKey ||
      existing.capabilityVersion !== current.capabilityVersion || existing.capabilityName !== current.capabilityName) return false;
  if (existing.kind === 'host_draft' && current.kind === 'host_draft') return existing.actor.id === current.actor.id;
  if (existing.kind === 'agent_tool' && current.kind === 'agent_tool') {
    return existing.toolCallId === current.toolCallId && existing.canonicalToolIdentity === current.canonicalToolIdentity &&
      existing.toolVersion === current.toolVersion;
  }
  return false;
}
