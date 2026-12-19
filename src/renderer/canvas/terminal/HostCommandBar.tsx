import {useState} from 'react';
import {useAsyncAction} from '../../app/use-async-resource';
import type {RocClient} from '../../shared/roc-client';
import {formInputClass, formSecondaryButtonClass} from '../../shared/form-ui';

/** 用户主动发起的宿主命令；主进程对同一命令和目录逐次确认，不接收模型审批标记。 */
export function HostCommandBar({client, workspacePath}: {client: RocClient; workspacePath: string}): React.JSX.Element {
  const [command, setCommand] = useState('');
  const [receipt, setReceipt] = useState<{status: string; output: string} | null>(null);
  const [executionId, setExecutionId] = useState('');
  const execution = useAsyncAction((input: {command: string; executionId: string}) => client.api.shell.executeConfirmed({...input, cwd: workspacePath}),
    {label: '运行宿主命令'});
  const cancellation = useAsyncAction(() => client.api.shell.cancelConfirmed({executionId}), {label: '停止宿主命令'});

  return <section className="shrink-0 border-b-[0.5px] border-line-default px-4 py-3 text-[length:var(--font-meta-size)]" aria-label="宿主命令">
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1">
        <span>宿主命令</span>
        <input value={command} onChange={event => setCommand(event.target.value)} disabled={execution.pending}
          spellCheck={false} autoComplete="off" dir="ltr" data-testid="host-command-input"
          className={`${formInputClass} font-mono`} />
      </label>
      <button type="button" disabled={execution.pending || command.trim() === ''} className={formSecondaryButtonClass}
        data-testid="host-command-run" onClick={() => {
          setReceipt(null);
          cancellation.reset();
          const id = crypto.randomUUID();
          setExecutionId(id);
          void execution.run({command, executionId: id}).then(outcome => {
            if (!outcome.ok) return;
            if (!outcome.data.confirmed) {setReceipt({status: '已取消，命令未运行', output: ''}); return;}
            const result = outcome.data.result;
            setReceipt({status: `退出码：${result.exitCode}，耗时：${result.durationMs} 毫秒`,
              output: `${result.command}\n${result.stdout}${result.stderr === '' ? '' : `\n${result.stderr}`}`});
          });
        }}>{execution.pending ? '等待确认或运行中…' : '确认并运行'}</button>
      {execution.pending ? <button type="button" data-testid="host-command-stop" className={formSecondaryButtonClass}
        disabled={cancellation.pending} onClick={() => {void cancellation.run().then(outcome => {
          if (outcome.ok) setReceipt({status: outcome.data.requested ? '已请求停止，正在核对结果…' : '命令已结束，请核对执行结果', output: ''});
        });}}>停止</button> : null}
    </div>
    <p role="status" data-testid="host-command-status" className="mt-2 tabular-nums">
      {execution.error ?? cancellation.error ?? receipt?.status ?? (execution.pending ? '等待确认或运行中…' : '')}
    </p>
    {receipt === null || receipt.output === '' ? null : <pre data-testid="host-command-output" dir="ltr"
      className="mt-2 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words font-mono leading-6">{receipt.output}</pre>}
  </section>;
}
