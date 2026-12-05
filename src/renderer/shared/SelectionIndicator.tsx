import {useLayoutEffect, useRef} from 'react';
import {motionDurationSeconds, motionEasing} from './motion';
import {motionMilliseconds} from './motion-input';
import {useEffectiveReducedMotion} from './motion-preference';

type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
type Selection = {
  element: HTMLSpanElement;
  owner: HTMLSpanElement | null;
  animation: Animation | null;
  raised: {element: HTMLElement; zIndex: string} | null;
  before: Rect | null;
  viewport: readonly [number, number];
  size: readonly [number, number, number, number];
  observer: ResizeObserver;
};

// A container is the lifetime and identity boundary, including readers that use
// the same layoutId. Only the decorative span moves; buttons and focus stay put.
const selections = new WeakMap<Element, Map<string, Selection>>();
const moving = new Set<Selection>();

function settle(selection: Selection): void {
  selection.animation?.cancel();
  selection.animation = null;
  if (selection.raised !== null) {
    selection.raised.element.style.zIndex = selection.raised.zIndex;
    selection.raised = null;
  }
  moving.delete(selection);
  selection.element.style.removeProperty('transform-origin');
}

function staticLayout(event: Event): void {
  for (const selection of moving) {
    if (event.type === 'resize' || event.target === document ||
      event.target instanceof Element && event.target.contains(selection.element)) settle(selection);
  }
}

function scopeFor(owner: HTMLSpanElement): Element {
  const control = owner.parentElement!;
  return control.closest('nav, [role="tablist"], [role="radiogroup"], [role="listbox"], [role="tree"], [role="menu"]')
    ?? control.closest('[role="group"]') ?? control.parentElement!;
}

const interpolate = (from: number, to: number, progress: number): number => from + (to - from) * progress;
const coordinate = (t: number, first: number, second: number): number =>
  3 * (1 - t) ** 2 * t * first + 3 * (1 - t) * t ** 2 * second + t ** 3;

/** Sample the product curve so each edge can follow its own clock in one transform. */
function progressAt(time: number): number {
  if (time <= 0 || time >= 1) return time;
  const [x1, y1, x2, y2] = motionEasing['apple-out'];
  let low = 0, high = 1;
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    if (coordinate(middle, x1, x2) < time) low = middle;
    else high = middle;
  }
  return coordinate((low + high) / 2, y1, y2);
}

function geometryFrames(before: Rect, after: Rect, element: HTMLElement): Keyframe[] {
  const dx = after.left + after.width / 2 - before.left - before.width / 2;
  const dy = after.top + after.height / 2 - before.top - before.height / 2;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const forward = (horizontal ? dx : dy) >= 0;
  const samples = Array.from({length: 25}, (_, index) => {
    const time = index / 24;
    return {time, leading: progressAt(time), trailing: progressAt(Math.max(0, (time - .12) / .88))};
  });
  const maximumStretch = Math.max(...samples.map(({leading, trailing}) => leading - trailing));
  // Parent press feedback can apply a scale. Rectangles are in viewport pixels,
  // while the child's translation remains in its parent's local coordinates.
  const scaleX = after.width / element.offsetWidth;
  const scaleY = after.height / element.offsetHeight;
  return samples.map(({time, leading, trailing}) => {
    const centerProgress = (leading + trailing) / 2;
    const thickness = 1 - .15 * (leading - trailing) / maximumStretch;
    const start = forward ? trailing : leading;
    const end = forward ? leading : trailing;
    let left: number, top: number, width: number, height: number;
    if (horizontal) {
      left = interpolate(before.left, after.left, start);
      width = interpolate(before.left + before.width, after.left + after.width, end) - left;
      height = interpolate(before.height, after.height, centerProgress) * thickness;
      top = interpolate(before.top + before.height / 2, after.top + after.height / 2, centerProgress) - height / 2;
    } else {
      top = interpolate(before.top, after.top, start);
      height = interpolate(before.top + before.height, after.top + after.height, end) - top;
      width = interpolate(before.width, after.width, centerProgress) * thickness;
      left = interpolate(before.left + before.width / 2, after.left + after.width / 2, centerProgress) - width / 2;
    }
    return {offset: time, transform: `translate(${(left - after.left) / scaleX}px, ${(top - after.top) / scaleY}px) scale(${width / after.width}, ${height / after.height})`};
  });
}

function animate(selection: Selection, frames: Keyframe[], duration: number): void {
  const control = selection.owner?.parentElement;
  if (control) {
    selection.raised = {element: control, zIndex: control.style.zIndex};
    control.style.zIndex = '1';
  }
  selection.element.style.transformOrigin = '0 0';
  const animation = selection.element.animate(frames, {duration, easing: 'linear', fill: 'both'});
  selection.animation = animation;
  moving.add(selection);
  void animation.finished.then(() => {
    if (selection.animation === animation) settle(selection);
  }, () => {});
}

/** Owners supply the existing final shape; a single span follows selection by ID. */
export function SelectionIndicator({layoutId, className, testId}: {
  layoutId: string;
  className: string;
  testId: string;
}): React.JSX.Element {
  const ownerRef = useRef<HTMLSpanElement>(null);
  const reduced = useEffectiveReducedMotion();
  useLayoutEffect(() => {
    const owner = ownerRef.current!;
    const scope = scopeFor(owner);
    let group = selections.get(scope);
    if (group === undefined) { group = new Map(); selections.set(scope, group); }
    let selection = group.get(layoutId);
    // ROC-005: Preserve the currently painted capsule before settling or reparenting it; observer sizes omit in-flight transforms and viewport position.
    const previous = selection?.before ?? (selection?.element.isConnected ? selection.element.getBoundingClientRect() : null);
    const sameViewport = selection?.viewport[0] === window.innerWidth && selection.viewport[1] === window.innerHeight;
    if (selection === undefined) {
      const element = document.createElement('span');
      const next: Selection = {
        element, owner, animation: null, raised: null, before: null, size: [0, 0, 0, 0],
        viewport: [window.innerWidth, window.innerHeight],
        observer: new ResizeObserver(() => {
          // Responsive changes are immediate, including resizing a split pane.
          // ROC-005: Compare the scope's transformed viewport border box with its committed baseline; observer box sizes are untransformed.
          const bounds = scope.getBoundingClientRect();
          if (next.animation !== null && (element.offsetWidth !== next.size[0] || element.offsetHeight !== next.size[1] ||
            bounds.width !== next.size[2] || bounds.height !== next.size[3])) settle(next);
        })
      };
      selection = next;
      group.set(layoutId, selection);
    }
    settle(selection);
    selection.owner = owner;
    selection.before = null;
    selection.viewport = [window.innerWidth, window.innerHeight];
    const element = selection.element;
    element.className = `pointer-events-none absolute ${className}`;
    element.setAttribute('aria-hidden', 'true');
    element.dataset.testid = testId;
    element.dataset.selectionId = layoutId;
    if (reduced) element.dataset.motionReduced = 'true';
    else delete element.dataset.motionReduced;
    owner.append(element);
    // ROC-005: Pair the reparented capsule's final viewport endpoint with its old paint in this layout commit; an observer callback would arrive later.
    const after = element.getBoundingClientRect();
    // ROC-005: Record the scope's transformed border-box baseline for resize cancellation; observer sizes use a different, untransformed coordinate box.
    const bounds = scope.getBoundingClientRect();
    selection.size = [element.offsetWidth, element.offsetHeight, bounds.width, bounds.height];
    selection.observer.disconnect();
    selection.observer.observe(element);
    selection.observer.observe(scope);
    window.addEventListener('resize', staticLayout, {passive: true});
    document.addEventListener('scroll', staticLayout, {capture: true, passive: true});
    if (previous !== null && sameViewport && after.width > 0 && after.height > 0 && previous.width > 0 && previous.height > 0) {
      if (reduced) animate(selection, [{opacity: 0}, {opacity: 1}], motionDurationSeconds.reduced * 1000);
      else if (Math.abs(previous.left - after.left) + Math.abs(previous.top - after.top) +
        Math.abs(previous.width - after.width) + Math.abs(previous.height - after.height) > .5) {
        animate(selection, geometryFrames(previous, after, element), motionMilliseconds(motionDurationSeconds.selection));
      }
    }
    const current = selection;
    return () => {
      if (current.owner !== owner) return;
      // React calls the layout cleanup before detaching the old host. Keep the
      // current painted rectangle, including any unfinished stretch, for takeover.
      // ROC-005: Capture before host removal so a reversal inherits the live animated viewport rectangle, which observer box sizes do not retain.
      current.before = current.element.getBoundingClientRect();
      current.owner = null;
      current.observer.disconnect();
      queueMicrotask(() => {
        if (current.owner !== null) return;
        settle(current);
        current.element.remove();
        group.delete(layoutId);
        if (group.size === 0) selections.delete(scope);
        if (moving.size === 0) {
          window.removeEventListener('resize', staticLayout);
          document.removeEventListener('scroll', staticLayout, true);
        }
      });
    };
  }, [layoutId, className, testId, reduced]);
  return <span ref={ownerRef} style={{display: 'contents', borderRadius: 'inherit'}} />;
}
