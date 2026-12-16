import {DesktopIcon} from '../shared/DesktopIcon';
import type {ChatRunMode} from '../../shared/types';
import type {RunInputKind} from './session-store';
import type {ComposerController} from './use-composer-controller';
import {ArrowUp} from 'reicon-react/icons/ArrowUp';
import {Stop} from 'reicon-react/icons/Stop';
import {StatusBadge} from '../shared/StatusBadge';
import {SelectionIndicator} from '../shared/SelectionIndicator';

import {ActionButton} from '../shared/form-ui';

const MODES: Array<{ id: ChatRunMode; label: string }> = [
  { id: 'chat', label: '对话' },
  { id: 'task', label: '任务' }
];
const RUN_INPUT_KINDS: Array<{id: RunInputKind; label: string}> = [
  {id: 'steer', label: '纠正当前任务'},
  {id: 'follow_up', label: '完成后追加'}
];
type Props = Pick<ComposerController, 'inputLocked' | 'mode' | 'onModeChange' | 'onStop' | 'pendingSendLabel' | 'readingAttachments' | 'replyMode' | 'runInputKind' | 'running' | 'sendPending' | 'setRunInputKind' | 'stopping' | 'submit' | 'suspended' | 'text'>;

export function ComposerActions({
    inputLocked, mode, onModeChange, onStop, pendingSendLabel, readingAttachments,
    replyMode, runInputKind, running, sendPending, setRunInputKind, stopping,
    submit, suspended, text,
}: Props): React.JSX.Element {
  return (<div className="relative flex min-w-0 flex-wrap items-center justify-between gap-2" data-testid="assistant-composer-actions">
            <div
              role="radiogroup"
              aria-label={running ? '补充方式' : '运行模式'}
              className="flex shrink-0 items-center gap-1"
              data-testid="assistant-composer-mode"
              onKeyDown={(event) => {
                if (inputLocked || sendPending) return;
                if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault();
                const choices = running ? RUN_INPUT_KINDS : MODES;
                const currentIndex = choices.findIndex((item) => item.id === (running ? runInputKind : mode));
                const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
                const nextIndex = (currentIndex + direction + choices.length) % choices.length;
                const nextMode = choices[nextIndex];
                if (nextMode === undefined) return;
                if (nextMode.id === 'steer' || nextMode.id === 'follow_up') setRunInputKind(nextMode.id);
                else onModeChange(nextMode.id);
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')[nextIndex]?.focus();
              }}
            >
              {(running ? RUN_INPUT_KINDS : MODES).map((item) => {
                const selected = item.id === (running ? runInputKind : mode);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    disabled={inputLocked || sendPending}
                    onClick={() => {
                      if (item.id === 'steer' || item.id === 'follow_up') setRunInputKind(item.id);
                      else onModeChange(item.id);
                    }}
                    data-testid={`assistant-composer-mode-${item.id}`}
                    className="relative isolate flex h-[var(--control-height-compact)] items-center rounded-chip px-2 text-ink-muted enabled:hover:text-ink-primary aria-checked:text-ink-primary disabled:opacity-50"
                  >
                    {selected ? <SelectionIndicator layoutId={running ? 'run-input' : 'composer-mode'}
                      testId="assistant-mode-indicator" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                    <span className="text-[length:var(--font-micro-size)]">{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
              {suspended && !stopping ? (
                  <span
                    className="flex h-[var(--control-height)] items-center px-2 text-ink-muted text-[length:var(--font-meta-size)]"
                    data-testid="assistant-composer-suspended"
                  >
                    待审批
                  </span>
                ) : null}
              {running || stopping ? (
                  <button
                    type="button"
                    onClick={() => { if (!stopping) onStop(); }}
                    aria-disabled={stopping}
                    aria-busy={stopping}
                    data-testid="assistant-composer-stop"
                    className="ui-press flex h-[var(--control-height)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-3 text-ink-primary enabled:hover:bg-[var(--overlay-hover)] enabled:active:bg-[var(--overlay-active)] aria-disabled:opacity-60"
                  >
                    {stopping ? <span className="inline-flex size-[11px] shrink-0 items-center justify-center" aria-hidden="true">
                      <StatusBadge tone="processing" label="正在停止" compact/>
                    </span> : <DesktopIcon glyph={Stop} />}
                    {stopping ? '正在停止…' : '停止'}
                  </button>
                ) : null}
              {!inputLocked ? (
                <ActionButton
                  variant="primary"
                  leadingIcon={ArrowUp}
                  onClick={() => void submit()}
                  disabled={readingAttachments || text.trim().length === 0}
                  loading={sendPending}
                  loadingLabel={pendingSendLabel}
                  data-testid="assistant-composer-send"
                >
                  {replyMode ? '回复' : running ? '提交' : '发送'}
                </ActionButton>
              ) : null}
            </div>
          </div>);
}
