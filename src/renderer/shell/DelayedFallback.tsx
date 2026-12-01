import { useEffect, useState, type CSSProperties } from 'react';
import { ActionStatus } from '../shared/action-status';
import {motionDurationSeconds} from '../shared/motion';

/**
 * Deferred loading indicator.
 *
 * Shows nothing for the first 150ms so a fast chunk load does not flash a
 * placeholder, then renders a compact skeleton and status. Used by both the canvas view
 * host and the lazily loaded overlays.
 *
 * `role="status"` rather than `role="alert"`: waiting is not a problem.
 */

export type DelayedFallbackProps = {
  label?: string;
  delayMs?: number;
  testId?: string;
  motion?: 'wave' | 'lockstep';
};

const rows = ['w-1/3', 'w-full', 'w-2/3'];

export function DelayedFallback({
  label = '正在加载视图…',
  delayMs = motionDurationSeconds.fast * 1000,
  testId = 'view-loading',
  motion = 'lockstep'
}: DelayedFallbackProps): React.JSX.Element | null {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const handle = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(handle);
  }, [delayMs]);

  if (!visible) {
    return null;
  }

  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-4 p-6 text-ink-muted"
      data-testid={testId}
      data-hold={delayMs}
      role="status"
    >
      <div aria-hidden="true" data-motion={motion} className="ui-skeleton flex w-full max-w-xs flex-col gap-3">
        {rows.map((width, index) => (
          <div key={width} className={`h-3 rounded-chip ${width}`} style={{ '--skeleton-index': index } as CSSProperties} />
        ))}
      </div>
      <ActionStatus state="pending" announce={false} icon={null} className="text-[length:var(--font-meta-size)]">{label}</ActionStatus>
    </div>
  );
}
