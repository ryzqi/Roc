import { HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { RunCapabilityManifestV1 } from '../../../shared/types';

// Keep fixed, narrowly authorized manifests (including evaluation tasks) on their declared schema.
const PROJECT_TOOL_ANCHORS = [
  'research_search_literature', 'research_add_literature', 'research_search_scientific_knowledge',
  'research_prepare_writing_context', 'research_run_stage'
];

const DISCOVERY = [
  'research_search_literature', 'research_search_literature_plan', 'research_read_literature_search'
];
const EVIDENCE = [
  'research_search_knowledge', 'research_read_knowledge_context', 'research_search_scientific_knowledge',
  'research_read_scientific_context', 'research_validate_scientific_evidence', 'research_wiki_search',
  'research_list_evidence', 'research_read_artifact'
];
const ROUTES = {
  answer: [],
  discovery: DISCOVERY,
  import: [...DISCOVERY, 'research_add_literature', 'research_get_literature_import',
    'research_get_literature_processing', 'research_cancel_literature_import',
    'research_retry_literature_processing', 'research_cancel_literature_processing'],
  evidence: EVIDENCE,
  writing: [...EVIDENCE, ...DISCOVERY, 'research_overview', 'research_prepare_writing_context',
    'research_check_draft_grounding', 'research_check_references', 'research_capture_evidence',
    'research_lint_manuscript', 'research_lint_tex'],
  stage: ['research_overview', 'research_run_stage', 'research_stage_runs', 'research_cancel_stage_run',
    'research_approve_gate', 'research_list_artifacts', 'research_read_artifact', 'research_inspect_workflow']
} as const;

const INTENTS: Array<[keyof typeof ROUTES, RegExp]> = [
  ['import', /^(?:导入|入库|加入文献库)(?:.*(?:论文|文献|文章|doi|arxiv|https?:\/\/)|(?:这些|它们)?[。！!]?$)|^(?:import|add)\b.*(?:paper|literature|doi|arxiv)/iu],
  ['discovery', /^(?:找|查找|搜|搜索|检索|推荐|find\b|search\b|recommend\b)(?!.*(?:原文|表格|公式|入库|正文|passage|equation)).*(?:论文|文献|paper|literature)/iu],
  ['evidence', /^(?:核对|查证|验证|检查|verify\b|check\b).*(?:原文|入库|表格|公式|图中|科学证据|table|equation|figure|evidence)/iu],
  ['writing', /^(?:撰写|写|修改|润色|修订|draft\b|write\b|revise\b).*(?:章节|正文|文稿|手稿|chapter|manuscript)/iu],
  ['stage', /^(?:启动|执行|运行|推进|重跑|取消|查看|run\b|start\b|cancel\b|inspect\b).*(?:阶段|stage\b)/iu],
  ['answer', /^(?:什么是|解释|what is\b|what are\b|explain\b)(?!.*(?:当前|我的|论文|文献|项目|表格|公式|@|paper|project|manuscript))/iu]
];

export function createResearchToolRouter(manifest: RunCapabilityManifestV1) {
  const projectTools = new Set(manifest.tools.filter(tool =>
    tool.canonicalIdentity?.startsWith('research:') && tool.executionScopes.includes('main')).map(tool => tool.modelVisibleName));
  if (!PROJECT_TOOL_ANCHORS.every(name => projectTools.has(name))) return undefined;

  return (messages: readonly BaseMessage[]): ReadonlySet<string> | undefined => {
    // Recovery after failure, user corrections and ambiguous or compound requests retain full authority.
    let turnStart = messages.length - 1;
    while (turnStart >= 0) {
      const message = messages[turnStart];
      if (HumanMessage.isInstance(message) && message.additional_kwargs.rocResearchTaskData !== true) break;
      turnStart--;
    }
    const user = messages[turnStart];
    if (!HumanMessage.isInstance(user) || typeof user.content !== 'string' ||
      messages.slice(turnStart + 1).some(message => ToolMessage.isInstance(message) && message.status === 'error')) {
      return undefined;
    }
    const text = user.content.trim().replace(/^(?:请(?:帮我)?|帮我|please\s+)/iu, '').trim();
    if (!text || text.length > 360 ||
      /[\n;；]|然后|并且|并(?:导入|写入|修改|运行|加入|核对|绘制|生成|提交)|同时|另外|\b(?:then|also|as well as|and)\b/iu.test(text)) return undefined;
    const matches = INTENTS.filter(([, pattern]) => pattern.test(text));
    if (matches.length !== 1) return undefined;
    const selected = new Set<string>(ROUTES[matches[0]![0]]);
    return new Set(manifest.tools.filter(tool =>
      tool.executionScopes.includes('main') && (!projectTools.has(tool.modelVisibleName) || selected.has(tool.modelVisibleName))
    ).map(tool => tool.modelVisibleName));
  };
}
