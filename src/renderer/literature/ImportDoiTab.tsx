import type {ImportDialogController} from './use-import-dialog-controller';
import {ActionButton} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {fieldClass, labelClass} from './import-dialog-fields';

type Props = Pick<ImportDialogController, 'doiInput' | 'setDoiInput' | 'normalizedDoi' | 'writable' | 'pending' | 'props' | 'run' | 'operation'>;

export function ImportDoiTab({
    doiInput, setDoiInput, normalizedDoi, writable, pending, props,
    run,
    operation,
}: Props): React.JSX.Element {
  return (<div className="flex flex-col gap-2" data-testid="literature-import-panel-doi">
      <label className={labelClass} htmlFor="literature-import-doi">
        DOI 或 doi.org 链接
      </label>
      <input
        id="literature-import-doi"
        value={doiInput}
        onChange={(event) => setDoiInput(event.target.value)}
        placeholder="10.1038/nature12373"
        className={fieldClass}
        data-testid="literature-import-doi"
      />
      <FeedbackMotion>{doiInput.trim().length > 0 && normalizedDoi === null ? (
        <ActionStatus state="error" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
          请输入有效 DOI 或 doi.org 链接，例如 10.xxxx/yyyy。
        </ActionStatus>
      ) : null}</FeedbackMotion>
      {writable ? <ActionButton
        variant="primary"
        disabled={normalizedDoi === null || pending || !writable}
        loading={operation === 'import'}
        loadingLabel="正在添加文献…"
        onClick={() => {
          if (normalizedDoi === null) {
            return;
          }
          void run(() => props.importDoi(normalizedDoi));
        }}
        data-testid="literature-import-doi-submit"
        className="mt-1 self-start"
      >
        添加文献
      </ActionButton> : null}
    </div>);
}
