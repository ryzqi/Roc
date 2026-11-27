import {useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {restoreDraftRemoval} from './draft-undo';
import {ActionButton} from './form-ui';
import './draft-undo.css';

type Receipt = {owner: string; label: string; undo: () => void | Promise<void>; anchor: HTMLElement | null};
let receipt: Receipt | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
const snapshot = (): Receipt | null => receipt;
function dismiss(): void {
  clearTimeout(timer); receipt = null; listeners.forEach(listener => listener());
}

/** A receipt is offered only after the real action succeeds; undo failures remain visible. */
export function useUndoAction(disabled = false): {
  offer: (label: string, undo: () => void | Promise<void>) => void;
  notice: ReactNode;
} {
  const owner = useId(), mounted = useRef(true), locked = useRef(false);
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const active = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false; if (receipt?.owner === owner) dismiss();};}, [owner]);
  const offer = (label: string, undo: () => void | Promise<void>): void => {
    if (!mounted.current) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    clearTimeout(timer); setError(null);
    receipt = {owner, label, undo, anchor: focused?.closest<HTMLElement>('form, fieldset, section') ?? null};
    listeners.forEach(listener => listener());
    timer = setTimeout(dismiss, 6000);
  };
  const notice = active?.owner !== owner ? null : createPortal(<div role="status" data-testid="draft-undo-toast"
    className="ui-draft-undo">
    <span>{active.label}</span>
    <ActionButton variant="compact" loading={pending} loadingLabel="正在撤销…" className="ui-press"
      data-testid="draft-undo" disabled={disabled} onClick={() => {
        const current = receipt;
        if (current?.owner !== owner || disabled || locked.current || current.anchor?.closest('fieldset:disabled')) return;
        locked.current = true; setPending(true); setError(null); clearTimeout(timer);
        void Promise.resolve().then(current.undo).then(() => {
          if (receipt === current) dismiss();
          requestAnimationFrame(() => current.anchor?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')?.focus());
        }).catch((cause: unknown) => {
          if (mounted.current && receipt === current) setError(cause instanceof Error ? cause.message : '撤销失败，请重试');
        }).finally(() => {locked.current = false; if (mounted.current) setPending(false);});
      }}>撤销</ActionButton>
    {error === null ? null : <span role="alert" className="text-st-bad">{error}</span>}
  </div>, document.body);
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
