import {useCallback, useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {flushSync} from 'react-dom';
import {motionDurationSeconds} from './motion';
import {motionMilliseconds} from './motion-input';
import {useEffectiveReducedMotion} from './motion-preference';
import {claimViewTransitionScope} from './view-transition-scope';
import './content-handoff.css';

type NativeTransition = {ready: Promise<void>; finished: Promise<void>; skipTransition: () => void};
type TransitionElement = HTMLElement & {startViewTransition?: (update: () => void) => NativeTransition};
type Direction = 'left' | 'right' | 'up' | 'down';
type Presentation = {opacity: string; transform: string};
type ActiveTransition = {
  region: HTMLElement;
  cancel: () => void;
  cancelUncommitted: () => void;
  stopVisuals: () => void;
  presentation: () => Presentation | null;
  retarget: (change: () => void, direction: Direction, duration: number) => boolean;
};

export function contentHandoffDirection(from: number, to: number, axis: 'horizontal' | 'vertical' = 'horizontal'): Direction {
  return axis === 'vertical' ? (to < from ? 'up' : 'down') : (to < from ? 'left' : 'right');
}

/** Prepare code while the current editor stays live; capture only a synchronous commit.
 * The browser owns old pixels, while the stable local region retains its real controls. */
export function useContentHandoff({active, scopeKey, regionRef}: {
  active: boolean; scopeKey: string; regionRef: RefObject<HTMLElement | null>;
}) {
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
    setPreparing(false);
  }, []);
  useLayoutEffect(() => { cancel(); }, [active, scopeKey, cancel]);
  useLayoutEffect(() => {
    mounted.current = true;
    const visibility = (): void => { if (document.visibilityState === 'hidden') cancel(); };
    // Window sizing and actual scrolling are direct manipulation, never a handoff.
    const stopVisuals = (): void => { ownTransition.current?.stopVisuals(); };
    const scroll = (event: Event): void => {
      const region = ownTransition.current?.region;
      const target = event.target;
      if (region && target instanceof Node && (target.contains(region) || region.contains(target))) stopVisuals();
    };
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('scroll', scroll, {capture: true, passive: true});
    window.addEventListener('resize', stopVisuals, {passive: true});
    return () => {
      mounted.current = false;
      serial.current += 1;
      ownTransition.current?.cancel();
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', stopVisuals);
    };
  }, [cancel, regionRef, active]);
  // A live preference change removes movement immediately, without replaying state.
  useLayoutEffect(() => { ownTransition.current?.stopVisuals(); }, [reduced]);

  const run = useCallback((change: () => void, options: {
    prepare?: () => Promise<void>; canCommit?: () => boolean; direction?: Direction;
  } = {}): void => {
    if (!mounted.current) return;
    const request = ++serial.current;
    // A superseded capture must not hold rendering while a new module prepares.
    // Keep an already committed snapshot alive until its replacement is ready.
    ownTransition.current?.cancelUncommitted();
    const scope = current.current.scopeKey;
    const direction = options.direction ?? 'right';
    const duration = motionMilliseconds(motionDurationSeconds.content);
    const valid = (): boolean => mounted.current && serial.current === request && current.current.active &&
      document.visibilityState !== 'hidden' && current.current.scopeKey === scope && (options.canCommit?.() ?? true);
    const commit = (animate: boolean): void => {
      if (!valid()) return;
      setPreparing(false);
      const region = regionRef.current as TransitionElement | null;
      if (!animate || region === null || region.getClientRects().length === 0 ||
        typeof region.startViewTransition !== 'function') {
        ownTransition.current?.cancel();
        flushSync(change);
        return;
      }
      const previous = ownTransition.current;
      // Before incoming pixels appear, keep the outgoing snapshot and replace only
      // its still-hidden live destination. A fast third choice never flashes the second.
      if (previous?.region === region && previous.retarget(change, direction, duration)) return;
      const from = previous?.region === region ? previous.presentation() : null;
      previous?.cancel();
      const releaseScope = claimViewTransitionScope(region, () => {owner.stopVisuals(); apply();});
      if (!valid() || regionRef.current !== region || !region.isConnected) {releaseScope(); return;}
      const previousMode = region.getAttribute('data-content-handoff');
      const properties = ['--content-handoff-duration', '--content-handoff-x', '--content-handoff-y',
        '--content-handoff-out-opacity', '--content-handoff-out-transform'] as const;
      const styles = properties.map(property => [property, region.style.getPropertyValue(property)] as const);
      let transition: NativeTransition | undefined;
      let cancelled = false;
      let applied = false;
      let ready = false;
      let skip = false;
      let cleaned = false;
      let observer: ResizeObserver | undefined;
      // ROC-005: Freeze the transformed border-box baseline before capture; the initial observer notification arrives after this synchronous boundary.
      let bounds = region.getBoundingClientRect();
      const isReduced = current.current.reduced;
      const setMotion = (nextDirection: Direction, nextDuration: number, origin: Presentation | null): void => {
        region.style.setProperty('--content-handoff-duration', `${isReduced ? motionDurationSeconds.reduced * 1000 : nextDuration}ms`);
        region.style.setProperty('--content-handoff-x', nextDirection === 'left' ? '-12px' : nextDirection === 'right' ? '12px' : '0px');
        region.style.setProperty('--content-handoff-y', nextDirection === 'up' ? '-12px' : nextDirection === 'down' ? '12px' : '0px');
        region.style.setProperty('--content-handoff-out-opacity', origin?.opacity ?? '1');
        region.style.setProperty('--content-handoff-out-transform', origin?.transform ?? 'none');
      };
      const pending = (): boolean => regionRef.current !== region || Array.from(region.querySelectorAll('[data-lazy-pending]'))
        .some(marker => marker.parentElement?.closest('[hidden], [inert], [aria-hidden="true"]') == null);
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        releaseScope();
        observer?.disconnect();
        for (const [property, value] of styles) {
          if (value) region.style.setProperty(property, value);
          else region.style.removeProperty(property);
        }
        if (previousMode === null) region.removeAttribute('data-content-handoff');
        else region.setAttribute('data-content-handoff', previousMode);
        if (ownTransition.current === owner) ownTransition.current = null;
      };
      const owner: ActiveTransition = {
        region,
        cancel: () => { cancelled = true; transition?.skipTransition(); cleanup(); },
        cancelUncommitted: () => { if (!applied) owner.cancel(); },
        // End compositor work, but let a still-valid synchronous update complete.
        stopVisuals: () => { skip = true; transition?.skipTransition(); cleanup(); },
        presentation: () => {
          if (!ready || cancelled) return null;
          const style = getComputedStyle(region, '::view-transition-new(root)');
          return {opacity: style.opacity, transform: style.transform};
        },
        retarget: (update, nextDirection, nextDuration) => {
          if (!ready || cancelled || isReduced || Number(getComputedStyle(region, '::view-transition-new(root)').opacity) > 0) return false;
          const outgoing = getComputedStyle(region, '::view-transition-old(root)');
          const origin = {opacity: outgoing.opacity, transform: outgoing.transform};
          flushSync(update);
          if (pending()) { owner.cancel(); return true; }
          // ROC-005: Refresh transformed bounds immediately after an accepted retarget so its later resize notification is not mistaken for external sizing.
          bounds = region.getBoundingClientRect();
          setMotion(nextDirection, nextDuration, origin);
          for (const animation of region.getAnimations({subtree: true})) {
            if (animation instanceof CSSAnimation && animation.animationName.startsWith('roc-content-') &&
              animation.effect instanceof KeyframeEffect && animation.effect.target === region) {
              animation.currentTime = 0;
              animation.play();
            }
          }
          return true;
        }
      };
      observer = new ResizeObserver(() => {
        // ROC-005: Compare the current transformed viewport border box with the capture baseline; observer box sizes exclude ancestor transforms.
        const next = region.getBoundingClientRect();
        if (next.width !== bounds.width || next.height !== bounds.height) owner.stopVisuals();
      });
      observer.observe(region);
      ownTransition.current = owner;
      region.setAttribute('data-content-handoff', isReduced ? 'reduced' : 'normal');
      setMotion(direction, duration, from);
      const apply = (): void => {
        if (applied) return;
        if (cancelled || !valid()) { skip = true; transition?.skipTransition(); return; }
        applied = true;
        flushSync(change);
        // ROC-005: Accept this commit's transformed border-box size before observer delivery, preserving cancellation for later external layout changes.
        bounds = region.getBoundingClientRect();
        if (cancelled || pending()) { skip = true; transition?.skipTransition(); }
      };
      try {
        transition = region.startViewTransition(apply);
        if (skip || cancelled) transition.skipTransition();
        void transition.ready.then(() => {ready = true;}, () => {});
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
  }, [regionRef]);
  return {run, cancel, preparing};
}
