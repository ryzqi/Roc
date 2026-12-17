import type {WikiAssistantRequest, WikiPage} from '../../shared/schemas/research-wiki-pages';
import {DetailsMotion} from '../shared/DetailsMotion';
import {formSecondaryButtonClass} from '../shared/form-ui';

/** 只交付页面身份；宿主核对当前修订后提供只读写作依据上下文。 */
export function WikiReadingGuide({projectId, data, disabled, onAssistantAction, onInspectSection}: {
  projectId: string; data: WikiPage; disabled: boolean; onAssistantAction?: (request: WikiAssistantRequest) => void;
  onInspectSection: (sectionId: string, index: number) => void
}): React.JSX.Element {
  const issues = (data.current?.sections ?? []).flatMap((section, index) => {
    const lint = data.lint.filter(issue => issue.sectionId === section.id);
    const changed = section.status === 'stale' || lint.some(issue => issue.code === 'stale' || issue.code === 'missing');
    const uncited = lint.some(issue => issue.code === 'uncited');
    const questions = section.scientificExplanation?.unresolvedQuestions.length ?? 0;
    const conflict = lint.some(issue => issue.code === 'conflict_candidate');
    const labels = [changed ? '来源待更新' : '', uncited ? '未绑定原始证据' : '',
      questions ? `${questions} 个未解决问题` : '', conflict ? '有待比较的条件' : ''].filter(Boolean);
    return labels.length ? [{section, index, labels}] : [];
  });
  return <section className="space-y-2 border-t-[0.5px] border-line-default pt-3" data-testid="wiki-writing-guide" aria-label="写作依据导览">
    <p className="text-xs leading-relaxed text-ink-muted">知识页用于梳理主题和定位来源；写入论文前，回到原文核对数字、单位与实验条件。</p>
    {onAssistantAction && <button type="button" className={formSecondaryButtonClass} disabled={disabled}
      onClick={() => onAssistantAction({projectId, pageId: data.page.id, expectedRevision: data.page.revision, action: 'read_evidence'})}>核对写作依据</button>}
    {issues.length > 0 && <DetailsMotion>
      <summary className="cursor-default py-1 text-xs text-ink-muted">待补全依据：{issues.length} 节</summary>
      <ul className="max-h-40 space-y-1 overflow-auto pt-2 text-xs">{issues.map(({section, index, labels}) => <li key={section.id}>
        <button type="button" className={`${formSecondaryButtonClass} h-auto w-full justify-start whitespace-normal text-left`}
          aria-label={`${section.title}：${labels.join('，')}`}
          disabled={disabled} onClick={() => onInspectSection(section.id, index)}>
          <span className="min-w-0 break-words">{section.title}<span className="ml-2 text-ink-muted">{labels.join('，')}</span></span>
        </button>
      </li>)}</ul>
    </DetailsMotion>}
  </section>;
}
