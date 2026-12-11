import type { ToolDiscoveryConstraints, ToolDiscoveryRequest, ToolDiscoveryResult, ToolConfidence, ToolRetrievalScores } from '../discovery/types';
import type { TrustedRuntimeFacts } from './facts';

export type ToolPlanningContext = ToolDiscoveryConstraints & {
  readonly facts?: TrustedRuntimeFacts;
  /** Actual required handles for this path. Catalog consumes hints can contain alternatives. */
  readonly requiredHandles?: Readonly<Record<string, readonly string[]>>;
};
export type ToolDependencyRequest = ToolPlanningContext & { readonly selectedIds: readonly string[] };
export type UnavailableToolDependency = {
  readonly toolId: string;
  readonly dependencyId?: string;
  readonly handle?: string;
  readonly reason: 'unknown_tool' | 'not_allowed' | 'filtered' | 'missing_handle' | 'ambiguous_handle_provider' | 'cycle';
  readonly path?: readonly string[];
};
export type PlannedToolExposure = {
  readonly id: string;
  readonly exposureReason: string;
  readonly scores: ToolRetrievalScores | null;
  readonly confidence: ToolConfidence;
};
export type ToolDependencyPlan = {
  readonly catalogVersion: string;
  /** Prerequisites precede consumers. Failed root closures are omitted, never silently truncated. */
  readonly selectedIds: readonly string[];
  readonly exposures: readonly PlannedToolExposure[];
  readonly satisfiedDependencies: readonly { readonly toolId: string; readonly dependencyId: string }[];
  readonly unavailableDependencies: readonly UnavailableToolDependency[];
};
export type RelatedToolRequest = ToolPlanningContext & {
  /** Host-confirmed task intent; only these IDs may introduce writing/effectful forward neighbors. */
  readonly explicitTaskToolIds?: readonly string[];
};
export type DynamicToolRequest = ToolDiscoveryRequest & RelatedToolRequest & {
  /** These tools can be explicitly selected or required, but never ranked into the ambient menu. */
  readonly deferredToolIds?: readonly string[];
};
export type DynamicToolPlan = ToolDependencyPlan & {
  readonly retrieval: ToolDiscoveryResult;
  readonly confidence: ToolConfidence;
  readonly needsToolSearch: boolean;
};
