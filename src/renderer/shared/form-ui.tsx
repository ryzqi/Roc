import {DesktopIcon} from './DesktopIcon';
import {IconTransition} from './IconTransition';
import { useEffect, useId, useState, type ComponentPropsWithRef, type InputHTMLAttributes, type ReactNode } from 'react';
import {AlertTriangle} from 'reicon-react/icons/AlertTriangle';
import {InfoCircle} from 'reicon-react/icons/InfoCircle';
import {Loader} from 'reicon-react/icons/Loader';
import { useImeGuard } from './hooks/use-ime-guard';
import { ChoiceField } from './ChoiceField';
import {ErrorMotion} from './ErrorMotion';
import {FlowMotion} from './FlowMotion';

/**
 * Shared form primitives (extracted in P9 from P8's `settings/settings-ui.tsx`).
 *
 * Two features now build real forms — the settings centre's thirteen sections and the
 * management drawer's four — and a third copy of these controls would have drifted the same
 * way the legacy renderer's did. The names are feature-neutral for the same reason: a
 * management-only control must not be called `SettingsNote`.
 *
 * Presentation only: no IPC, no rules, no draft access. The class strings are the same
 * vocabulary the P3–P8 panels use (`--control-height`, `--font-meta-size`, `--overlay-hover`,
 * `focus-visible:outline-focus-ring`).
 *
 * Three accessibility rules are structural, not conventional:
 *
 *  - every control has a visible label bound to it (`<label>` wrapping or `htmlFor`),
 *    so a screen reader announces the field, not just the value;
 *  - a field-level problem renders next to the control with a warning glyph plus the
 *    backend-shaped message (never colour alone);
 *  - a read-only/derived value is marked with a 「只读」 chip, because several
 *    sections report state the backend owns and must not look editable.
 */

export const formInputClass =
  'h-[var(--control-height)] min-w-0 w-full rounded-control border-[0.5px] border-line-default bg-surface-base px-3 text-ink-primary transition-colors enabled:hover:border-line-strong disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring';
export const formSelectClass = formInputClass;
export const formTextAreaClass =
  'w-full min-w-0 min-h-[72px] resize-y rounded-control border-[0.5px] border-line-default bg-surface-base px-2 py-1 font-mono text-[length:var(--font-code-size)] text-ink-primary disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring';
export const formSecondaryButtonClass =
  'inline-flex min-h-[var(--control-height-compact)] shrink-0 items-center justify-center gap-2 rounded-control border-[0.5px] border-line-default px-2 text-ink-muted text-[length:var(--font-meta-size)] enabled:hover:text-ink-primary enabled:hover:bg-[var(--overlay-hover)] enabled:active:bg-[var(--overlay-active)] ui-press disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring';
/**
 * 与输入框同高的按钮（P10）。
 *
 * 设置页里「拉取模型」「测试连通」这类按钮总是和 `formInputClass` 的输入框并排出现。
 * 用紧凑高度（28px）再配 `items-end`，底边齐了但顶边差 4px，一行的两条基线看起来就是歪的；
 * 高度不一致也让 hover 区域与输入框不是同一条水平带。所以凡是与输入框同排的动作按钮用这个。
 */
export const formButtonClass =
  'inline-flex min-h-[var(--control-height)] shrink-0 items-center justify-center gap-2 rounded-control border-[0.5px] border-line-default px-3 text-ink-muted text-[length:var(--font-meta-size)] enabled:hover:text-ink-primary enabled:hover:bg-[var(--overlay-hover)] enabled:active:bg-[var(--overlay-active)] ui-press disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring';
/** 与输入框同高的主按钮（保存/确认）。 */
export const formPrimaryButtonClass =
  'inline-flex min-h-[var(--control-height)] shrink-0 items-center justify-center gap-2 rounded-control border-[0.5px] border-transparent bg-[var(--fill-strong)] px-3 font-medium text-[var(--fill-strong-text)] text-[length:var(--font-meta-size)] enabled:hover:bg-[var(--fill-strong-hover)] enabled:active:opacity-90 ui-press disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring';

export type ActionButtonProps = ComponentPropsWithRef<'button'> & {
  /** Unstyled retains caller geometry and focus classes; other variants supply them. */
  variant?: 'primary' | 'secondary' | 'compact' | 'unstyled';
  loading?: boolean;
  loadingLabel?: ReactNode;
  leadingIcon?: ComponentPropsWithRef<typeof DesktopIcon>['glyph'];
};

const actionButtonClasses = {
  primary: formPrimaryButtonClass,
  secondary: formButtonClass,
  compact: formSecondaryButtonClass,
  unstyled: 'ui-press'
};

/** Controlled presentation only: the caller owns pending state and command guards. */
export function ActionButton({
  variant = 'secondary',
  loading = false,
  loadingLabel,
  leadingIcon,
  disabled = false,
  type = 'button',
  className,
  children,
  'aria-busy': ariaBusy,
  ...buttonProps
}: ActionButtonProps): React.JSX.Element {
  // Size text actions from both labels without duplicating live children,
  // accessible names or focusable content. Custom layouts own their geometry.
  const stable = typeof children === 'string' && typeof loadingLabel === 'string' && loadingLabel !== '';
  const content = <>
    {leadingIcon ? <IconTransition identity={loading ? 'busy' : 'idle'}>
      <DesktopIcon glyph={loading ? Loader : leadingIcon} className={loading ? 'motion-safe:animate-spin' : undefined} />
    </IconTransition> : loading ? <DesktopIcon glyph={Loader} className="shrink-0 motion-safe:animate-spin" /> : null}
    {loading ? loadingLabel ?? children : children}
  </>;
  return (
    <button
      {...buttonProps}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || ariaBusy}
      className={`${actionButtonClasses[variant]}${className ? ` ${className}` : ''}`}
    >
      {stable ? <span className="ui-action-label">
        <span aria-hidden="true" data-reserve={loading ? children : loadingLabel} data-icon-slot={!loading || !!leadingIcon} />
        <span>{content}</span>
      </span> : content}
    </button>
  );
}

export function FormSection({
  title,
  readOnly = false,
  children,
  testId
}: {
  title: string;
  readOnly?: boolean;
  children: ReactNode;
  testId: string;
}): React.JSX.Element {
  return (
    <section className="form-section flex flex-col gap-4" data-testid={testId}>
      <header className="flex flex-wrap items-baseline gap-2 border-b-[0.5px] border-line-default pb-2.5">
        <h3 className="font-medium text-ink-primary text-[length:var(--font-h3-size)]">{title}</h3>
        {readOnly ? (
          <span className="rounded-control border-[0.5px] border-line-default px-1.5 text-ink-muted text-[length:var(--font-meta-size)]">
            只读
          </span>
        ) : null}
      </header>
      {children}
    </section>
  );
}

export function Field({
  label,
  issue,
  children,
  testId,
  inline = false
}: {
  label: string;
  issue?: string | null;
  children: ReactNode;
  testId?: string;
  inline?: boolean;
}): React.JSX.Element {
  return (
    <FlowMotion change={issue ?? null}><div className={inline ? 'flex min-w-0 flex-wrap items-center gap-2' : 'flex min-w-0 flex-col gap-1.5'} data-testid={testId}>
      <span className="text-ink-muted text-[length:var(--font-meta-size)]">{label}</span>
      <div className={inline ? 'flex min-w-0 flex-1 items-center gap-2' : 'flex min-w-0 flex-col gap-1'}>
        {children}
      </div>
      {issue === undefined || issue === null ? null : (
        <span className="flex items-start gap-1 text-[var(--st-warn)] text-[length:var(--font-micro-size)]" role="alert">
          <ErrorMotion inline errorId={issue} contentClassName="flex min-w-0 items-start gap-1">
            <DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" />
            <span className="min-w-0">{issue}</span>
          </ErrorMotion>
        </span>
      )}
    </div></FlowMotion>
  );
}

function fieldDescriptionIds(id: string, description?: string, issue?: string | null, readOnly = false): string | undefined {
  return [description === undefined ? '' : `${id}-description`, issue === undefined || issue === null ? '' : `${id}-issue`,
    readOnly ? `${id}-readonly` : ''].filter(Boolean).join(' ') || undefined;
}

function FieldLabel({id, label, readOnly = false}: {id: string; label: string; readOnly?: boolean}): React.JSX.Element {
  return <span className="flex min-w-0 flex-wrap items-baseline gap-2">
    <span id={`${id}-label`} className="text-ink-muted text-[length:var(--font-meta-size)]">{label}</span>
    {readOnly ? <span id={`${id}-readonly`} className="rounded-control border-[0.5px] border-line-default px-1.5 text-ink-muted text-[length:var(--font-meta-size)]">只读</span> : null}
  </span>;
}

function FieldFeedback({id, description, issue}: {id: string; description?: string; issue?: string | null}): React.JSX.Element {
  return <FlowMotion change={issue ?? null} includeParent>
    {description === undefined ? null : <span id={`${id}-description`} className="text-ink-muted text-[length:var(--font-meta-size)]">{description}</span>}
    {issue === undefined || issue === null ? null : (
      <span id={`${id}-issue`} className="flex items-start gap-1 text-[var(--st-warn)] text-[length:var(--font-micro-size)]" role="alert">
        <ErrorMotion inline errorId={issue} contentClassName="flex min-w-0 items-start gap-1">
          <DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" /><span className="min-w-0">{issue}</span>
        </ErrorMotion>
      </span>
    )}
  </FlowMotion>;
}

export function TextField({
  label,
  value,
  onChange,
  disabled = false,
  readOnly = false,
  placeholder,
  issue,
  testId,
  description,
  inputMode,
  type = 'text'
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  issue?: string | null;
  testId: string;
  description?: string;
  inputMode?: InputHTMLAttributes<HTMLInputElement>['inputMode'];
  type?: 'text' | 'password';
}): React.JSX.Element {
  const id = useId();
  const hasIssue = issue !== undefined && issue !== null;
  return (
    <label className="flex min-w-0 flex-col gap-1.5" data-testid={`${testId}-field`}>
      <FieldLabel id={id} label={label} readOnly={readOnly} />
      <input
        id={id}
        type={type}
        inputMode={inputMode}
        aria-labelledby={`${id}-label`}
        aria-invalid={hasIssue || undefined}
        aria-describedby={fieldDescriptionIds(id, description, issue, readOnly)}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        data-testid={testId}
        className={formInputClass}
      />
      <FieldFeedback id={id} description={description} issue={issue} />
    </label>
  );
}

/**
 * A number field backed by local text.
 *
 * Keeping the raw text lets the user clear a field and retype without the draft
 * flipping through `NaN` on every keystroke; the parsed value is committed on blur or
 * Enter. `allowEmpty` maps an empty field to `undefined` (an optional provider option)
 * or `null` (a nullable setting).
 */
export function NumberField({
  label,
  value,
  onChange,
  disabled = false,
  readOnly = false,
  min,
  max,
  step = 1,
  allowEmpty = false,
  emptyValue = undefined,
  issue,
  description,
  testId
}: {
  label: string;
  value: number | null | undefined;
  onChange: (next: number | null | undefined) => void;
  disabled?: boolean;
  readOnly?: boolean;
  min?: number;
  max?: number;
  step?: number;
  allowEmpty?: boolean;
  emptyValue?: null | undefined;
  issue?: string | null;
  description?: string;
  testId: string;
}): React.JSX.Element {
  const id = useId();
  const ime = useImeGuard();
  const hasIssue = issue !== undefined && issue !== null;
  const [text, setText] = useState(() => (value === null || value === undefined ? '' : String(value)));
  useEffect(() => {
    setText(value === null || value === undefined ? '' : String(value));
  }, [value]);

  const commit = (input: HTMLInputElement): void => {
    if (disabled || readOnly || input.matches(':disabled')) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      if (allowEmpty) {
        onChange(emptyValue);
      } else {
        setText(value === null || value === undefined ? '' : String(value));
      }
      return;
    }
    const parsed = Number.parseFloat(trimmed);
    if (!Number.isFinite(parsed)) {
      setText(value === null || value === undefined ? '' : String(value));
      return;
    }
    onChange(parsed);
  };

  return (
    <label className="flex min-w-0 flex-col gap-1.5" data-testid={`${testId}-field`}>
      <FieldLabel id={id} label={label} readOnly={readOnly} />
      <input
        id={id}
        type="number"
        inputMode="decimal"
        aria-labelledby={`${id}-label`}
        aria-invalid={hasIssue || undefined}
        aria-describedby={fieldDescriptionIds(id, description, issue, readOnly)}
        value={text}
        disabled={disabled}
        readOnly={readOnly}
        min={min}
        max={max}
        step={step}
        onChange={(event) => setText(event.target.value)}
        onBlur={(event) => commit(event.currentTarget)}
        onCompositionStart={ime.onCompositionStart}
        onCompositionEnd={ime.onCompositionEnd}
        onKeyDown={(event) => {
          if (!ime.shouldIgnoreKeyDown(event) && event.key === 'Enter') {
            commit(event.currentTarget);
          }
        }}
        data-testid={testId}
        className={formInputClass}
      />
      <FieldFeedback id={id} description={description} issue={issue} />
    </label>
  );
}

export function CheckboxField({
  label,
  checked,
  onChange,
  disabled = false,
  description,
  testId
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  description?: string;
  testId: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <label className="flex min-h-6 min-w-0 items-start gap-2 py-0.5" data-testid={`${testId}-field`}>
      <input
        id={id}
        type="checkbox"
        aria-labelledby={`${id}-label`}
        aria-describedby={fieldDescriptionIds(id, description)}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        data-testid={testId}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-[3px] border-[0.5px] border-line-default accent-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
      />
      <span className="min-w-0">
        <span id={`${id}-label`} className="block text-ink-primary text-[length:var(--font-meta-size)]">{label}</span>
        {description === undefined ? null : (
          <span id={`${id}-description`} className="block text-ink-muted text-[length:var(--font-meta-size)]">{description}</span>
        )}
      </span>
    </label>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  description,
  issue,
  testId
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  disabled?: boolean;
  description?: string;
  issue?: string | null;
  testId: string;
}): React.JSX.Element {
  const id = useId();
  const hasIssue = issue !== undefined && issue !== null;
  return (
    <label className="flex min-w-0 flex-col gap-1.5" data-testid={`${testId}-field`}>
      <FieldLabel id={id} label={label} />
      <ChoiceField
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={fieldDescriptionIds(id, description, issue)}
        aria-invalid={hasIssue || undefined}
        value={value}
        disabled={disabled}
        onChange={(next) => onChange(next as T)}
        data-testid={testId}
        className={formSelectClass}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </ChoiceField>
      <FieldFeedback id={id} description={description} issue={issue} />
    </label>
  );
}

/** A statement of fact from the backend (or of a deliberate absence). Not editable. */
export function FormNote({
  children,
  tone = 'default',
  testId
}: {
  children: ReactNode;
  tone?: 'default' | 'warn';
  testId?: string;
}): React.JSX.Element {
  return (
    <p
      className={
        tone === 'warn'
          ? 'flex items-start gap-1.5 text-[var(--st-warn)] text-[length:var(--font-meta-size)]'
          : 'flex items-start gap-1.5 text-ink-muted text-[length:var(--font-meta-size)]'
      }
      data-testid={testId}
      role={tone === 'warn' ? 'note' : undefined}
    >
      {tone === 'warn' ? (
        <DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" />
      ) : (
        <DesktopIcon glyph={InfoCircle} className="ui-icon-first-line" />
      )}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function KeyValueRow({ label, value, testId }: { label: string; value: string; testId?: string }): React.JSX.Element {
  return (
    <div className="flex gap-2 text-[length:var(--font-micro-size)]" data-testid={testId}>
      <dt className="w-[110px] shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 flex-1 break-words font-mono text-ink-muted">{value}</dd>
    </div>
  );
}
