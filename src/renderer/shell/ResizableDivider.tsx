import {DesktopIcon} from '../shared/DesktopIcon';
import { useEffect, useRef, useState } from 'react';
import {Menu2} from 'reicon-react/icons/Menu2';

/** An 8px pointer target around a hairline. Escape restores the drag's exact baseline. */
export type ResizableDividerProps = {
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onReset?: () => void;
  onDragChange?: (dragging: boolean, cancelled?: boolean) => void;
  atLimit?: 'min' | 'max' | null;
  testId?: string;
  growToward?: 'start' | 'end';
};

export function ResizableDivider({
  ariaLabel, value, min, max, onResize, onReset, onDragChange, atLimit = null, testId, growToward = 'end'
}: ResizableDividerProps): React.JSX.Element {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const callbacks = useRef({ onResize, onDragChange });
  callbacks.current = { onResize, onDragChange };
  useEffect(() => () => cleanupRef.current?.(), []);

  const direction = growToward === 'start' ? -1 : 1;

  const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !event.isPrimary || cleanupRef.current !== null) return;
    event.preventDefault();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startWidth = value;
    const sessionCallbacks = callbacks.current;
    let pendingWidth = startWidth;
    let frame: number | null = null;
    target.focus();
    target.setPointerCapture(pointerId);
    setDragging(true);
    sessionCallbacks.onDragChange?.(true);

    const cleanup = (): void => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onEscape, true);
      target.removeEventListener('lostpointercapture', onCancel);
      cleanupRef.current = null;
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    };
    const finish = (cancelled: boolean): void => {
      const pending = frame !== null;
      cleanup();
      if (cancelled) sessionCallbacks.onResize(startWidth);
      else if (pending) sessionCallbacks.onResize(pendingWidth);
      sessionCallbacks.onDragChange?.(false, cancelled);
      setDragging(false);
    };
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      pendingWidth = startWidth + direction * (moveEvent.clientX - startX);
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          sessionCallbacks.onResize(pendingWidth);
        });
      }
    };
    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId === pointerId) finish(false);
    };
    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId === pointerId) finish(true);
    };
    const onEscape = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finish(true);
    };
    cleanupRef.current = () => finish(true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onEscape, true);
    target.addEventListener('lostpointercapture', onCancel);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (dragging) return;
    if (event.key === 'Home' && onReset !== undefined) {
      event.preventDefault();
      onReset();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.shiftKey ? 32 : 8;
      onResize(value + direction * (event.key === 'ArrowLeft' ? -step : step));
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={`${Math.round(value)} 像素`}
      title="拖动调整宽度，Escape 撤销；方向键微调，Home 重置"
      tabIndex={0}
      data-testid={testId}
      data-dragging={dragging}
      onPointerDown={startDrag}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onReset?.();
      }}
      onKeyDown={onKeyDown}
      className="group relative z-30 -mx-1 flex w-2 shrink-0 cursor-col-resize touch-none items-center justify-center select-none"
    >
      <div
        className={
          dragging
            ? 'h-full w-[0.5px] bg-accent-primary transition-colors ui-motion-fast'
            : 'h-full w-[0.5px] bg-line transition-colors ui-motion-fast group-hover:bg-line-strong'
        }
      />
      <div
        className={
          dragging
            ? 'pointer-events-none absolute top-1/2 flex h-6 w-3.5 -translate-y-1/2 scale-105 items-center justify-center rounded-control border-[0.5px] border-line-default bg-[var(--surface-card-hover)] opacity-100 transition-[opacity,transform] ui-motion-fast'
            : 'pointer-events-none absolute top-1/2 flex h-6 w-3.5 -translate-y-1/2 scale-100 items-center justify-center rounded-control border-[0.5px] border-line-default bg-surface-raised opacity-0 transition-[opacity,transform] ui-motion-fast group-hover:opacity-100'
        }
      >
        <DesktopIcon glyph={Menu2} className="text-ink-muted" />
      </div>
      {atLimit === null ? null : (
        <span className="sr-only" aria-live="polite">
          {atLimit === 'min' ? '已达到最小宽度' : '已达到最大宽度'}
        </span>
      )}
    </div>
  );
}
