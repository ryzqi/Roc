import {DesktopIcon} from '../shared/DesktopIcon';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {StatusBadge} from '../shared/StatusBadge';
import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {Check} from 'reicon-react/icons/Check';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {Settings2} from 'reicon-react/icons/Settings2';

export type ModelChoice = {
  /** `provider:model`，与 `settings.defaultModelId` 同一格式。 */
  key: string;
  label: string;
  providerId: string;
  /** 分组标题（provider 显示名）。 */
  providerLabel: string;
  enabled: boolean;
};

export type ModelPickerProps = {
  choices: ModelChoice[];
  /** 当前默认模型的键；`null` 表示尚未配置。 */
  currentKey: string | null;
  /** 触发按钮上显示的文字（由上层统一格式化，空配置时是「模型未配置」）。 */
  label: string;
  /** 正在写后端；期间触发按钮禁用并显示转圈。 */
  pending: boolean;
  /** 上一次切换失败的原因。 */
  error: string | null;
  /** 读设置失败或尚无可用模型时，给出「去设置」这条唯一可行的路。 */
  onOpenSettings: () => void;
  onSelect: (key: string) => void;
};

export function ModelPicker({
  choices,
  currentKey,
  label,
  pending,
  error,
  onOpenSettings,
  onSelect
}: ModelPickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  /**
   * 已经提交过一次切换、正在等后端回来。
   *
   * 用来区分「刚打开、还没写」与「写完了」：只有后者才允许自动关浮层，否则
   * `pending === false && error === null` 这个初始状态会把浮层瞬间关掉。
   */
  const [submitted, setSubmitted] = useState(false);
  const selectionPendingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);
  const selectionId = useId();
  const listId = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (!selectionPendingRef.current) setSubmitted(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  // 写成功就关浮层并把焦点还给触发按钮；写失败就留在原地显示原因。
  useEffect(() => {
    if (!submitted || pending) {
      return;
    }
    selectionPendingRef.current = false;
    if (!open) {
      setSubmitted(false);
      return;
    }
    if (error === null) {
      close(true);
    } else {
      setSubmitted(false);
    }
  }, [close, error, open, pending, submitted]);

  const providerGroups: Array<{ providerId: string; providerLabel: string; items: ModelChoice[] }> = [];
  for (const choice of choices) {
    const existing = providerGroups.find((group) => group.providerId === choice.providerId);
    if (existing === undefined) {
      providerGroups.push({ providerId: choice.providerId, providerLabel: choice.providerLabel, items: [choice] });
    } else {
      existing.items.push(choice);
    }
  }

  const firstChoice = choices.find(choice => choice.key === currentKey && choice.enabled) ?? choices.find(choice => choice.enabled);

  return (
    <div className="min-w-0 flex-1">
    <AnchoredPopover open={open} onOpenChange={next => {
      if (!next || (!pending && !selectionPendingRef.current)) setOpen(next);
    }} label="默认模型" role="listbox" id={listId} placement="top-start" inlineBoundarySelector=".assistant-composer"
      testId="assistant-model-picker" className="w-[320px] max-h-[min(320px,50dvh,var(--anchored-available-height))] p-0 flex flex-col"
      returnFocusRef={triggerRef} initialFocusRef={initialFocusRef}
      renderTrigger={({ref, ...triggerProps}) => <button
        {...triggerProps}
        ref={element => {ref(element); triggerRef.current = element;}}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-busy={pending}
        aria-disabled={pending || submitted}
        aria-label={`默认模型：${label}`}
        title="切换默认模型"
        data-testid="assistant-model-settings"
        className="ui-press flex h-[var(--control-height-compact)] w-full min-w-0 items-center gap-1 rounded-control px-1 text-left text-ink-secondary text-[length:var(--font-micro-size)] transition-colors ui-motion-fast hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
      >
        {pending ? (
          <span className="inline-flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
            <StatusBadge tone="processing" label="正在切换模型" compact/>
          </span>
        ) : (
          <DesktopIcon glyph={Settings2} className="shrink-0 text-ink-muted" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium tracking-tight" title={label}>
          {label}
        </span>
        <DesktopIcon glyph={ChevronDown} className="shrink-0 text-ink-muted" />
      </button>}>
          <div className="flex shrink-0 items-center gap-2 border-b-[0.5px] border-line-default px-2 py-1.5">
            <span className="text-ink-muted text-[length:var(--font-micro-size)]">默认模型</span>
            <button
              ref={firstChoice === undefined ? initialFocusRef : undefined}
              type="button"
              onClick={() => {
                close(false);
                onOpenSettings();
              }}
              data-testid="assistant-model-picker-manage"
              className="ui-press ml-auto flex min-h-6 items-center gap-1 rounded-control px-2 text-ink-muted text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
            >
              <DesktopIcon glyph={Settings2} />
              管理模型
            </button>
          </div>

          {providerGroups.length === 0 ? (
            <p className="px-2 py-3 text-ink-muted text-[length:var(--font-micro-size)]">
              尚无可用模型。
            </p>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
              {providerGroups.map((group) => (
                <div key={group.providerId} role="group" aria-label={group.providerLabel} className="flex flex-col">
                  <span className="wrap-anywhere px-2 py-1 text-ink-muted text-[length:var(--font-micro-size)]">{group.providerLabel}</span>
                  {group.items.map((choice) => {
                    const selected = choice.key === currentKey;
                    return (
                      <button
                        key={choice.key}
                        ref={choice === firstChoice ? initialFocusRef : undefined}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={!choice.enabled}
                         aria-disabled={!choice.enabled || pending || submitted}
                        onClick={() => {
                           if (pending || selectionPendingRef.current || !choice.enabled) return;
                          if (selected) {
                            close(true);
                            return;
                          }
                          // 选中**不**立即关浮层：写后端需要一次往返，失败原因要留在
                          // 发起写入的地方（关掉浮层再弹错误，等于让用户重新打开才知道
                          // 为什么没换成）。写完成后由下面的 effect 决定关还是不关。
                           selectionPendingRef.current = true;
                           setSubmitted(true);
                          onSelect(choice.key);
                        }}
                        data-testid={`assistant-model-picker-option-${choice.key}`}
                        className={
                          ['ui-press', selected
                            ? 'relative isolate flex items-center gap-2 px-2 py-1 text-start text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring'
                            : 'relative isolate flex items-center gap-2 px-2 py-1 text-left text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring disabled:opacity-40'].join(' ')
                        }
                      >
                        {selected ? <SelectionIndicator layoutId={selectionId} testId="assistant-model-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-meta-size)]">{choice.label}</span>
                        {choice.enabled ? null : (
                          <span className="shrink-0 text-ink-muted text-[length:var(--font-micro-size)]">已停用</span>
                        )}
                        {selected ? <DesktopIcon glyph={Check} className="shrink-0 text-ink-muted" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          {error === null ? null : (
            <p
              role="alert"
              data-testid="assistant-model-picker-error"
              className="shrink-0 border-t-[0.5px] border-line-default px-2 py-1 text-[var(--st-bad)] text-[length:var(--font-micro-size)]"
            >
              {error}
            </p>
          )}
    </AnchoredPopover>
    </div>
  );
}
