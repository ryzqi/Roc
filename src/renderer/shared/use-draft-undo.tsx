import {useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {DialogPopoverRoot} from '../shell/dialog-popover-root';
import {restoreDraftRemoval} from './draft-undo';
import {ActionButton} from './form-ui';
import {FeedbackMotion,ActionStatus} from './action-status';
import {getMotionTransition} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';
import './draft-undo.css';

type Receipt = {owner: string; label: string; undo: () => void | Promise<void>; anchor: HTMLElement | null; surface: HTMLElement | null; isMounted: () => boolean};
let receipt: Receipt | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
const snapshot = (): Receipt | null => receipt;
function dismiss(restoreFromAction = false): void {
  const closing = receipt;
  const restoreFocus = restoreFromAction || closing?.surface?.contains(document.activeElement);
  clearTimeout(timer); receipt = null; listeners.forEach(listener => listener());
  if (closing && restoreFocus) requestAnimationFrame(() => {
    // A newer receipt or an intentional focus move owns focus now.
    if (receipt !== null || !closing.isMounted() || !closing.anchor?.isConnected ||
      (document.activeElement !== document.body && !closing.surface?.contains(document.activeElement))) return;
    closing.anchor.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')?.focus();
  });
}

/** A receipt is offered only after the real action succeeds; undo failures remain visible. */
export function useUndoAction(disabled = false): {
  offer: (label: string, undo: () => void | Promise<void>) => void;
  notice: ReactNode;
} {
  const dialogRoot = useContext(DialogPopoverRoot);
  const owner = useId(), mounted = useRef(true), locked = useRef(false);
  const reduced = useEffectiveReducedMotion();
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const active = useSyncExternalStore(subscribe, snapshot, snapshot);
  const current = active?.owner === owner ? active : null;
  const [retained, setRetained] = useState<Receipt | null>(null);
  const shown = current ?? retained;
  useEffect(() => {
    if (active !== null && active.owner !== owner) {setRetained(null); return;}
    if (current !== null) {setRetained(current); return;}
    if (retained === null) return;
    const departing = retained;
    const exit = setTimeout(() => setRetained(previous => previous === departing ? null : previous),
      (getMotionTransition('feedback', reduced, 'exit').duration ?? 0) * 1000);
    return () => clearTimeout(exit);
  }, [active, owner, current, retained, reduced]);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false; if (receipt?.owner === owner) dismiss();};}, [owner]);
  const offer = (label: string, undo: () => void | Promise<void>): void => {
    if (!mounted.current) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    clearTimeout(timer); setError(null);
    const offered: Receipt = {owner, label, undo, anchor: focused?.closest<HTMLElement>('form, fieldset, section') ?? null,
      surface: null, isMounted: () => mounted.current};
    receipt = offered;
    listeners.forEach(listener => listener());
    timer = setTimeout(() => {if (receipt === offered) dismiss();}, 6000);
  };
  const notice = shown === null || (active !== null && active.owner !== owner) ? null : createPortal(<div
    ref={element => {shown.surface = element;}} role={current === null ? undefined : 'status'} data-testid="draft-undo-toast"
    inert={current === null} aria-hidden={current === null || undefined} data-open={current !== null}
    data-motion-reduced={reduced || undefined} className="ui-draft-undo">
    <span>{shown.label}</span>
    <ActionButton variant="compact" loading={pending} loadingLabel="正在撤销…" className="ui-press"
      data-testid="draft-undo" disabled={disabled || current === null} onClick={() => {
        const current = receipt;
        if (current !== shown || current.owner !== owner || disabled || locked.current || current.anchor?.closest('fieldset:disabled')) return;
        const restoreFocus = current.surface?.contains(document.activeElement) ?? false;
        locked.current = true; setPending(true); setError(null); clearTimeout(timer);
        void Promise.resolve().then(current.undo).then(() => {
          if (receipt === current) dismiss(restoreFocus);
        }).catch((cause: unknown) => {
          if (mounted.current && receipt === current) setError(cause instanceof Error ? cause.message : '撤销失败，请重试');
        }).finally(() => {locked.current = false; if (mounted.current) setPending(false);});
      }}>撤销</ActionButton>
    <FeedbackMotion>{error === null ? null : <ActionStatus state="error" className="text-status-danger-ink">{error}</ActionStatus>}</FeedbackMotion>
  </div>, dialogRoot?.current ?? document.body);
  return {offer, notice};
}

/** One window-local, six-second undo slot; restore only removed data, preserving later edits. */
export function useDraftUndo<T>(value: T, onChange: (next: T) => void, disabled = false): {
  remove: (next: T, label: string) => void;
  notice: ReactNode;
} {
  const latest = useRef({value, onChange, disabled});
  latest.current = {value, onChange, disabled};
  const undo = useUndoAction(disabled);
  const remove = (next: T, label: string): void => {
    if (latest.current.disabled) return;
    const before = latest.current.value;
    // Capture the action's focus context before its row disappears.
    undo.offer(label, () => {
      if (latest.current.disabled) throw new Error('当前无法修改，请恢复编辑后再撤销');
      latest.current.onChange(restoreDraftRemoval(latest.current.value, before, next));
    });
    latest.current.onChange(next);
  };
  return {remove, notice: undo.notice};
}
