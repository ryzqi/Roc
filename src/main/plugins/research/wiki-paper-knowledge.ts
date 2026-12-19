import type {PaperCardKnowledge} from '../../../shared/schemas/research-paper-card-knowledge';
import type {ScientificExtractionJob} from '../../../shared/schemas/research-scientific-extraction';
import type {WikiPaperKnowledgeSource} from '../../../shared/schemas/research-wiki-pages';
import {researchContentHash} from './research-files';

export type WikiPaperKnowledgeState = {
  state: 'current' | 'stale' | 'missing' | 'unavailable';
  generationId: string | null;
  digest: string | null;
};
export type WikiPaperKnowledgeProvider = {
  /** Synchronous owner/configuration fence. This does not stand in for original PDF byte verification. */
  state(projectId: string, documentId: string): WikiPaperKnowledgeState;
  /** Every consumer request verifies original bytes through the extraction owner. */
  read(projectId: string, source: WikiPaperKnowledgeSource, signal: AbortSignal): Promise<PaperCardKnowledge>;
};

/** Facts, entities and relations share one immutable, source-bound extraction publication. */
export function wikiPaperKnowledgeDigest(job: ScientificExtractionJob): string {
  if (job.status !== 'published' || job.resultHash === null) throw new Error('wiki_current_sources_required');
  return researchContentHash(JSON.stringify({
    version: 1, projectId: job.snapshot.projectId, paperIR: job.snapshot.source.paperIR,
    factGeneration: job.id, generation: job.generation,
    entityResolutionGeneration: job.snapshot.aliasesHash,
    relationGeneration: job.id, inputHash: job.inputHash, resultHash: job.resultHash
  }));
}

type WikiReadDocumentProof = {
  // Null records an attempted generation without an active-publication proof.
  generations: Map<string, string | null>;
  hasReadablePublication: boolean;
};
export type WikiPaperKnowledgeReadProofs = ReadonlyMap<string, WikiReadDocumentProof>;

export async function readWikiPaperKnowledgeProofs(provider: WikiPaperKnowledgeProvider | null, projectId: string,
  sources: WikiPaperKnowledgeSource[], signal: AbortSignal): Promise<WikiPaperKnowledgeReadProofs> {
  const documents = new Map<string, WikiReadDocumentProof>();
  if (!provider) return documents;
  for (const source of sources) {
    signal.throwIfAborted();
    let document = documents.get(source.documentId);
    if (!document) {
      document = {generations: new Map(), hasReadablePublication: false};
      documents.set(source.documentId, document);
    }
    document.generations.set(source.generationId, null);
    try {
      const read = await provider.read(projectId, source, signal), job = read.publishedJob;
      if (read.documentId !== source.documentId || job?.id !== source.generationId || job.snapshot.projectId !== projectId ||
          job.snapshot.source.paperIR.identity.documentId !== source.documentId || job.status !== 'published') continue;
      document.hasReadablePublication = true;
      if (read.state === 'current' && job.publication === 'active') {
        document.generations.set(source.generationId, wikiPaperKnowledgeDigest(job));
      }
    } catch {
      signal.throwIfAborted();
      // An unreadable historical generation must not invalidate a verified active one.
    }
  }
  return documents;
}

export function wikiVerifiedPaperKnowledgeState(provider: WikiPaperKnowledgeProvider | null, projectId: string,
  documentId: string, proofs: WikiPaperKnowledgeReadProofs): {digest: string | null; verifiedGenerationId: string | null} {
  const proof = proofs.get(documentId);
  // Recheck the owner synchronously at projection time, after all PDF/IR reads have yielded.
  const owner = proof?.hasReadablePublication ? provider?.state(projectId, documentId) : undefined;
  if (owner?.state !== 'current' || !owner.generationId || !owner.digest || !proof) {
    return {digest: null, verifiedGenerationId: null};
  }
  if (proof.generations.get(owner.generationId) === owner.digest) {
    return {digest: owner.digest, verifiedGenerationId: owner.generationId};
  }
  // Preserve the CAS basis when the page contains only readable older publications.
  // This is the owner's stamp, not proof that any selected historical publication is current.
  return {digest: proof.generations.has(owner.generationId) ? null : owner.digest, verifiedGenerationId: null};
}
