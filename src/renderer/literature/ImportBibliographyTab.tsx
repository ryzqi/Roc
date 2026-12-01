import type {ImportDialogController} from './use-import-dialog-controller';
import {ActionButton, formSecondaryButtonClass} from '../shared/form-ui';
import {labelClass} from './import-dialog-fields';
import type {ResearchBibliographyFormat} from '../../shared/types';
const BIBLIOGRAPHY_FORMATS: Array<{ id: ResearchBibliographyFormat; label: string }> = [
  { id: 'bibtex', label: 'BibTeX' },
  { id: 'biblatex', label: 'BibLaTeX' },
  { id: 'csl-json', label: 'CSL-JSON' }
];

type Props = Pick<ImportDialogController, 'bibliographyFormat' | 'setBibliographyFormat' | 'bibliographyPath' | 'setBibliographyPath' | 'pick' | 'props' | 'writable' | 'run' | 'pending' | 'operation'>;

export function ImportBibliographyTab({
    bibliographyFormat, setBibliographyFormat, bibliographyPath, setBibliographyPath, pick, props,
    writable, run, pending,
    operation,
}: Props): React.JSX.Element {
  return (<div className="flex flex-col gap-2" data-testid="literature-import-panel-bibliography">
      <span className={labelClass}>参考文献格式</span>
      <div className="flex flex-wrap gap-2">
        {BIBLIOGRAPHY_FORMATS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            onClick={() => setBibliographyFormat(entry.id)}
            aria-pressed={entry.id === bibliographyFormat}
            data-testid={`literature-import-format-${entry.id}`}
            className={
              entry.id === bibliographyFormat
                ? `${formSecondaryButtonClass} bg-[var(--overlay-active)] text-ink-primary`
                : formSecondaryButtonClass
            }
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <ActionButton
          onClick={() => void pick(setBibliographyPath)}
          disabled={!writable}
          data-testid="literature-import-pick-bibliography"
          loading={operation === 'pick'}
          loadingLabel="正在选择文件…"
        >
          选择文件…
        </ActionButton>
        <span className="min-w-0 flex-1 truncate font-mono text-ink-muted text-[length:var(--font-micro-size)]" data-testid="literature-import-bibliography-path">
          {bibliographyPath ?? '未选择'}
        </span>
      </div>
      {writable ? <ActionButton
        variant="primary"
        disabled={bibliographyPath === null || pending || !writable}
        loading={operation === 'import'}
        loadingLabel="正在导入引用文件…"
        onClick={() => {
          const path = bibliographyPath;
          if (path === null) {
            return;
          }
          void run(() => props.importBibliographyFile(path, bibliographyFormat));
        }}
        data-testid="literature-import-bibliography-submit"
        className="mt-1 self-start"
      >
        添加引用文件
      </ActionButton> : null}
    </div>);
}
