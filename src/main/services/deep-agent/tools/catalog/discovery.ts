import type { RunCapabilityManifestToolV1 } from '../../../../../shared/types';
import { compareCatalogStrings, copyCatalogJson, freezeCatalogValue } from './schema';
import type { ToolDiscoveryMetadata, ToolExemplar } from './types';

type DiscoveryEntry = Partial<Omit<ToolDiscoveryMetadata, 'discoverySource'>> & { discoverySource: string };

const agentSource = 'src/main/plugins/agent/';
function entry(file: string, domain: string, taskTags: string[], details: Omit<DiscoveryEntry, 'discoverySource'> = {}): DiscoveryEntry {
  return { discoverySource: `${agentSource}${file}.ts`, domain, taskTags, ...details };
}
const researchIds = (...names: string[]): string[] => names.map(name => `research:research_${name}`);

/**
 * Evidence-backed discovery hints, keyed by exact existing canonical identities.
 * No permissions, approval defaults, output schema promises, or invented call examples belong here.
 * Edges name possible prerequisite providers. Existing handles can satisfy them without new calls;
 * consumes/produces describe handles that may occur, not guaranteed outputs on every branch.
 */
const researchDiscovery: Readonly<Record<string, DiscoveryEntry>> = freezeCatalogValue({
  research_project_status: entry('research-tools', 'stage', ['overview', 'inspection', 'status'], {
    aliases: ['项目状态', '阶段状态', '工作流', 'research_overview', 'research_stage_runs', 'research_inspect_workflow'],
    produces: ['stage.runId']
  }),
  research_literature_status: entry('literature-tools', 'literature', ['import', 'processing', 'status'], {
    aliases: ['文献处理状态', '导入进度', 'research_get_literature_import', 'research_get_literature_processing'],
    consumes: ['literature.operationId', 'literature.requestId', 'literature.acquisitionBatchId', 'literature.libraryItemId'],
    produces: ['literature.jobId', 'literature.generation', 'literature.libraryItemId']
  }),
  research_wiki_search_science: entry('wiki-tools', 'wiki', ['evidence', 'entities', 'facts', 'relations'], {
    aliases: ['科研实体', '科研事实', '科研关系', 'research_wiki_search_entities', 'research_wiki_search_facts', 'research_wiki_search_relations']
  }),
  research_search_literature_plan: entry('literature-tools', 'literature', ['discovery', 'planning']),
  research_search_literature: entry('literature-tools', 'literature', ['discovery'], {
    aliases: ['文献检索', 'literature search'], produces: ['literature.searchId', 'literature.candidateId']
  }),
  research_read_literature_search: entry('literature-tools', 'literature', ['discovery', 'pagination'], {
    prerequisites: researchIds('search_literature'), consumes: ['literature.searchId'], produces: ['literature.candidateId']
  }),
  // DOI import is valid without a prior search, so there is deliberately no search prerequisite.
  research_add_literature: entry('literature-tools', 'literature', ['import'], {
    aliases: ['文献导入'], consumes: ['literature.candidateId', 'doi'],
    produces: ['literature.operationId', 'literature.libraryItemId', 'literature.acquisitionBatchId']
  }),
  research_get_literature_import: entry('literature-tools', 'literature', ['import', 'status'], {
    consumes: ['literature.operationId', 'literature.requestId'], produces: ['literature.libraryItemId']
  }),
  research_cancel_literature_import: entry('literature-tools', 'literature', ['import', 'cancel'], {
    prerequisites: researchIds('get_literature_import'), consumes: ['literature.operationId']
  }),
  research_get_literature_processing: entry('literature-tools', 'literature', ['processing', 'status'], {
    consumes: ['literature.acquisitionBatchId', 'literature.libraryItemId'], produces: ['literature.jobId', 'literature.generation']
  }),
  research_retry_literature_processing: entry('literature-tools', 'literature', ['processing', 'retry'], {
    prerequisites: researchIds('get_literature_processing'), consumes: ['literature.jobId', 'literature.generation']
  }),
  research_cancel_literature_processing: entry('literature-tools', 'literature', ['processing', 'cancel'], {
    prerequisites: researchIds('get_literature_processing'), consumes: ['literature.jobId', 'literature.generation']
  }),
  research_wiki_search: entry('wiki-tools', 'wiki', ['navigation', 'evidence'], {
    aliases: ['Wiki 搜索'], produces: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']
  }),
  research_wiki_read: entry('wiki-tools', 'wiki', ['navigation', 'evidence'], {
    prerequisites: researchIds('wiki_search'), consumes: ['wiki.pageId'],
    produces: ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', 'evidence.evidenceId']
  }),
  research_wiki_read_section: entry('wiki-tools', 'wiki', ['navigation', 'evidence'], {
    prerequisites: researchIds('wiki_read'), consumes: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']
  }),
  research_wiki_follow: entry('wiki-tools', 'wiki', ['navigation'], {
    prerequisites: researchIds('wiki_read'), consumes: ['wiki.pageId', 'wiki.revision', 'wiki.targetPageId']
  }),
  research_wiki_draft: entry('wiki-tools', 'wiki', ['writing'], {
    prerequisites: researchIds('wiki_read'), consumes: ['wiki.pageId', 'wiki.revision', 'wiki.basisDigest', 'evidence.evidenceId']
  }),
  research_wiki_search_entities: entry('wiki-tools', 'wiki', ['evidence', 'entities']),
  research_wiki_search_facts: entry('wiki-tools', 'wiki', ['evidence', 'facts']),
  research_wiki_search_relations: entry('wiki-tools', 'wiki', ['evidence', 'relations']),
  research_wiki_read_relations: entry('wiki-tools', 'wiki', ['evidence', 'relations'], {
    prerequisites: researchIds('wiki_read'), consumes: ['wiki.pageId']
  }),
  research_search_knowledge: entry('research-tools', 'evidence', ['retrieval'], {
    produces: ['knowledge.chunkId', 'knowledge.indexedVersion', 'knowledge.documentId']
  }),
  research_read_knowledge_context: entry('research-tools', 'evidence', ['context'], {
    prerequisites: researchIds('search_knowledge'), consumes: ['knowledge.chunkId', 'knowledge.indexedVersion']
  }),
  research_search_scientific_knowledge: entry('scientific-tools', 'evidence', ['retrieval', 'scientific'], {
    produces: ['scientific.searchId', 'scientific.candidateId']
  }),
  research_read_scientific_context: entry('scientific-tools', 'evidence', ['context', 'scientific'], {
    prerequisites: researchIds('search_scientific_knowledge'), consumes: ['scientific.searchId', 'scientific.candidateId'],
    produces: ['scientific.contextId', 'scientific.sourceId']
  }),
  research_validate_scientific_evidence: entry('scientific-tools', 'evidence', ['validation', 'scientific'], {
    prerequisites: researchIds('read_scientific_context'),
    consumes: ['scientific.searchId', 'scientific.contextId', 'scientific.sourceId']
  }),
  research_capture_evidence: entry('research-tools', 'evidence', ['capture'], {
    prerequisites: researchIds('search_knowledge'), consumes: ['knowledge.chunkId'], produces: ['evidence.evidenceId']
  }),
  research_list_evidence: entry('research-tools', 'evidence', ['read', 'pagination'], { produces: ['evidence.evidenceId'] }),
  research_list_artifacts: entry('research-tools', 'stage', ['artifacts'], { produces: ['artifact.artifactId'] }),
  research_read_artifact: entry('research-tools', 'stage', ['artifacts'], {
    prerequisites: researchIds('list_artifacts'), consumes: ['artifact.artifactId'], produces: ['artifact.version']
  }),
  research_prepare_writing_context: entry('writing-tools', 'writing', ['context'], {
    aliases: ['写作依据'], prerequisites: researchIds('list_artifacts'), consumes: ['artifact.artifactId'], produces: ['writing.contextId']
  }),
  research_check_draft_grounding: entry('writing-tools', 'writing', ['grounding'], {
    prerequisites: researchIds('prepare_writing_context'), consumes: ['artifact.artifactId', 'writing.contextId']
  }),
  research_review_writing_impact: entry('writing-tools', 'writing', ['impact'], {
    prerequisites: researchIds('prepare_writing_context'), consumes: ['artifact.artifactId', 'writing.contextId']
  }),
  research_lint_manuscript: entry('research-tools', 'writing', ['lint'], {
    prerequisites: researchIds('list_artifacts'), consumes: ['artifact.artifactId']
  }),
  research_lint_tex: entry('research-tools', 'writing', ['lint']),
  research_check_references: entry('research-tools', 'writing', ['references']),
  research_overview: entry('research-tools', 'stage', ['overview']),
  research_inspect_workflow: entry('research-workflow-tools', 'stage', ['inspection']),
  research_run_stage: entry('research-tools', 'stage', ['execution'], {
    prerequisites: researchIds('overview'), produces: ['stage.runId']
  }),
  research_stage_runs: entry('research-tools', 'stage', ['status'], { produces: ['stage.runId'] }),
  research_cancel_stage_run: entry('research-tools', 'stage', ['cancel'], {
    prerequisites: researchIds('stage_runs'), consumes: ['stage.runId']
  }),
  research_approve_gate: entry('research-tools', 'stage', ['gate'], { prerequisites: researchIds('overview') }),
  research_review_read: entry('review-tools', 'review', ['read', 'protocol']),
  research_review_execute_query: entry('review-query-tools', 'review', ['query'], {
    prerequisites: researchIds('review_read'), consumes: ['review.versionId', 'review.expectedFreezeHash'],
    produces: ['review.reviewSearchId']
  }),
  research_review_get_query: entry('review-query-tools', 'review', ['status'], {
    prerequisites: researchIds('review_execute_query'), consumes: ['review.reviewSearchId'], produces: ['review.revision']
  }),
  research_review_cancel_query: entry('review-query-tools', 'review', ['cancel'], {
    prerequisites: researchIds('review_get_query'), consumes: ['review.reviewSearchId', 'review.revision']
  }),
  research_review_suggest_title: entry('review-tools', 'review', ['screening'], { prerequisites: researchIds('review_read') }),
  research_review_suggest_fulltext: entry('review-tools', 'review', ['screening'], { prerequisites: researchIds('review_read') })
});

/** Optional metadata.toolCatalog must be supplied by the local runtime factory, never remote tool prose. */
export function readToolDiscovery(tool: RunCapabilityManifestToolV1, metadata: unknown): ToolDiscoveryMetadata {
  const builtin = tool.provenance.kind === 'builtin' && tool.canonicalIdentity === `research:${tool.modelVisibleName}`
    ? researchDiscovery[tool.modelVisibleName] : undefined;
  const base: ToolDiscoveryMetadata = {
    domain: builtin?.domain ?? (tool.provenance.kind === 'mcp' ? 'mcp' : 'unknown'),
    taskTags: [], aliases: [], prerequisites: [], consumes: [], produces: [], exemplars: [],
    discoverySource: 'unknown', ...builtin
  };
  let override: Record<string, unknown> = {};
  if (isRecord(metadata) && metadata.toolCatalog !== undefined) {
    if (metadata.modelMetadataSource !== 'roc') throw new Error(`tool_catalog_discovery_metadata_untrusted:${tool.modelVisibleName}`);
    if (!isRecord(metadata.toolCatalog)) throw new Error(`tool_catalog_discovery_metadata_invalid:${tool.modelVisibleName}`);
    override = metadata.toolCatalog;
    // Pick discovery fields explicitly; metadata cannot overwrite manifest authority or schema contracts.
  }
  const field = (key: keyof ToolDiscoveryMetadata): unknown => override[key] ?? base[key];
  return freezeCatalogValue({
    domain: textField(field('domain')),
    taskTags: stringSet(field('taskTags')), aliases: stringSet(field('aliases')),
    prerequisites: stringSet(field('prerequisites')), consumes: stringSet(field('consumes')), produces: stringSet(field('produces')),
    exemplars: exemplars(field('exemplars')),
    discoverySource: metadataHasDiscovery(metadata) ? 'runtime.metadata.toolCatalog' : base.discoverySource
  });
}

function metadataHasDiscovery(metadata: unknown): boolean {
  return isRecord(metadata) && metadata.toolCatalog !== undefined;
}

function textField(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('tool_catalog_discovery_metadata_invalid');
  return value;
}

function stringSet(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('tool_catalog_discovery_metadata_invalid');
  return [...new Set(value.map(textField))].sort(compareCatalogStrings);
}

function exemplars(value: unknown): ToolExemplar[] {
  if (!Array.isArray(value)) throw new Error('tool_catalog_discovery_metadata_invalid');
  return value.map(example => {
    if (!isRecord(example) || !Object.hasOwn(example, 'input')) throw new Error('tool_catalog_discovery_metadata_invalid');
    return { source: textField(example.source), input: copyCatalogJson(example.input) };
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
