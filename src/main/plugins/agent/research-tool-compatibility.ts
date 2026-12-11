/** Historical names keep their original runtime implementations and contracts.
 * Only newly compiled manifests select the consolidated entry points.
 */
export const RESEARCH_TOOL_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  research_wiki_search_entities: 'research_wiki_search_science',
  research_wiki_search_facts: 'research_wiki_search_science',
  research_wiki_search_relations: 'research_wiki_search_science',
  research_overview: 'research_project_status',
  research_stage_runs: 'research_project_status',
  research_get_literature_import: 'research_literature_status',
  research_get_literature_processing: 'research_literature_status',
  research_check_draft_grounding: 'research_inspect_writing',
  research_review_writing_impact: 'research_inspect_writing',
  research_wiki_read: 'research_wiki_read_content',
  research_wiki_read_section: 'research_wiki_read_content'
});

/** Visibility/dependency migration only. Never use this function for execution dispatch. */
export function currentResearchToolName(name: string, available: ReadonlySet<string>): string {
  const replacement = RESEARCH_TOOL_REPLACEMENTS[name];
  return !available.has(name) && replacement !== undefined && available.has(replacement) ? replacement : name;
}

/** Keep compatibility implementations out of a current run unless its frozen manifest selected the exact name. */
export function selectedResearchBinding<T extends {name: string}>(names: ReadonlySet<string> | undefined,
  name: string, bind: (name: string) => T): T[] {
  return names !== undefined && !names.has(name) ? [] : [bind(name)];
}
