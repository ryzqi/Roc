import type { BaseMessage } from '@langchain/core/messages';
import type { ContextCompactionRecord } from '../../../../shared/schemas/run-diagnostics';
import {
  formatContextArtifactLocator, isValidContextArtifactLocator, type ContextArtifactStore
} from './context-artifact-store';
import { contextEvidenceLocators } from './context-contract';

type EvidenceScope = {
  artifactStore: ContextArtifactStore;
  artifactRecoveryEnabled?: boolean;
  runId: string;
  threadId: string;
  workspaceHash: string | null;
};

// Keep full locators inside the index so the existing paged reader can follow
// them, including earlier indexes, without a new tool or a broader read scope.
export function archiveEvidence(scope: EvidenceScope, locators: readonly string[]): string {
  if (scope.artifactRecoveryEnabled === false) throw new Error('context_summary_recovery_unavailable');
  const content = JSON.stringify(locators);
  const index = scope.artifactStore.persistArtifact({
    kind: 'summary_index', content, runId: scope.runId, threadId: scope.threadId, workspaceHash: scope.workspaceHash
  });
  if (index.kind !== 'summary_index' || index.content !== content) throw new Error('context_evidence_unverifiable');
  return formatContextArtifactLocator(index);
}

function indexEntries(content: string): string[] {
  let entries: unknown;
  try {
    entries = JSON.parse(content);
  } catch {
    throw new Error('context_evidence_unverifiable');
  }
  if (!Array.isArray(entries) || entries.length === 0 ||
    !entries.every((entry): entry is string => typeof entry === 'string' && isValidContextArtifactLocator(entry))) {
    throw new Error('context_evidence_unverifiable');
  }
  return entries;
}

export function verifyOriginalEvidence(
  scope: EvidenceScope, messages: readonly BaseMessage[]
): ContextCompactionRecord['artifactRefs'] {
  const roots = contextEvidenceLocators(messages);
  const queue = [...roots];
  const refs: ContextCompactionRecord['artifactRefs'] = [];
  // Check all descendants on resume too. Only the bounded root set belongs in
  // the event. Each artifact has a single path in a generated index tree.
  const seen = new Set<string>();
  for (const [position, locator] of queue.entries()) {
    const lines = locator.split('\n');
    const artifactId = lines[1]!.slice('artifactId: '.length), sha256 = lines[2]!.slice('sha256: '.length);
    if (seen.has(artifactId)) throw new Error('context_evidence_unverifiable');
    seen.add(artifactId);
    const artifact = scope.artifactStore.readArtifact({artifactId, expectedSha256: sha256,
      threadId: scope.threadId, workspaceHash: scope.workspaceHash});
    if (artifact === null || formatContextArtifactLocator(artifact) !== locator) throw new Error('context_evidence_unverifiable');
    if (position < roots.length) refs.push({artifactId, sha256});
    if (artifact.kind === 'summary_index') {
      for (const entry of indexEntries(artifact.content)) queue.push(entry);
    }
  }
  return refs;
}
