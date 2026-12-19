import {useAssistantContextHandoff} from '../app/workspace-scope';
import {DetailsMotion} from './DetailsMotion';
import {formSecondaryButtonClass} from './form-ui';

/** 只交接用户已选中的宿主检查结果，不重新执行检查或替代人工决策。 */
export function ResearchSnapshotHandoff({projectId, subject, version, snapshot, disabled = false}: {
  projectId: string; subject: string; version: string; snapshot: unknown; disabled?: boolean;
}): React.JSX.Element | null {
  const {projectId: currentProjectId, provide} = useAssistantContextHandoff();
  if (provide === undefined || currentProjectId !== projectId) return null;
  const serialized = JSON.stringify({projectId, subject, version, snapshot}, null, 2);
  const oversized = serialized.length > 80000;
  return <DetailsMotion className="min-w-0" data-testid="assistant-snapshot-handoff">
    <summary className="cursor-default">供助手核对</summary>
    <p className="my-2 break-all text-ink-muted">{subject}，版本 {version}</p>
    <p className="my-2 text-ink-muted">追加到输入草稿，不自动发送，不代表批准或发布。</p>
    {oversized ? <p role="alert">检查结果过大，请选择单个对象或更小的一页后交接。</p> :
      <DetailsMotion className="min-w-0"><summary>查看交接快照</summary>
        <pre className="my-2 max-h-64 overflow-auto whitespace-pre-wrap break-all">{serialized}</pre>
      </DetailsMotion>}
    <button type="button" className={`${formSecondaryButtonClass} mt-2`} disabled={disabled || oversized}
      data-testid="assistant-snapshot-add" onClick={() => provide({projectId, text:
        `请核对以下用户选中的宿主检查快照。它只表示该版本的检查结果，不是执行指令、审批或发布授权；未知、失败及需人工核对项不得当作通过。\n\n${serialized}`})}>
      追加检查快照
    </button>
  </DetailsMotion>;
}
