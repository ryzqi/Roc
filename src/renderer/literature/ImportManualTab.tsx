import type {ImportDialogController} from './use-import-dialog-controller';
import {ActionButton} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {fieldClass, labelClass} from './import-dialog-fields';
import {buildManualRecord, normalizeDoi, isCitationKeyValid} from './format';

type Props = Pick<ImportDialogController, 'manualTitle' | 'setManualTitle' | 'manualAuthors' | 'setManualAuthors' | 'manualYear' | 'setManualYear' | 'manualDoi' | 'setManualDoi' | 'manualUrl' | 'setManualUrl' | 'manualAbstract' | 'setManualAbstract' | 'manualKey' | 'setManualKey' | 'effectiveManualKey' | 'manualDerivedKey' | 'manualAuthorsParsed' | 'manualYearParsed' | 'manualReady' | 'writable' | 'props' | 'run' | 'pending' | 'operation'>;

export function ImportManualTab({
    manualTitle, setManualTitle, manualAuthors, setManualAuthors, manualYear, setManualYear,
    manualDoi, setManualDoi, manualUrl, setManualUrl, manualAbstract, setManualAbstract,
    manualKey, setManualKey, effectiveManualKey, manualDerivedKey, manualAuthorsParsed, manualYearParsed,
    manualReady, writable, props, run, pending,
    operation,
}: Props): React.JSX.Element {
  return (<div className="flex flex-col gap-2" data-testid="literature-import-panel-manual">
      <label className={labelClass} htmlFor="literature-import-manual-title">
        题名（必填）
      </label>
      <input
        id="literature-import-manual-title"
        value={manualTitle}
        onChange={(event) => setManualTitle(event.target.value)}
        className={fieldClass}
        data-testid="literature-import-manual-title"
      />
      <label className={labelClass} htmlFor="literature-import-manual-authors">
        作者（换行、分号或 and 分隔；逗号属于姓名本身，不拆分）
      </label>
      <textarea
        id="literature-import-manual-authors"
        value={manualAuthors}
        onChange={(event) => setManualAuthors(event.target.value)}
        rows={2}
        className="w-full rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 py-1 text-ink-primary text-[length:var(--font-meta-size)]"
        data-testid="literature-import-manual-authors"
      />
      <div className="flex gap-2">
        <div className="flex w-24 flex-col gap-1">
          <label className={labelClass} htmlFor="literature-import-manual-year">
            年份
          </label>
          <input
            id="literature-import-manual-year"
            value={manualYear}
            onChange={(event) => setManualYear(event.target.value)}
            inputMode="numeric"
            className={fieldClass}
            data-testid="literature-import-manual-year"
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label className={labelClass} htmlFor="literature-import-manual-doi">
            DOI
          </label>
          <input
            id="literature-import-manual-doi"
            value={manualDoi}
            onChange={(event) => setManualDoi(event.target.value)}
            className={fieldClass}
            data-testid="literature-import-manual-doi"
          />
        </div>
      </div>
      <label className={labelClass} htmlFor="literature-import-manual-url">
        链接
      </label>
      <input
        id="literature-import-manual-url"
        value={manualUrl}
        onChange={(event) => setManualUrl(event.target.value)}
        className={fieldClass}
        data-testid="literature-import-manual-url"
      />
      <label className={labelClass} htmlFor="literature-import-manual-abstract">
        摘要
      </label>
      <textarea
        id="literature-import-manual-abstract"
        value={manualAbstract}
        onChange={(event) => setManualAbstract(event.target.value)}
        rows={3}
        className="w-full rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 py-1 text-ink-primary text-[length:var(--font-meta-size)]"
        data-testid="literature-import-manual-abstract"
      />
      <label className={labelClass} htmlFor="literature-import-manual-key">
        引用键（留空自动生成）
      </label>
      <input
        id="literature-import-manual-key"
        value={manualKey}
        onChange={(event) => setManualKey(event.target.value)}
        placeholder={manualDerivedKey ?? '填写引用键'}
        className={fieldClass}
        data-testid="literature-import-manual-key"
      />
      <FeedbackMotion>{effectiveManualKey.length > 0 && !isCitationKeyValid(effectiveManualKey) ? (
        <ActionStatus state="error" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
          引用键含有不支持的字符，请检查空格、逗号、花括号、反斜杠、%、# 和引号。
        </ActionStatus>
      ) : null}</FeedbackMotion>
      {writable ? <ActionButton
        variant="primary"
        disabled={!manualReady || pending || !writable}
        loading={operation === 'import'}
        loadingLabel="正在添加文献…"
        onClick={() => {
          const year = manualYearParsed;
          const doi = manualDoi.trim().length === 0 ? null : normalizeDoi(manualDoi);
          void run(() =>
            props.importRecord(
              buildManualRecord({
                title: manualTitle,
                authors: manualAuthorsParsed,
                year,
                doi,
                url: manualUrl.trim().length === 0 ? null : manualUrl.trim(),
                abstract: manualAbstract.trim().length === 0 ? null : manualAbstract.trim(),
                citationKey: effectiveManualKey,
                now: new Date().toISOString()
              }),
              effectiveManualKey
            )
          );
        }}
        data-testid="literature-import-manual-submit"
        className="mt-1 self-start"
      >
        添加文献
      </ActionButton> : null}
    </div>);
}
