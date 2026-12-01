import type {RocClient} from '../shared/roc-client';

import type {ResearchWikiSnapshot} from '../../shared/schemas/research-wiki';
import type {WikiSummary, WikiTemplate} from '../../shared/schemas/research-wiki-pages';

export const kinds = {source: '论文与来源', topic: '主题', comparison: '比较', dispute: '争议'};
export const layers = {L1: 'L1 论文来源', L2: 'L2 领域知识', L3: 'L3 研究综合'};
export const templates: Record<WikiTemplate, string> = {paper_source: '论文来源', concept: '概念', method: '方法',
  equation: '公式', algorithm: '算法', dataset: '数据集', metric: '指标', protocol: '实验协议', research_synthesis: '研究综合'};
export const templateEntries = Object.entries(templates) as [WikiTemplate, string][];
export function classification(page: WikiSummary): {layer: keyof typeof layers; template: WikiTemplate} {
  const template = page.template ?? (page.kind === 'source' ? 'paper_source' : 'research_synthesis');
  return {template, layer: page.layer ?? (template === 'paper_source' ? 'L1' : template === 'research_synthesis' ? 'L3' : 'L2')};
}

export type WikiPagesProps = {client: RocClient; projectId: string; snapshot?: ResearchWikiSnapshot; writable: boolean;
  onAskAssistant?: (prompt: string) => void; onLock: (locked: boolean) => void};

export const jobs = {queued: '排队中', running: '编译中', ready: '已编译', failed: '编译失败'};
export const reasons = {compile: '来源编译', human: '人工编辑', assistant: '助手草稿', rollback: '历史恢复'};
