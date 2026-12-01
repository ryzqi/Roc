import {createContext, useContext, useLayoutEffect} from 'react';
import type {AppViewId} from './routes';

export const CanvasRetentionContext = createContext<(() => () => void) | null>(null);

export function usePreventCanvasEviction(protectedState: boolean): void {
  const protect = useContext(CanvasRetentionContext);
  useLayoutEffect(() => {
    if (protectedState) return protect?.();
  }, [protect, protectedState]);
}

export function createCanvasProtection() {
  const counts = new Map<AppViewId, number>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlySet<AppViewId> = new Set();
  const publish = (): void => {
    snapshot = new Set(counts.keys());
    for (const notify of listeners) notify();
  };
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {listeners.delete(notify);};
    },
    getSnapshot: () => snapshot,
    protect(host: AppViewId) {
      const count = counts.get(host) ?? 0;
      counts.set(host, count + 1);
      if (count === 0) publish();
      return () => {
        const remaining = counts.get(host)! - 1;
        if (remaining > 0) counts.set(host, remaining);
        else {counts.delete(host); publish();}
      };
    }
  };
}
