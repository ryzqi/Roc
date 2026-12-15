import {useId, useLayoutEffect, useRef, useState} from 'react';
import {TechnicalDetails} from '../shared/TechnicalDetails';

type Issue = {path: readonly PropertyKey[]; code: string; message: string};
type Problem = {label: string; scope?: string; message?: string; detail?: string};
const reasons: Record<string, string> = {
  research_export_private_metadata: '请移除不宜公开的内容。',
  research_export_public_url_invalid: '请填写不含凭据、查询参数和片段的 HTTPS 地址。',
  research_export_software_metadata_required: '请填写软件版本和公开地址。',
  research_idea_plan_duplicate_evidence: '请移除重复的证据标识。',
  review_publication_window_invalid: '起始年不能晚于截止年。',
  review_query_duplicate: '请修改重复的检索式。',
  literature_collection_scope_required: '请选择有效的检索集合。'
};

/** Only a user submit calls show(). Resolve the current row after React has switched resource pages. */
export function useFormProblem() {
  const form = useRef<HTMLFormElement>(null), id = useId();
  const [problem, set] = useState<Problem | null>(null);
  useLayoutEffect(() => {
    if (!problem || !form.current) return;
    const root = problem.scope ? form.current.querySelector<HTMLElement>(`[aria-label="${CSS.escape(problem.scope)}"]`) : form.current;
    const label = Array.from(root?.querySelectorAll('label') ?? []).find(element =>
      element.firstChild?.textContent?.trim() === problem.label || element.textContent?.trim() === problem.label);
    const choice = label?.querySelector('[data-choice-field]');
    const control = choice?.querySelector<HTMLElement>('button[aria-checked="true"]:not(:disabled)') ??
      choice?.querySelector<HTMLElement>('button:not(:disabled)') ?? label?.control ??
      root?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(problem.label)}"]`);
    if (!control) {document.getElementById(id)?.focus(); return;}
    const previous = control.getAttribute('aria-describedby');
    const invalid = control.getAttribute('aria-invalid');
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', [previous,id].filter(Boolean).join(' '));
    control.focus();
    if (document.activeElement !== control) document.getElementById(id)?.focus();
    return () => {
      if (invalid === null) control.removeAttribute('aria-invalid');
      else control.setAttribute('aria-invalid', invalid);
      if (previous) control.setAttribute('aria-describedby',previous);
      else control.removeAttribute('aria-describedby');
    };
  }, [problem,id]);
  const show = (label: string, message?: string, scope?: string) => set({label,message,scope});
  const report = (issue: Issue, label?: string, scope?: string) => {
    if (!label) {
      set({label:'当前表单',message:'请核对必填内容和来源版本后重试。', detail:issue.code});
      return;
    }
    const message = reasons[issue.message] ?? (issue.code === 'too_big' ? '内容超出限制，请缩短后重试。' : '请检查是否已填写并符合格式。');
    set({label, scope, message, detail: issue.code === 'custom' && !reasons[issue.message] ? issue.code : undefined});
  };
  const feedback = problem && <div className="min-w-0 break-words text-[var(--st-warn)]">
    <p role="alert" id={id} tabIndex={-1}>{problem.scope && `${problem.scope} `}{problem.label}，{problem.message}</p>
    {problem.detail && <TechnicalDetails label="错误详情">校验类型 {problem.detail}</TechnicalDetails>}
  </div>;
  return {form, show, report, feedback, clear: () => set(null)};
}

const planFields: Record<string,string> = {
  falsifiableIf:'可证伪条件', dataPlan:'数据计划', design:'实验设计', analysisPlan:'分析计划', revisionReason:'计划修订原因',
  'observation.evidenceIds':'已观察证据 ID（逗号分隔）', 'novelty.searchScope':'新颖性检索范围',
  'sampleSize.method':'样本量计算方法', 'sampleSize.parameters':'计算参数（每行名称=值）', 'sampleSize.value':'已审核样本量',
  'sampleSize.reason':'未计算原因', 'sampleSize.evidenceIds':'功效计算证据 ID（逗号分隔）', 'sampleSize.reviewNote':'功效计算审核说明'
};
export function planField(issue: Issue, metrics: {id:string}[]): string | undefined {
  const path = issue.path.filter(key => key !== 'body');
  if (issue.message === 'research_idea_plan_duplicate_metric') {
    const index = metrics.findIndex(({id}, at) => metrics.some((other,i) => i < at && other.id.trim() === id.trim()));
    return index < 0 ? undefined : `指标 ${index + 1} ID`;
  }
  if (path[0] === 'metrics' && typeof path[1] === 'number') {
    const field = ({id:'ID', label:'名称', definition:'定义', unit:'单位', direction:'方向', expectedOutcome:'预期结果'})[String(path[2])];
    return field && `指标 ${path[1]+1} ${field}`;
  }
  if (path[1] === 'comparisons' && typeof path[2] === 'number') {
    const field = ({evidenceId:'证据 ID', similarities:'相似之处', differences:'差异'})[String(path[3])];
    return field && `对比 ${path[2]+1} ${field}`;
  }
  return planFields[path.slice(0,2).join('.')];
}

export function protocolField(issue: Issue): [string | undefined, string?] {
  const [name,index,field,at] = issue.path.filter(key => key !== 'body').map(String);
  const row = Number(index)+1;
  switch (name) {
    case 'question': return ['研究问题'];
    case 'deviationReason': return ['修订原因'];
    case 'pico': return [({population:'研究人群', intervention:'干预', comparator:'对照', outcome:'结局'})[index]];
    case 'publicationYears': return [index === 'to' ? '发表截止年' : '发表起始年'];
    case 'inclusionCriteria': return [`纳入标准 ${row}`];
    case 'exclusionCriteria': return [`排除标准 ${row}`];
    case 'databases': return [field === 'queries' ? `检索式 ${Number(at)+1}` : field === 'pageSize' ? '每页记录数' : field === 'maxPages' ? '最多页数' : '数据库', `数据库 ${row}`];
    case 'qualityAssessment': return [`${field === 'studyDesign' ? '研究设计' : field === 'framework' ? '评价框架' : '框架版本'} ${row}`];
    case 'extractionFields': return [`字段${field === 'unit' ? '单位' : '名称'} ${row}`];
    default: return [undefined];
  }
}

export function publicationField(issue: Issue): string | undefined {
  const [group, index, field, nested] = issue.path.filter(key => key !== 'publicationReview').map(String);
  if (group === 'title') return '出版名称';
  if (group === 'publication' && index === 'authors') return `作者 ${Number(field)+1} ${nested === 'orcid' ? 'ORCID URL（可留空）' : '姓名'}`;
  if (index === 'license' || field === 'license') return ({name:'许可名称', description:'许可及权限说明', url:'许可 URL（可留空）'})[nested ?? field];
  if (group === 'publication') return ({name:'出版名称', description:'出版说明', datePublished:'发布日期'})[index];
  if (field === 'delivery') return nested === 'url' ? '获取 URL（可留空）' : '获取说明';
  if (issue.message === 'research_export_software_metadata_required') return '版本（软件必填）';
  return ({name:'名称', description:'说明', version:'版本（软件必填）', url:'公开 URL（软件必填）', instructions:'文献获取说明'})[field];
}
