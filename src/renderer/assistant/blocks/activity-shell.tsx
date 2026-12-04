import {DesktopIcon} from '../../shared/DesktopIcon';
import {DisclosureBody} from '../../shared/DisclosurePanel';
import {FlowMotion} from '../../shared/FlowMotion';
import {StatusBadge} from '../../shared/StatusBadge';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
 * A native `<details>` keeps the disclosure keyboard- and screen-reader-correct; the
 * rotation is driven by the controlled `open` prop (the blocks already own that
 * state through `useActivityBlockState`) rather than by a CSS `[open]` selector, so
 * the visual and the DOM cannot disagree.
 */

export type ActivityTone = 'neutral' | 'start' | 'progress' | 'end' | 'error';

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
  const latestOpen = useRef(open);
  latestOpen.current = open;
  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);

  return (
    <FlowMotion change={open}><details
      className="assistant-activity"
      data-density={visualDensity}
      data-testid={testId}
      data-tone={tone}
      aria-busy={busy || undefined}
      open={open}
      onToggle={(event) => {
        // Controlled commits also queue a native toggle. Only an external DOM
        // toggle (for example find-in-page) may change the logical state.
        if (event.currentTarget.open !== open) onToggle(event.currentTarget.open);
      }}
    >
      <summary
        className={[
          'flex cursor-default list-none items-center gap-2 [&::-webkit-details-marker]:hidden',
          visualDensity === 'quiet' ? 'px-2 py-1' : 'px-2 py-2'
        ].join(' ')}
        data-testid={`${testId}-summary`}
        aria-disabled={!expandable || undefined}
        onClick={(event) => {
          // Persist the user's choice before a fast scroll can virtualize this row.
          // Native toggle is queued later; summary still supplies keyboard activation.
          event.preventDefault();
          if (expandable) onToggle(!latestOpen.current);
        }}
      >
        <span data-testid={`${testId}-icon`} aria-hidden="true"
          className="inline-flex size-6 shrink-0 items-center justify-center">
          {busy ? <StatusBadge tone="processing" label={statusLabel ?? '正在执行'} compact/> :
            <DesktopIcon glyph={Icon} className={TONE_ICON[tone]} />}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-[length:var(--font-meta-size)]" title={title}>
          {title}
        </span>
        {meta === undefined ? null : (
          <span title={meta} className="max-w-[35%] truncate text-ink-muted tabular-nums text-[length:var(--font-micro-size)]">{meta}</span>
        )}
        {statusLabel === undefined ? null : (
          <span role={busy ? 'status' : undefined}
            className={`shrink-0 text-[length:var(--font-micro-size)] ${TONE_ICON[tone]}`}>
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
      <DisclosureBody open={open}>
        {open || hasOpened ? children : null}
      </DisclosureBody>
    </details></FlowMotion>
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
      className="min-w-0 px-3 py-3 text-[length:var(--font-meta-size)]"
      data-testid={testId}
    >
      {children}
    </div>
  );
}
