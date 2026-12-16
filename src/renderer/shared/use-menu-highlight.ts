import {useLayoutEffect, useRef, type RefObject} from 'react';
import {motionDurationSeconds, motionEasing} from './motion';
import {motionMilliseconds} from './motion-input';
import './menu-highlight.css';

const items = '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [data-menu-highlight-item]';
const transparent = (color: string): boolean => color === 'transparent' || color === 'rgba(0, 0, 0, 0)';

/** One decorative highlight follows pointer or physical focus without moving hit targets. */
export function useMenuHighlight({surfaceRef, present, open, reduced}: {
  surfaceRef: RefObject<HTMLDivElement | null>; present: boolean; open: boolean; reduced: boolean;
}): void {
  const preference = useRef(reduced);
  preference.current = reduced;
  const interactive = useRef(open);
  interactive.current = open;
  const settleRef = useRef<() => void>(() => {});
  const changeOpenRef = useRef<() => void>(() => {});
  useLayoutEffect(() => { settleRef.current(); }, [reduced]);
  useLayoutEffect(() => { changeOpenRef.current(); }, [open]);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!present || surface === null) return;
    const highlight = document.createElement('span');
    highlight.className = 'menu-highlight';
    highlight.setAttribute('aria-hidden', 'true');
    let owner: HTMLElement | null = null;
    let animation: Animation | null = null;
    const settle = (): void => { animation?.cancel(); animation = null; };
    settleRef.current = settle;
    surface.dataset.menuHighlight = 'true';
    const candidate = (target: EventTarget | null): HTMLElement | null => {
      const item = target instanceof Element ? target.closest<HTMLElement>(items) : null;
      return item && surface.contains(item) && !item.matches(':disabled, [aria-disabled="true"]') &&
        item.getClientRects().length > 0 ? item : null;
    };
    const hide = (): void => {
      settle();
      owner?.removeAttribute('data-menu-highlight-target');
      highlight.remove();
      owner = null;
    };
    const paint = (): void => {
      if (owner === null) return;
      // Let existing theme, hover, pressed and danger rules supply the color.
      // Measuring is excluded from both the transparent target and the muted
      // previous-focus rule, so no second visual treatment is maintained here.
      const previousTransition = owner.style.transition;
      owner.style.transition = 'none';
      owner.dataset.menuHighlightTarget = 'measuring';
      const style = getComputedStyle(owner);
      const color = style.backgroundColor;
      highlight.style.backgroundColor = transparent(color) && owner.getAttribute('aria-selected') !== 'true'
        ? 'var(--overlay-hover)' : color;
      highlight.style.borderRadius = style.borderRadius;
      owner.dataset.menuHighlightTarget = 'true';
      owner.style.transition = previousTransition;
    };
    const move = (next: HTMLElement | null, animate = true): void => {
      if (next === owner) return;
      // ROC-005: Sample the painted highlight before cancelling its animation; observer sizes cannot recover its current transform or viewport position.
      const before = highlight.isConnected ? highlight.getBoundingClientRect() : null;
      settle();
      owner?.removeAttribute('data-menu-highlight-target');
      owner = next;
      if (next === null) { highlight.remove(); return; }
      paint();
      next.append(highlight);
      // ROC-005: Measure the reparented highlight's final viewport endpoint in this input event so FLIP starts from the previous painted rectangle.
      const after = highlight.getBoundingClientRect();
      if (!animate || before === null || after.width === 0 || after.height === 0) return;
      const reducedNow = preference.current;
      const scaleX = after.width / highlight.offsetWidth, scaleY = after.height / highlight.offsetHeight;
      const active = highlight.animate(reducedNow ? [{opacity: 0}, {opacity: 1}] : [
        {transform: `translate(${(before.left - after.left) / scaleX}px, ${(before.top - after.top) / scaleY}px) scale(${before.width / after.width}, ${before.height / after.height})`},
        {transform: 'none'}
      ], {duration: reducedNow ? motionDurationSeconds.reduced * 1000 : motionMilliseconds(motionDurationSeconds.fast),
        easing: `cubic-bezier(${motionEasing.standard.join(',')})`, fill: 'both'});
      animation = active;
      void active.finished.then(() => { if (animation === active) settle(); }, () => {});
    };
    const changeOpen = (): void => {
      if (!interactive.current) {
        // Exit pixels retain their last painted highlight; logical close already
        // isolates the whole surface. Reopening can take over this exact frame.
        animation?.pause();
        return;
      }
      const next = candidate(document.activeElement);
      if (next === owner) animation?.play();
      else move(next);
    };
    changeOpenRef.current = changeOpen;
    const pointer = (event: PointerEvent): void => { if (interactive.current) move(candidate(event.target)); };
    const focus = (event: FocusEvent): void => { if (interactive.current) { move(candidate(event.target)); paint(); } };
    const leave = (): void => { if (interactive.current) move(candidate(document.activeElement)); };
    const blur = (event: FocusEvent): void => {
      if (interactive.current && !surface.contains(event.relatedTarget as Node | null)) move(null);
    };
    const resize = new ResizeObserver(settle);
    resize.observe(surface);
    const mutation = new MutationObserver(() => {
      if (owner !== null && (!owner.isConnected || owner.matches(':disabled, [aria-disabled="true"]'))) hide();
      else paint();
    });
    mutation.observe(surface, {subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'aria-selected', 'aria-checked']});
    const appearance = new MutationObserver(paint);
    appearance.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-window-focused']});
    const systemAppearance = window.matchMedia('(prefers-color-scheme: dark)');
    systemAppearance.addEventListener('change', paint);
    surface.addEventListener('pointermove', pointer);
    surface.addEventListener('pointerover', paint);
    surface.addEventListener('pointerdown', paint);
    surface.addEventListener('pointerup', paint);
    surface.addEventListener('pointerleave', leave);
    surface.addEventListener('focusin', focus);
    surface.addEventListener('focusout', blur);
    surface.addEventListener('scroll', settle, {capture: true, passive: true});
    window.addEventListener('resize', settle, {passive: true});
    move(candidate(document.activeElement), false);
    return () => {
      hide();
      delete surface.dataset.menuHighlight;
      resize.disconnect(); mutation.disconnect(); appearance.disconnect();
      systemAppearance.removeEventListener('change', paint);
      surface.removeEventListener('pointermove', pointer);
      surface.removeEventListener('pointerover', paint);
      surface.removeEventListener('pointerdown', paint);
      surface.removeEventListener('pointerup', paint);
      surface.removeEventListener('pointerleave', leave);
      surface.removeEventListener('focusin', focus);
      surface.removeEventListener('focusout', blur);
      surface.removeEventListener('scroll', settle, true);
      window.removeEventListener('resize', settle);
      if (settleRef.current === settle) settleRef.current = () => {};
      if (changeOpenRef.current === changeOpen) changeOpenRef.current = () => {};
    };
  }, [present, surfaceRef]);
}
