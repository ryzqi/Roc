import type {ResearchStageRun} from '../../shared/types';

type StartScope = Pick<ResearchStageRun, 'projectId' | 'stage' | 'instruction'>;
type StartReceipt = Pick<ResearchStageRun, 'projectId' | 'stage' | 'instruction' | 'requestId' | 'parentRunId'>;

const startKey = ({projectId, stage, instruction}: StartScope): string => JSON.stringify([projectId, stage, instruction]);

/** Keep the same key while the outcome of a submission is unknown. */
export function pendingStageStartId(pending: Map<string, string>, scope: StartScope, create: () => string): string {
  const key = startKey(scope);
  const existing = pending.get(key);
  if (existing !== undefined) return existing;
  const requestId = create();
  pending.set(key, requestId);
  return requestId;
}

/** A returned or recovered durable run retires exactly its own request ID. */
export function acknowledgeStageStart(pending: Map<string, string>, run: StartReceipt): boolean {
  if (run.parentRunId !== null) return false;
  const key = startKey(run);
  if (pending.get(key) !== run.requestId) return false;
  return pending.delete(key);
}

export function stageHandoffFacts(run: Pick<ResearchStageRun, 'executionSnapshot' | 'handoff' | 'outputArtifactIds'>) {
  const versions = run.executionSnapshot?.frozenInputs.versions;
  const reads = run.handoff?.reads;
  const production = run.handoff?.productionMaterials;
  return {
    frozenArtifacts: versions === undefined ? null : new Set(versions.filter(item => item.kind === 'artifact').map(item => item.id)).size,
    returnedMaterials: reads === undefined ? null : new Set(reads.filter(item => item.section !== 'summary').map(item => item.artifactId)).size,
    returnedSummaries: reads === undefined ? null : new Set(reads.filter(item => item.section === 'summary').map(item => item.artifactId)).size,
    productionText: production === undefined ? null : {
      observed: new Set(production.filter(item => item.status === 'result_text_observed').map(item => item.artifactId)).size,
      unavailable: new Set(production.filter(item => item.status === 'result_text_unavailable').map(item => item.artifactId)).size
    },
    outputs: new Set(run.outputArtifactIds).size
  };
}
