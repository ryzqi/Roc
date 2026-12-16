import {useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import {flushSync} from 'react-dom';
import {motionDurationSeconds, motionEasing, staggerDelay} from './motion';
import {motionMilliseconds} from './motion-input';
import {useEffectiveReducedMotion} from './motion-preference';
import {listParts, type ListPart, type MotionRect} from './list-motion-parts';
import {claimViewTransitionScope} from './view-transition-scope';
import './list-motion.css';

type NativeTransition = {ready: Promise<void>; finished: Promise<void>; skipTransition: () => void};
type CaptureRoot = HTMLElement & {startViewTransition?: (update: () => void | Promise<void>) => NativeTransition};
type Rect = MotionRect;
type Flight = {root: HTMLElement; sample: () => Map<string, Rect>; commit: () => void; stop: () => void};
const flights = new Set<Flight>();
const easing = `cubic-bezier(${motionEasing.rearrange.join(',')})`;

/** A presentation boundary, not a second list store. Native shared snapshots keep
 * controls at their committed hit areas; Virtuoso retains its own positioning.
 * Only membership/order/layout changes capture. Data and focus updates stay live. */
export function ListMotion({children, ids, regionRef, scope, layout = 'list', selector = '[data-motion-row]', attribute = 'data-motion-row', onCommit, appear = false}: {
  children: ReactNode; ids: readonly string[]; regionRef: RefObject<HTMLElement | null>;
  scope: unknown; layout?: string; selector?: string; attribute?: string | ((row: HTMLElement) => string); onCommit?: () => void; appear?: boolean;
}): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const prefix = `list-${useId().replace(/[^a-z0-9]/gi, '')}`;
  const key = JSON.stringify([layout, ids]);
  const [presented, setPresented] = useState({scope, key: appear ? '' : key, layout});
  const saved = useRef(appear ? null : children);
  const current = useRef({children, scope, key, layout, reduced, onCommit});
  current.current = {children, scope, key, layout, reduced, onCommit};
  const flight = useRef<Flight | null>(null);
  const sequence = useRef(0);
  const sameScope = Object.is(presented.scope, scope);
  if (!sameScope || presented.key === key) saved.current = children;

  useLayoutEffect(() => {
    const serial = ++sequence.current;
    if (!sameScope) {
      flight.current?.stop(); setPresented({scope, key, layout}); return;
    }
    if (presented.key === key) return;
    let frame = requestAnimationFrame(() => {
      frame = 0;
      if (sequence.current !== serial) return;
      const root = regionRef.current as CaptureRoot | null;
      let committed = false;
      const commit = (): void => {
        if (sequence.current !== serial || committed) return;
        committed = true;
        saved.current = current.current.children;
        flushSync(() => setPresented({scope: current.current.scope, key: current.current.key, layout: current.current.layout}));
        current.current.onCommit?.();
      };
      if (!root || !root.startViewTransition || !root.checkVisibility() || document.hidden) {
        flight.current?.stop(); commit(); return;
      }
      const interrupted = flight.current?.sample() ?? new Map<string, Rect>();
      flight.current?.stop();
      // Native scoped captures may not overlap. Commit an older boundary before
      // taking over its paint; independent panes continue without cancellation.
      for (const other of flights) {
        if (!root.contains(other.root) && !other.root.contains(root)) continue;
        // ROC-005: Rebase interrupted paint between capture roots using their current viewport origins; observer sizes omit those positions.
        const from = other.root.getBoundingClientRect(), to = root.getBoundingClientRect();
        for (const [id, rect] of other.sample()) interrupted.set(id, {...rect, left: rect.left + from.left - to.left, top: rect.top + from.top - to.top});
        other.stop(); other.commit();
      }
      const releaseScope = claimViewTransitionScope(root, () => {owner.stop(); owner.commit();});
      if (sequence.current !== serial || !root.isConnected) {releaseScope(); return;}
      const capture = listParts(root, selector, attribute, prefix, layout === presented.layout);
      const animations: Animation[] = [];
      let transition: NativeTransition | undefined;
      let finished = false;
      const previousMode = root.getAttribute('data-list-motion');
      root.dataset.listMotion = 'active';
      // ROC-005: Freeze the transformed border-box size before capture as the synchronous resize baseline; observer delivery comes later.
      let bounds = root.getBoundingClientRect();
      const before = capture.read();
      let after = new Map<string, ListPart>();
      const cleanup = (): void => {
        if (finished) return;
        finished = true; observer.disconnect();
        releaseScope();
        for (const animation of animations) animation.cancel();
        capture.reset();
        // Commit restored colors while hover transitions are still suspended.
        // Read a paint property once per list, without measuring layout again.
        if (root.isConnected) void getComputedStyle(root).backgroundColor;
        if (previousMode === null) root.removeAttribute('data-list-motion');
        else root.setAttribute('data-list-motion', previousMode);
        if (flight.current === owner) flight.current = null;
        flights.delete(owner);
      };
      const owner: Flight = {
        root,
        commit,
        stop: () => {transition?.skipTransition(); cleanup();},
        sample: () => {
          const result = new Map<string, Rect>();
          for (const [id, row] of after.size ? after : before) {
            const style = getComputedStyle(root, `::view-transition-group(${row.name})`);
            if (style.transform === 'none') {result.set(id, interrupted.get(id) ?? row.rect); continue;}
            const matrix = new DOMMatrixReadOnly(style.transform);
            const size = row.live ? before.get(id)?.rect ?? row.rect : row.rect;
            result.set(id, {left: matrix.e, top: matrix.f, width: size.width * matrix.a, height: size.height * matrix.d});
          }
          return result;
        }
      };
      const observer = new ResizeObserver(() => {
        // ROC-005: Compare the captured viewport border box, including ancestor transforms; observer box sizes use untransformed layout coordinates.
        const next = root.getBoundingClientRect();
        // Content may change height during an update; only externally imposed
        // geometry changes after the synchronous commit cancel the capture.
        if (next.width !== bounds.width || next.height !== bounds.height) owner.stop();
      });
      observer.observe(root);
      flight.current = owner;
      flights.add(owner);
      const ms = reduced ? motionDurationSeconds.reduced * 1000 : motionMilliseconds(motionDurationSeconds.selection);
      const animate = (name: string, part: 'group' | 'old' | 'new', frames: Keyframe[], duration = ms, delay = 0): void => {
        animations.push(root.animate(frames, {pseudoElement: `::view-transition-${part}(${name})`, duration, delay, easing, fill: 'both'}));
      };
      try {
        transition = root.startViewTransition(() => {
          if (sequence.current !== serial) return;
          if (finished) {commit(); return;}
          // Chromium keeps the scoped root's old size until capture is ready.
          // Its own membership change must not look like an external resize.
          observer.disconnect();
          capture.reset();
          commit(); if (finished) return;
          after = capture.read(true);
        });
        void transition.ready.then(() => {
          if (finished) return;
          // ROC-005: The scoped root retains its old size until ready; sample the actual transformed destination before re-enabling resize cancellation.
          bounds = root.getBoundingClientRect();
          observer.observe(root);
          const all = new Set([...before.keys(), ...after.keys()]);
          const enteringRows = new Map<string, number>();
          const lines = new Map<string, {starts: number[]; ends: number[]}>();
          for (const [id, next] of after) {
            const old = before.get(id);
            if (!old || !next.wordGroup) continue;
            const group = lines.get(next.wordGroup) ?? {starts: [], ends: []};
            group.starts.push((interrupted.get(id) ?? old.rect).top); group.ends.push(next.rect.top);
            lines.set(next.wordGroup, group);
          }
          for (const id of all) {
            const old = before.get(id); const next = after.get(id);
            const name = (next ?? old)!.name;
            if (old && next) {
              const from = interrupted.get(id) ?? old.rect;
              const to = next.rect;
              // Native controls use their old paint while the unnamed original
              // owns trusted input at its committed rectangle.
              if (next.live && reduced) animate(name, 'old', [{opacity: 0}, {opacity: 0}]);
              if (!next.live && from.left === to.left && from.top === to.top &&
                from.width === to.width && from.height === to.height && old.fontSize === next.fontSize) continue;
              if (reduced) {
                if (next.live) animations.push(next.live.animate([{opacity: .6 * next.liveOpacity!}, {opacity: next.liveOpacity!}], {duration: ms, fill: 'both'}));
                else animate(name, 'new', [{opacity: .6}, {opacity: 1}]);
                continue;
              }
              const transform = (left: number, top: number, sx = 1, sy = 1): string => `translate(${left}px, ${top}px) scale(${sx}, ${sy})`;
              const scale = (interrupted.has(id) ? from.width / old.rect.width : 1) * old.fontSize / next.fontSize;
              const start = next.live ? transform(from.left, from.top, from.width / old.rect.width, from.height / old.rect.height)
                : transform(from.left, from.top, next.frame ? from.width / to.width : scale, next.frame ? from.height / to.height : scale);
              const end = next.live ? transform(to.left, to.top, to.width / old.rect.width, to.height / old.rect.height) : transform(to.left, to.top);
              const line = next.wordGroup ? lines.get(next.wordGroup) : undefined;
              const startTop = line ? Math.min(...line.starts) : 0, endTop = line ? Math.min(...line.ends) : 0;
              const unwrapText = line && Math.max(...line.starts) - startTop > 4 && Math.max(...line.ends) - endTop < 4;
              const wrapText = line && Math.max(...line.starts) - startTop < 4 && Math.max(...line.ends) - endTop > 4;
              const rowX = (next.row.left - old.row.left) / 2, rowY = (next.row.top - old.row.top) / 2;
              const wrap = (layout === 'cards' || presented.layout === 'cards') && Math.abs(old.row.top - next.row.top) > 2 && Math.abs(old.row.left - next.row.left) > 2;
              let frames: Keyframe[] = wrap ? [
                {transform: start, offset: 0, opacity: 1},
                {transform: transform(bounds.width + 1 + from.left - old.row.left, from.top), offset: .45, opacity: 1},
                {transform: transform(bounds.width + 1 + from.left - old.row.left, from.top), offset: .49, opacity: 0},
                {transform: transform(-next.row.width - 1 + to.left - next.row.left, to.top), offset: .51, opacity: 0},
                {transform: transform(-next.row.width - 1 + to.left - next.row.left, to.top), offset: .55, opacity: 1},
                {transform: end, offset: 1, opacity: 1}
              ] : wrapText || unwrapText ? [
                {transform: start},
                {transform: transform(unwrapText ? to.left - rowX : from.left + rowX,
                  unwrapText ? endTop - rowY + from.top - startTop : startTop + rowY + to.top - endTop,
                  unwrapText ? 1 : scale, unwrapText ? 1 : scale), offset: .5},
                {transform: end}
              ] : [{transform: start}, {transform: end}];
              if (next.paint && old.paint && (from.width !== to.width || from.height !== to.height)) {
                // Scale a live pseudo-element frame, not rounded bitmap corners.
                // The inverse radius/border compensation preserves static pixels
                // at both endpoints. Snapshots still own all text and images.
                animate(name, 'new', [{opacity: 0}, {opacity: 0}]);
                const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
                const sides = ['Top', 'Right', 'Bottom', 'Left'];
                const paintAt = (progress: number, transform: string): Keyframe => {
                  const matrix = new DOMMatrixReadOnly(transform);
                  const sx = Math.max(.001, matrix.a), sy = Math.max(.001, matrix.d);
                  const mix = (a: number, b: number): number => a + (b - a) * progress;
                  const paint: Record<string, string> = {background: next.paint!.background, boxShadow: next.paint!.shadow, boxSizing: 'border-box'};
                  corners.forEach((corner, i) => {
                    paint[`border${corner}Radius`] = `${mix(old.paint!.radii[i][0], next.paint!.radii[i][0]) / sx}px ${mix(old.paint!.radii[i][1], next.paint!.radii[i][1]) / sy}px`;
                  });
                  sides.forEach((side, i) => {
                    paint[`border${side}`] = next.paint!.borders[i];
                    paint[`border${side}Width`] = `${mix(old.paint!.widths[i], next.paint!.widths[i]) / (i % 2 ? sx : sy)}px`;
                  });
                  return paint;
                };
                // Subdivide only the frame's scale path to keep compensated
                // corners smooth between keyframes without per-frame JS.
                const expanded: Keyframe[] = [];
                for (let i = 0; i < frames.length - 1; i++) {
                  const a = frames[i], b = frames[i + 1];
                  const startOffset = Number(a.offset ?? i / (frames.length - 1));
                  const endOffset = Number(b.offset ?? (i + 1) / (frames.length - 1));
                  const ma = new DOMMatrixReadOnly(String(a.transform)), mb = new DOMMatrixReadOnly(String(b.transform));
                  for (let step = 0; step < 20; step++) {
                    const t = step / 20, offset = startOffset + (endOffset - startOffset) * t;
                    const mix = (x: number, y: number): number => x + (y - x) * t;
                    const transform = `matrix(${mix(ma.a, mb.a)},0,0,${mix(ma.d, mb.d)},${mix(ma.e, mb.e)},${mix(ma.f, mb.f)})`;
                    expanded.push({offset, transform, opacity: mix(Number(a.opacity ?? 1), Number(b.opacity ?? 1)), ...paintAt(offset, transform)});
                  }
                }
                frames = [...expanded, {...frames.at(-1), ...paintAt(1, String(frames.at(-1)!.transform))}];
              }
              animate(name, 'group', frames);
            } else if (old) {
              animate(name, 'old', [{opacity: 1}, {opacity: 0}], reduced ? ms : ms * .3);
            } else {
              const opacity = next!.liveOpacity ?? 1;
              // No outgoing rows to clear. Show readable results on the first
              // frame, including when a search is cleared before its exit ends.
              if (before.size === 0) {
                const frames = [{opacity: .6 * opacity}, {opacity}];
                const duration = reduced ? ms : motionMilliseconds(motionDurationSeconds.fast);
                if (next!.live) animations.push(next!.live.animate(frames, {duration, easing, fill: 'both'}));
                else animate(name, 'new', frames, duration);
                continue;
              }
              const row = next!.rowId;
              if (!enteringRows.has(row)) enteringRows.set(row, enteringRows.size);
              const delay = reduced ? 0 : staggerDelay(enteringRows.get(row)!, ms * .25);
              const frames = reduced ? [{opacity: 0}, {opacity}]
                : [{opacity: 0, offset: 0}, {opacity: 0, offset: .3}, {opacity, offset: 1}];
              if (next!.live) animations.push(next!.live.animate(frames, {duration: ms - delay, delay, easing, fill: 'both'}));
              else animate(name, 'new', frames, ms - delay, delay);
            }
          }
        }, () => {});
        void transition.finished.then(async () => {
          await Promise.allSettled(animations.map(animation => animation.finished)); cleanup();
        }, cleanup);
      } catch {owner.stop(); commit();}
    });
    return () => {if (frame) cancelAnimationFrame(frame);};
  }, [key, scope, sameScope, regionRef, prefix, selector, attribute, layout]);

  useLayoutEffect(() => {
    const stop = (): void => {flight.current?.stop();};
    const commitInput = (): void => {
      const owner = flight.current;
      owner?.stop(); owner?.commit();
      if (saved.current === current.current.children) return;
      // Tab or direct editing can arrive before the capture callback. The new
      // controls must already exist when the browser performs its default action.
      sequence.current++;
      saved.current = current.current.children;
      flushSync(() => setPresented({scope: current.current.scope, key: current.current.key, layout: current.current.layout}));
      current.current.onCommit?.();
    };
    const scroll = (event: Event): void => {
      const root = regionRef.current; const target = event.target;
      if (root && target instanceof Node && (root.contains(target) || target.contains(root))) stop();
    };
    window.addEventListener('resize', stop, {passive: true});
    document.addEventListener('scroll', scroll, {capture: true, passive: true});
    const interact = (event: Event): void => {
      if (event.target instanceof HTMLElement && regionRef.current?.contains(event.target) &&
        event.target.matches('input,textarea,select,[contenteditable=true]')) commitInput();
    };
    const keyboard = (event: KeyboardEvent): void => {
      if (event.key === 'Tab' && event.target instanceof Node && regionRef.current?.contains(event.target)) commitInput();
    };
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('pointerdown', interact, true);
    document.addEventListener('beforeinput', interact, true);
    document.addEventListener('focusin', interact, true);
    return () => {
      sequence.current++; stop(); window.removeEventListener('resize', stop); document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('pointerdown', interact, true); document.removeEventListener('beforeinput', interact, true);
      document.removeEventListener('focusin', interact, true);
      document.removeEventListener('keydown', keyboard, true);
    };
  }, [regionRef]);
  useLayoutEffect(() => {flight.current?.stop();}, [reduced]);
  return <>{saved.current}</>;
}
