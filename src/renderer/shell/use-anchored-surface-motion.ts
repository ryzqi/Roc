import {useLayoutEffect, useRef, type RefObject} from 'react';
import {getMotionTransition, motionEasing} from '../shared/motion';

type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
type Phase = 'initial' | 'open' | 'close';
type RunningSurface = {
  frame: HTMLDivElement;
  surface: HTMLElement;
  phase: Phase;
  reduced: boolean;
  destination: Rect;
  animations: Set<Animation>;
  revision: number;
};

const itemSelector = '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [data-menu-highlight-item]';
const interpolate = (from: number, to: number, progress: number): number => from + (to - from) * progress;
const coordinate = (t: number, first: number, second: number): number =>
  3 * (1 - t) ** 2 * t * first + 3 * (1 - t) * t ** 2 * second + t ** 3;

function progressAt(time: number): number {
  if (time <= 0 || time >= 1) return time;
  const [x1, y1, x2, y2] = motionEasing['apple-out'];
  let low = 0, high = 1;
  for (let index = 0; index < 14; index += 1) {
    const middle = (low + high) / 2;
    if (coordinate(middle, x1, x2) < time) low = middle;
    else high = middle;
  }
  return coordinate((low + high) / 2, y1, y2);
}

function transform(rect: Rect, destination: Rect): string {
  return `translate(${rect.left - destination.left}px, ${rect.top - destination.top}px) scale(${rect.width / destination.width}, ${rect.height / destination.height})`;
}

function mask(rect: Rect, destination: Rect): Keyframe {
  // CSS masks affect paint, unlike clip-path they leave the settled hit area intact.
  return {maskPosition: `${rect.left - destination.left}px ${rect.top - destination.top}px`,
    maskSize: `${rect.width}px ${rect.height}px`};
}

function changed(a: Rect, b: Rect): boolean {
  return Math.abs(a.left - b.left) + Math.abs(a.top - b.top) +
    Math.abs(a.width - b.width) + Math.abs(a.height - b.height) > .5;
}

function cancel(current: RunningSurface): void {
  current.revision += 1;
  for (const animation of current.animations) animation.cancel();
  current.animations.clear();
}

function clearMask(surface: HTMLElement): void {
  surface.style.removeProperty('mask-image');
  surface.style.removeProperty('mask-position');
  surface.style.removeProperty('mask-size');
}

function settle(current: RunningSurface, open: boolean): void {
  cancel(current);
  current.frame.style.transform = 'none';
  current.frame.style.borderRadius = getComputedStyle(current.surface).borderRadius;
  current.frame.style.opacity = open ? '1' : '0';
  current.surface.style.opacity = open ? '1' : '0';
  clearMask(current.surface);
}

function visibleItems(surface: HTMLElement): HTMLElement[] {
  return Array.from(surface.querySelectorAll<HTMLElement>(itemSelector)).filter(item => {
    if (item.getClientRects().length === 0) return false;
    // ROC-005: Capture each item's painted viewport bounds to stagger only visible content in this transition.
    const rect = item.getBoundingClientRect();
    let left = rect.left, right = rect.right, top = rect.top, bottom = rect.bottom;
    for (let ancestor = item.parentElement; ancestor; ancestor = ancestor.parentElement) {
      // ROC-005: Intersect the current transformed ancestor clips with the item; size observations omit viewport offsets.
      const style = getComputedStyle(ancestor), bounds = ancestor.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
      if (ancestor === surface) break;
    }
    return right > left && bottom > top;
  });
}

/** Only the opaque frame moves; content, flex children, scrollers and hit areas stay put. */
export function useAnchoredSurfaceMotion({frameRef, surfaceRef, referenceRef, anchor, mounted, visible, phase, reduced, position,
  kind = 'anchored', edge, animate: enabled = true}: {
  frameRef: RefObject<HTMLDivElement | null>;
  surfaceRef: RefObject<HTMLElement | null>;
  referenceRef: RefObject<Element | null>;
  anchor?: {x: number; y: number};
  mounted: boolean;
  visible: boolean;
  phase: Phase;
  reduced: boolean;
  position: string | undefined;
  kind?: 'anchored' | 'modal' | 'drawer';
  edge?: 'start' | 'end';
  /** Initial layout and responsive changes settle without introducing a transition. */
  animate?: boolean;
}): void {
  const running = useRef<RunningSurface | null>(null);
  const openRef = useRef(phase !== 'close');
  openRef.current = phase !== 'close';

  useLayoutEffect(() => {
    const frame = frameRef.current, surface = surfaceRef.current;
    if (!mounted || !visible || frame === null || surface === null) return;
    // ROC-005: Capture the destination in the layout commit before starting or taking over the surface animation.
    const destination = surface.getBoundingClientRect();
    if (destination.width <= 0 || destination.height <= 0) return;
    // ROC-005: Capture the trigger's viewport endpoint in the same frame, including scroll and transforms.
    const reference = referenceRef.current, referenceRect = reference?.getBoundingClientRect();
    const source: Rect = anchor !== undefined ? {left: anchor.x, top: anchor.y, width: 1, height: 1}
      : referenceRect && referenceRect.width > 0 && referenceRect.height > 0 ? referenceRect
      : edge ? {left: edge === 'start' ? destination.left : destination.right - 1,
        top: destination.top, width: 1, height: destination.height} : destination;
    const targetRadius = Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0;
    const sourceRadius = reference && anchor === undefined
      ? Math.min(Number.parseFloat(getComputedStyle(reference).borderTopLeftRadius) || 0, source.width / 2, source.height / 2) : 0;
    let current = running.current;
    const fresh = current === null || current.frame !== frame;
    if (fresh) {
      if (current) cancel(current);
      current = {frame, surface, phase: 'initial', reduced, destination, animations: new Set(), revision: 0};
      running.current = current;
      frame.style.opacity = reduced ? '0' : '1';
      frame.style.transform = reduced ? 'none' : transform(source, destination);
      frame.style.borderRadius = reduced ? `${targetRadius}px`
        : `${sourceRadius * destination.width / source.width}px / ${sourceRadius * destination.height / source.height}px`;
      surface.style.opacity = '0';
    }
    if (current === null) return;
    if (!enabled) {
      current.phase = phase;
      current.reduced = reduced;
      current.destination = destination;
      settle(current, phase !== 'close');
      return;
    }
    const previousDestination = current.destination;
    const frameAnimation = [...current.animations].find(animation =>
      animation.effect instanceof KeyframeEffect && animation.effect.target === frame &&
      animation.playState !== 'finished' && animation.playState !== 'idle');
    const samePhase = current.phase === phase && current.reduced === reduced;
    if (!fresh && current.phase === phase && current.reduced === reduced) {
      if (!changed(previousDestination, destination)) return;
      // Resize and scroll observers settle their geometry before Floating UI's
      // asynchronous positioning. A pending position during an active opening
      // instead takes over the already painted frame, including rapid reopen.
      if (!frameAnimation) {
        if (phase !== 'initial') settle(current, phase !== 'close');
        else frame.style.transform = reduced ? 'none' : transform(source, destination);
        current.destination = destination;
        return;
      }
    }
    current.destination = destination;
    if (phase === 'initial') return;
    // ROC-005: Resume from the currently painted frame before cancelling its active transform animation.
    const opening = phase === 'open', firstOpen = current.phase === 'initial', measured = frame.getBoundingClientRect();
    // The outer position and dimensions have just changed in this commit.
    // Recover the prior viewport frame before replacing its local transform.
    const before = !fresh && changed(previousDestination, destination) ? {
      left: previousDestination.left + measured.left - destination.left,
      top: previousDestination.top + measured.top - destination.top,
      width: measured.width * previousDestination.width / destination.width,
      height: measured.height * previousDestination.height / destination.height
    } : measured;
    const beforeStyle = getComputedStyle(frame);
    const beforeRadius = (Number.parseFloat(beforeStyle.borderTopLeftRadius) || 0) * measured.width / destination.width;
    const frameOpacity = Number.parseFloat(beforeStyle.opacity);
    const contentOpacity = Number.parseFloat(getComputedStyle(surface).opacity);
    const items = kind === 'anchored' ? visibleItems(surface) : [];
    const itemOpacity = items.map(item => Number.parseFloat(getComputedStyle(item).opacity));
    const remaining = frameAnimation && typeof frameAnimation.currentTime === 'number'
      ? Math.max(1, Number(frameAnimation.effect?.getComputedTiming().endTime) - frameAnimation.currentTime) : null;
    cancel(current);
    const itemTargetOpacity = items.map(item => Number.parseFloat(getComputedStyle(item).opacity));
    current.phase = phase;
    current.reduced = reduced;
    const duration = samePhase && remaining !== null ? remaining
      : (getMotionTransition(kind, reduced, opening ? 'enter' : 'exit').duration ?? 0) * 1000;
    const end = opening ? destination : source, endRadius = opening ? targetRadius : sourceRadius;
    frame.style.transform = reduced || opening ? 'none' : transform(source, destination);
    frame.style.borderRadius = reduced || opening ? getComputedStyle(surface).borderRadius
      : `${sourceRadius * destination.width / source.width}px / ${sourceRadius * destination.height / source.height}px`;
    frame.style.opacity = opening ? '1' : '0';
    surface.style.opacity = opening ? '1' : '0';
    clearMask(surface);
    const active = current;
    const revision = active.revision;
    const animate = (element: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions = {}): Animation => {
      const animation = element.animate(keyframes, {duration, easing: 'linear', fill: 'both', ...options});
      active.animations.add(animation);
      void animation.finished.then(() => {
        if (!active.animations.delete(animation)) return;
        animation.cancel();
      }, () => {});
      return animation;
    };
    if (reduced) {
      animate(frame, [{opacity: frameOpacity}, {opacity: opening ? 1 : 0}]);
      animate(surface, [{opacity: contentOpacity}, {opacity: opening ? 1 : 0}]);
      items.forEach((item, index) => {
        if (itemOpacity[index] !== itemTargetOpacity[index]) {
          animate(item, [{opacity: itemOpacity[index]!}, {opacity: itemTargetOpacity[index]!}]);
        }
      });
      return;
    }
    const samples = Array.from({length: 33}, (_, index) => {
      const offset = index / 32, progress = progressAt(offset);
      const rect: Rect = {
        left: interpolate(before.left, end.left, progress), top: interpolate(before.top, end.top, progress),
        width: interpolate(before.width, end.width, progress), height: interpolate(before.height, end.height, progress)
      };
      return {offset, rect, radius: interpolate(beforeRadius, endRadius, progress)};
    });
    animate(frame, samples.map(({offset, rect, radius}) => ({offset, opacity: 1, transform: transform(rect, destination),
      borderRadius: `${radius * destination.width / rect.width}px / ${radius * destination.height / rect.height}px`})));
    surface.style.maskImage = 'linear-gradient(#000 0 0)';
    const maskAnimation = animate(surface, samples.map(({offset, rect}) => ({offset, ...mask(rect, destination)})));
    void maskAnimation.finished.then(() => {
      if (running.current === active && active.revision === revision) clearMask(surface);
    }, () => {});
    animate(surface, opening ? [
      {opacity: contentOpacity, offset: 0}, {opacity: contentOpacity, offset: .5}, {opacity: 1, offset: .75}, {opacity: 1}
    ] : [{opacity: contentOpacity}, {opacity: 0, offset: .3}, {opacity: 0}]);
    if (opening) items.forEach((item, index) => {
      animate(item, [{opacity: firstOpen ? 0 : itemOpacity[index]!}, {opacity: itemTargetOpacity[index]!}],
        {delay: duration * .5 + index * 25, duration: duration * .25});
    });
    else items.forEach((item, index) => {
      if (itemOpacity[index] !== itemTargetOpacity[index]) {
        animate(item, [{opacity: itemOpacity[index]!}, {opacity: 0}], {duration: duration * .3});
      }
    });
  }, [mounted, visible, phase, reduced, position, anchor?.x, anchor?.y, frameRef, surfaceRef, referenceRef, kind, edge, enabled]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current, reference = referenceRef.current;
    if (!mounted || !visible || surface === null) return;
    const staticLayout = (): void => {
      const current = running.current;
      if (current) {
        settle(current, openRef.current);
        // ROC-005: After settling transforms, refresh the viewport endpoint for subsequent open/close transitions.
        current.destination = surface.getBoundingClientRect();
      }
    };
    const scroll = (event: Event): void => {
      const target = event.target;
      if (target === document || target instanceof Element &&
        (target.contains(surface) || surface.contains(target) || reference !== null && target.contains(reference))) staticLayout();
    };
    const sizes = new Map<Element, readonly [number, number]>();
    const observer = new ResizeObserver(entries => {
      let resized = false;
      for (const entry of entries) {
        // ROC-005: Compare rendered border-box sizes with the initial viewport snapshot, including transforms absent from observer boxes.
        const previous = sizes.get(entry.target), rect = entry.target.getBoundingClientRect();
        // Selecting an option can change the trigger's label in the same
        // closing commit. The exit already targets that real trigger rectangle.
        const closingTrigger = !openRef.current && entry.target === reference;
        if (!closingTrigger && previous && (Math.abs(previous[0] - rect.width) > .5 || Math.abs(previous[1] - rect.height) > .5)) resized = true;
        sizes.set(entry.target, [rect.width, rect.height]);
      }
      if (resized) staticLayout();
    });
    for (const element of [surface, reference, reference?.parentElement]) {
      if (element) {
        // ROC-005: Seed rendered border-box sizes before the observer's first delivery so an intervening resize can settle motion.
        const rect = element.getBoundingClientRect();
        sizes.set(element, [rect.width, rect.height]);
        observer.observe(element);
      }
    }
    window.addEventListener('resize', staticLayout, {passive: true});
    document.addEventListener('scroll', scroll, {capture: true, passive: true});
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', staticLayout);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [mounted, visible, phase, surfaceRef, referenceRef]);
  useLayoutEffect(() => {
    if (!mounted && running.current) { cancel(running.current); running.current = null; }
  }, [mounted]);
  useLayoutEffect(() => () => {
    if (running.current) cancel(running.current);
    running.current = null;
  }, []);
}
