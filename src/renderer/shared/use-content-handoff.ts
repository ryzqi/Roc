import {useCallback, useId, useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {flushSync} from 'react-dom';
import {useEffectiveReducedMotion} from './motion-preference';
import './content-handoff.css';

type NativeTransition = {ready: Promise<void>; finished: Promise<void>; skipTransition: () => void};
type TransitionDocument = Document & {startViewTransition?: (update: () => void) => NativeTransition};
type ActiveTransition = {cancel: () => void};
let activeTransition: ActiveTransition | null = null;

/** Prepare code while the current editor stays live; capture only a synchronous commit.
 * Browser-owned old pixels have no controls, ids, effects or editor registrations. */
export function useContentHandoff({active, scopeKey, regionRef}: {
  active: boolean; scopeKey: string; regionRef: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const reduced = useEffectiveReducedMotion();
  const current = useRef({active, scopeKey, reduced});
  current.current = {active, scopeKey, reduced};
  const serial = useRef(0);
  const mounted = useRef(true);
  const ownTransition = useRef<ActiveTransition | null>(null);
  const [preparing, setPreparing] = useState(false);
  const cancel = useCallback((): void => {
    serial.current += 1;
    ownTransition.current?.cancel();
    ownTransition.current = null;
    setPreparing(false);
  }, []);
  useLayoutEffect(() => { cancel(); }, [active, scopeKey, cancel]);
  useLayoutEffect(() => {
    mounted.current = true;
    const visibility = (): void => { if (document.visibilityState === 'hidden') cancel(); };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      mounted.current = false;
      serial.current += 1;
      ownTransition.current?.cancel();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [cancel]);
  // Changing preference ends current visual work; it must not replay the handoff.
  useLayoutEffect(() => { ownTransition.current?.cancel(); }, [reduced]);

  const run = useCallback((change: () => void, options: {
    prepare?: () => Promise<void>; canCommit?: () => boolean;
  } = {}): void => {
    if (!mounted.current) return;
    cancel();
    const request = serial.current;
    const scope = current.current.scopeKey;
    const valid = (): boolean => mounted.current && serial.current === request && current.current.active &&
      document.visibilityState !== 'hidden' &&
      current.current.scopeKey === scope && (options.canCommit?.() ?? true);
    const commit = (animate: boolean): void => {
      if (!valid()) return;
      setPreparing(false);
      const documentWithTransition = document as TransitionDocument;
      const region = regionRef.current;
      if (!animate || region === null || region.getClientRects().length === 0 ||
        document.visibilityState === 'hidden' || typeof documentWithTransition.startViewTransition !== 'function') {
        flushSync(change);
        return;
      }
      activeTransition?.cancel();
      const root = document.documentElement;
      const rootName = root.style.viewTransitionName;
      const previousMode = root.getAttribute('data-content-handoff');
      const names = new Map<HTMLElement, string>();
      const name = `roc-content-${id.replace(/[^a-zA-Z0-9_-]/gu, '')}`;
      let transition: NativeTransition | undefined;
      let cancelled = false;
      let applied = false;
      let skip = false;
      let cleaned = false;
      const mark = (element: HTMLElement): void => {
        if (!names.has(element)) names.set(element, element.style.viewTransitionName);
        element.style.viewTransitionName = name;
      };
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        for (const [element, previous] of names) element.style.viewTransitionName = previous;
        if (activeTransition !== owner) return;
        root.style.viewTransitionName = rootName;
        if (previousMode === null) root.removeAttribute('data-content-handoff');
        else root.setAttribute('data-content-handoff', previousMode);
        activeTransition = null;
        if (ownTransition.current === owner) ownTransition.current = null;
      };
      const owner: ActiveTransition = {cancel: () => {
        cancelled = true;
        transition?.skipTransition();
        cleanup();
      }};
      activeTransition = owner;
      ownTransition.current = owner;
      root.style.viewTransitionName = 'none';
      root.setAttribute('data-content-handoff', current.current.reduced ? 'reduced' : 'normal');
      mark(region);
      try {
        transition = documentWithTransition.startViewTransition(() => {
          if (cancelled || !valid()) { skip = true; transition?.skipTransition(); return; }
          applied = true;
          flushSync(change);
          if (cancelled) { skip = true; transition?.skipTransition(); return; }
          const next = regionRef.current;
          if (next !== null) mark(next);
          // An unprepared nested boundary must never hold the window's paint lock.
          // Existing loading/error UI takes over immediately, with no async callback.
          const pending = next === null || Array.from(next.querySelectorAll('[data-lazy-pending]'))
            .some(marker => marker.parentElement?.closest('[hidden], [inert], [aria-hidden="true"]') == null);
          if (pending) { skip = true; transition?.skipTransition(); }
        });
        if (skip || cancelled) transition.skipTransition();
        void transition.ready.catch(() => {});
        void transition.finished.then(cleanup, cleanup);
      } catch {
        owner.cancel();
        if (!applied && valid()) flushSync(change);
      }
    };
    if (options.prepare === undefined) { commit(true); return; }
    setPreparing(true);
    void Promise.resolve().then(options.prepare).then(() => commit(true), () => commit(false)).finally(() => {
      if (mounted.current && serial.current === request) setPreparing(false);
    });
  }, [cancel, id, regionRef]);
  return {run, cancel, preparing};
}
