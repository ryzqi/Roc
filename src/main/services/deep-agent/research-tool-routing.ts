import { HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { RunCapabilityManifestV1 } from '../../../shared/types';
import { currentResearchToolName } from '../../plugins/agent/research-tool-compatibility';

// Keep fixed, narrowly authorized manifests (including evaluation tasks) on their declared schema.
const PROJECT_TOOL_ANCHORS = [
  'research_search_literature', 'research_add_literature', 'research_search_scientific_knowledge',
  'research_prepare_writing_context', 'research_run_stage'
];

const DISCOVERY = [
  'research_search_literature', 'research_search_literature_plan', 'research_read_literature_search'
];
const EVIDENCE = [
  'research_overview', 'research_list_artifacts', 'research_read_artifact',
  'research_search_knowledge', 'research_read_knowledge_context', 'research_search_scientific_knowledge',
  'research_read_scientific_context', 'research_validate_scientific_evidence', 'research_wiki_search',
  'research_wiki_read', 'research_wiki_read_section', 'research_list_evidence'
];
export const RESEARCH_TOOL_ROUTES = {
  answer: [],
  discovery: DISCOVERY,
  import: [...DISCOVERY, 'research_add_literature', 'research_get_literature_import',
    'research_get_literature_processing', 'research_cancel_literature_import',
    'research_retry_literature_processing', 'research_cancel_literature_processing'],
  evidence: EVIDENCE,
  writing: [...EVIDENCE, ...DISCOVERY, 'research_prepare_writing_context',
    'research_check_draft_grounding', 'research_check_references', 'research_capture_evidence',
    'research_review_writing_impact', 'research_lint_manuscript', 'research_lint_tex'],
  stage: ['research_overview', 'research_run_stage', 'research_stage_runs', 'research_cancel_stage_run',
    'research_approve_gate', 'research_list_artifacts', 'research_read_artifact', 'research_inspect_workflow'],
  wiki: [...EVIDENCE, 'research_wiki_search_entities', 'research_wiki_search_facts',
    'research_wiki_search_relations', 'research_wiki_read_relations', 'research_wiki_follow'],
  review: [...EVIDENCE, 'research_review_read', 'research_review_execute_query',
    'research_review_get_query', 'research_review_cancel_query',
    'research_review_suggest_title', 'research_review_suggest_fulltext']
} as const;

const INTENTS: Array<[keyof typeof RESEARCH_TOOL_ROUTES, RegExp]> = [
  ['import', /^(?:导入|入库|加入文献库)(?:.*(?:论文|文献|文章|doi|arxiv|https?:\/\/)|(?:这些|它们)?[。！!]?$)|^(?:import|add)\b.*(?:paper|literature|doi|arxiv)/iu],
  ['discovery', /^(?:找|查找|搜|搜索|检索|推荐|find\b|search\b|recommend\b)(?!.*(?:原文|表格|公式|入库|正文|证据|文献中|论文中|passage|equation|evidence|library)).*(?:论文|文献|paper|literature)/iu],
  ['evidence', /^(?:核对|查证|验证|检查|verify\b|check\b).*(?:原文|入库|表格|公式|图中|科学证据|table|equation|figure|evidence)/iu],
  ['evidence', /^(?:总结|分析|比较|summarize\b|analyse\b|compare\b)/iu],
  ['writing', /^(?:撰写|写|修改|润色|修订|draft\b|write\b|revise\b).*(?:章节|正文|文稿|手稿|chapter|manuscript)/iu],
  ['stage', /^(?:启动|执行|运行|推进|重跑|取消|查看|run\b|start\b|cancel\b|inspect\b).*(?:阶段|stage\b)/iu],
  ['wiki', /wiki|知识百科|知识图谱|科研实体|科研事实|科研关系/iu],
  ['review', /系统综述|系统性综述|systematic review|review.*(?:query|search)|综述查询/iu],
  ['answer', /^(?:什么是|解释|what is\b|what are\b|explain\b)(?!.*(?:当前|我的|论文|文献|项目|表格|公式|结论|结果|证据|来源|文档|文件|章节|@|\b(?:paper|project|manuscript|figure|table|equation|evidence|source|document|file|chapter|section)s?\b))/iu]
];

// References need the surrounding task, which a single-message classifier cannot resolve.
const CONTEXT_REFERENCE = /上述|这些|那些|之前|刚才|上次|附件|这[个项份张]|它|(?:图|表)\s*[0-9一二三四五六七八九十]|\bfigs?\.?\s*\d|\b(?:this|that|these|those|previous|above|attached)\b/iu;

// Until tool_search is available, offer navigation and evidence reading for an unknown task.
// Discovery changes visibility only; the frozen manifest remains the authority.
const FALLBACK = ['research_overview', 'research_list_artifacts', 'research_read_artifact',
  'research_wiki_search', 'research_wiki_read', 'research_wiki_read_section',
  'research_search_scientific_knowledge', 'research_read_scientific_context', 'research_validate_scientific_evidence'];

export function classifyRoutingFailure(message: ToolMessage): 'arguments' | 'permission' | 'execution' {
  const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
  if (/not_authorized|scope_denied|permission|approval|forbidden|denied/iu.test(text)) return 'permission';
  if (/schema|validation|invalid.*(?:input|argument)|required.*(?:field|parameter)|参数/iu.test(text)) return 'arguments';
  return 'execution';
}

function selectTaskTools(text: string, projectTools: ReadonlySet<string>): Set<string> {
  const selected = new Set<string>();
  let recognized = false;
  const clauses = text.split(/[\n;；。]|然后|并且|并(?=导入|写入|修改|运行|加入|核对|绘制|生成|提交|总结|分析|比较)|同时|另外|\b(?:then|also|as well as|and)\b/iu);
  for (const clause of clauses) {
    const normalized = clause.trim().replace(/^(?:请(?:帮我)?|帮我|please\s+|先|再)/iu, '').trim();
    const matches = INTENTS.filter(([intent, pattern]) => pattern.test(normalized) &&
      !(intent === 'answer' && CONTEXT_REFERENCE.test(normalized)));
    if (matches.length > 0) recognized = true;
    for (const [intent] of matches) for (const name of RESEARCH_TOOL_ROUTES[intent]) selected.add(name);
  }
  // Exact names are useful for less common capabilities without opening an entire domain.
  for (const name of text.match(/\bresearch_[a-z0-9_]+\b/gu) ?? []) {
    if (projectTools.has(name)) { selected.add(name); recognized = true; }
  }
  if (!recognized) for (const name of FALLBACK) selected.add(name);
  return new Set([...selected].map(name => currentResearchToolName(name, projectTools)));
}

export function createResearchToolRouter(manifest: RunCapabilityManifestV1) {
  const projectTools = new Set(manifest.tools.filter(tool =>
    tool.canonicalIdentity?.startsWith('research:') && tool.executionScopes.includes('main')).map(tool => tool.modelVisibleName));
  if (!PROJECT_TOOL_ANCHORS.every(name => projectTools.has(name))) return undefined;

  return (messages: readonly BaseMessage[]): ReadonlySet<string> | undefined => {
    const users = messages.flatMap((message, index) => HumanMessage.isInstance(message) &&
      message.additional_kwargs.rocResearchTaskData !== true && typeof message.content === 'string'
      ? [{ message, index, text: message.content }] : []);
    const latest = users.at(-1);
    const selected = selectTaskTools(latest?.text ?? '', projectTools);
    let turnStart = latest?.index ?? 0;
    // Run inbox corrections and contextual follow-ups augment their active task.
    if (latest && (CONTEXT_REFERENCE.test(latest.text) || /^(?:roc-run-input|roc-correction):/u.test(latest.message.id ?? ''))) {
      for (let i = users.length - 2; i >= 0; i--) {
        const previous = users[i]!;
        for (const name of selectTaskTools(previous.text, projectTools)) selected.add(name);
        turnStart = previous.index;
        if (!/^(?:roc-run-input|roc-correction):/u.test(previous.message.id ?? '')) break;
      }
    }
    for (const message of messages.slice(turnStart + 1)) {
      if (!ToolMessage.isInstance(message) || !message.name || !projectTools.has(message.name)) continue;
      // Parameter/permission failures retain the call for repair, never unlock another family.
      selected.add(message.name);
      if (message.status === 'error' && classifyRoutingFailure(message) !== 'execution') continue;
      // Successful handles or execution failures can require related reads/status/cancel paths.
      const family = Object.values(RESEARCH_TOOL_ROUTES).find(names => names.some(name =>
        currentResearchToolName(name, projectTools) === message.name));
      for (const name of family ?? []) selected.add(currentResearchToolName(name, projectTools));
    }
    return new Set(manifest.tools.filter(tool =>
      tool.executionScopes.includes('main') && (!projectTools.has(tool.modelVisibleName) || selected.has(tool.modelVisibleName))
    ).map(tool => tool.modelVisibleName));
  };
}
