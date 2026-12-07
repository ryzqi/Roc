import {DesktopIcon} from '../shared/DesktopIcon';
import {Forbidden} from 'reicon-react/icons/Forbidden';
import {RotateLeft} from 'reicon-react/icons/RotateLeft';
import {X} from 'reicon-react/icons/X';
import type { AppError } from '../app/errors';
import { ActionStatus } from '../shared/action-status';
import { ActionButton } from '../shared/form-ui';

/**
 * Page-level and blocked-level error surfaces.
 *
 * `page` renders a dismissible `role="alert"` bar; `blocked` renders an in-canvas
 * explanation with a recovery affordance, because a refusal is an expected
 * outcome that should say how to proceed rather than read as a crash.
 *
 * `startup` and `field` are rendered by their own owners
 * (`shell/StartupSurface.tsx` and each form) — this component rejects them at
 * the type level so the five levels cannot drift.
 */

export type ErrorBarProps = {
  error: Extract<AppError, { level: 'page' | 'blocked' }>;
  onDismiss?: () => void;
};

export function ErrorBar({ error, onDismiss }: ErrorBarProps): React.JSX.Element {
  const blocked = error.level === 'blocked';

  return (
    <div
      role={blocked ? 'note' : 'alert'}
      data-testid={blocked ? 'error-blocked' : 'error-page'}
      data-level={error.level}
      className="flex items-start gap-2 rounded-card border-[0.5px] px-3 py-2"
      style={{
        borderColor: blocked ? 'var(--st-warn-line)' : 'var(--st-bad-line)',
        background: 'var(--surface-raised)'
      }}
    >
      <div className="min-w-0 flex-1">
        <ActionStatus state="error" announce={false} className="text-ink-primary"
          icon={blocked ? <DesktopIcon glyph={Forbidden} className="ui-icon-first-line text-[var(--st-warn)]" /> : undefined}>
          {error.message}
        </ActionStatus>
        {error.code === undefined || error.code === null ? null : (
          <p className="font-mono text-ink-muted text-[length:var(--font-micro-size)]">{error.code}</p>
        )}
        <div className="mt-1 flex items-center gap-2">
          {error.retry === undefined ? null : (
            <ActionButton
              variant="compact"
              onClick={error.retry}
            >
              <DesktopIcon glyph={RotateLeft} />
              重试
            </ActionButton>
          )}
          {error.actionLabel === undefined ? null : (
            <span className="text-ink-muted text-[length:var(--font-meta-size)]">{error.actionLabel}</span>
          )}
        </div>
      </div>
      {onDismiss === undefined ? null : (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭错误提示"
          className="rounded-control p-1 text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)]"
        >
          <DesktopIcon glyph={X} />
        </button>
      )}
    </div>
  );
}
