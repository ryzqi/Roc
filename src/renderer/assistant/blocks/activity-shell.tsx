import {DesktopIcon} from '../../shared/DesktopIcon';
import {DisclosureBody} from '../../shared/DisclosurePanel';
import {StatusBadge} from '../../shared/StatusBadge';
import { useEffect, useState, type ReactNode } from 'react';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import type {IconComponent} from 'reicon-react/createIcon';

/**
 * Shared shell for the collapsed "activity" blocks (T4.4): tool calls, hooks,
 * subagent cards, guardrails, context compaction, reasoning.
 *
 * The legacy shell had one `ActivityBlockShell` that took a whole `header` node, so
 * every block re-implemented its own icon + label + badge + chevron markup (and they
 * drifted: some had a status pill, some did not). This version owns that row once —
 * icon, title, optional meta, optional status pill, chevron — and the blocks only
 * supply their own body. It also means the states are consistent by construction:
 *
 *   - the pill's colours come from the `--tool-st-*` token group P0 reserved for
 *     exactly these five states, so light/dark follow automatically;
 *   - the state is **never signalled by colour alone**: the pill always carries a
 *     label ("执行中" / "成功" / "错误"…) and the icon differs per state (AGENTS.md).
 *
 * Geometry comes from the two block types (thought bar `px-3 py-2`,
 * tool row `px-3 py-2`, body `px-3 py-2.5`, 13px icon, 13px chevron,
 * `rounded-xl` frame). The block has **no vertical margin of its own**: the
 * transcript's `gap-3` owns the spacing between blocks — carrying both would double it.
 *
 * A native `<details>` keeps the disclosure keyboard- and screen-reader-correct; the
 * rotation is driven by the controlled `open` prop (the blocks already own that
 * state through `useActivityBlockState`) rather than by a CSS `[open]` selector, so
 * the visual and the DOM cannot disagree.
 */

export type ActivityTone = 'neutral' | 'start' | 'progress' | 'end' | 'error';

const TONE_PILL: Record<ActivityTone, string> = {
  neutral: 'bg-[var(--overlay-hover)] text-ink-muted',
  start: 'bg-[var(--tool-st-start-bg)] text-[var(--tool-st-start-text)]',
  progress: 'bg-[var(--tool-st-progress-bg)] text-[var(--tool-st-progress-text)]',
  end: 'bg-[var(--tool-st-end-bg)] text-[var(--tool-st-end-text)]',
  error: 'bg-[var(--tool-st-error-bg)] text-[var(--tool-st-error-text)]'
};

const TONE_ICON: Record<ActivityTone, string> = {
  neutral: 'text-ink-muted',
  start: 'text-[var(--tool-st-start-text)]',
  progress: 'text-[var(--tool-st-progress-text)]',
  end: 'text-[var(--tool-st-end-text)]',
  error: 'text-[var(--tool-st-error-text)]'
};

export type ActivityBlockShellProps = {
  testId: string;
  icon: IconComponent;
  title: string;
  /** Status word shown in the pill; omit for blocks with no state. */
  statusLabel?: string;
  /** Secondary text (duration, handler id, tool count…) shown after the title. */
  meta?: string;
  tone?: ActivityTone;
  /** Current runtime activity; a historical progress tone alone is not busy. */
  busy?: boolean;
  visualDensity?: 'standard' | 'quiet';
  open: boolean;
  onToggle: (open: boolean) => void;
  /** The block has no body at all: no chevron, nothing to open. */
  expandable?: boolean;
  children?: ReactNode;
};

export function ActivityBlockShell({
  testId,
  icon: Icon,
  title,
  statusLabel,
  meta,
  tone = 'neutral',
  busy = false,
  visualDensity = 'standard',
  open,
  onToggle,
  expandable = true,
  children
}: ActivityBlockShellProps): React.JSX.Element {
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);

  return (
    <details
      className={
        visualDensity === 'quiet'
          ? 'rounded-control border-[0.5px] border-transparent bg-transparent hover:bg-[var(--overlay-hover)]'
          : 'rounded-card border-[0.5px] border-line-default bg-surface-raised'
      }
      data-testid={testId}
      data-tone={tone}
      aria-busy={busy || undefined}
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary
        className={[
          'flex cursor-default list-none items-center gap-2 [&::-webkit-details-marker]:hidden',
          visualDensity === 'quiet' ? 'px-2 py-1.5' : 'px-3 py-2'
        ].join(' ')}
        data-testid={`${testId}-summary`}
        aria-disabled={!expandable || undefined}
        onClick={(event) => {
          // Persist the user's choice before a fast scroll can virtualize this row.
          // Native toggle is queued later; summary still supplies keyboard activation.
          event.preventDefault();
          if (expandable) onToggle(!open);
        }}
      >
        <span data-testid={`${testId}-icon`} aria-hidden="true"
          className="inline-flex size-[13px] shrink-0 items-center justify-center">
          {busy ? <StatusBadge tone="processing" label={statusLabel ?? '正在执行'} compact/> :
            <DesktopIcon glyph={Icon} className={TONE_ICON[tone]} />}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--font-meta-size)]" title={title}>
          {title}
        </span>
        {meta === undefined ? null : (
          <span title={meta} className="max-w-[35%] truncate text-ink-muted tabular-nums text-[length:var(--font-micro-size)]">{meta}</span>
        )}
        {statusLabel === undefined ? null : (
          <span role={busy ? 'status' : undefined}
            className={`shrink-0 rounded-chip px-1.5 py-0.5 text-[length:var(--font-micro-size)] ${TONE_PILL[tone]}`}>
            {statusLabel}
          </span>
        )}
        {expandable ? (
          <DesktopIcon glyph={ChevronDown}
            className={
              open
                ? 'shrink-0 rotate-180 text-ink-muted'
                : 'shrink-0 text-ink-muted'
            }
          />
        ) : null}
      </summary>
      {/* Virtual transcript rows change height once; arrow and body switch together. */}
      <DisclosureBody open={open} immediate>
        {open || hasOpened ? children : null}
      </DisclosureBody>
    </details>
  );
}

/** Body wrapper: one place decides the indentation and the scroll behaviour. */
export function ActivityBlockBody({
  children,
  testId
}: {
  children: ReactNode;
  testId?: string;
}): React.JSX.Element {
  return (
    <div
      className="min-w-0 border-t-[0.5px] border-line-subtle px-3 py-2.5 text-[length:var(--font-meta-size)]"
      data-testid={testId}
    >
      {children}
    </div>
  );
}
