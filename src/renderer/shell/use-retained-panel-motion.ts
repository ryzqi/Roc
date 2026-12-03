import {useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import {useAnchoredSurfaceMotion} from './use-anchored-surface-motion';

/** Keep drafts mounted while the frame returns to its opener; layout changes are immediate. */
export function useRetainedPanelMotion({open, layoutKey, trigger, edge, hostRef}: {
  open: boolean; layoutKey: string; trigger?: string; edge: 'start' | 'end';
  hostRef: RefObject<HTMLElement | null>;
}) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const frameRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const originRef = useRef<Element | null>(null);
  const previous = useRef({open, layoutKey, width: window.innerWidth, height: window.innerHeight});
  const initialized = useRef(false);
  const reduced = useEffectiveReducedMotion();
  // Viewport dimensions can change before the resize event/RAF is delivered.
  // A manual toggle in the same layout still starts at its real opener; the
  // resize observer settles geometry-only updates and layoutKey handles modes.
  const animate = initialized.current && previous.current.layoutKey === layoutKey &&
    (previous.current.open !== open ||
      previous.current.width === window.innerWidth && previous.current.height === window.innerHeight);
  useLayoutEffect(() => {
    if (open && !previous.current.open) {
      const active = document.activeElement;
      originRef.current = (trigger ? document.querySelector(trigger) : null) ??
        (active instanceof HTMLElement && active !== document.body && !hostRef.current?.contains(active) ? active : null);
    }
    initialized.current = true;
    previous.current = {open, layoutKey, width: window.innerWidth, height: window.innerHeight};
  });
  useAnchoredSurfaceMotion({frameRef, surfaceRef, referenceRef: originRef, kind: 'drawer', edge, animate,
    mounted: present, visible: present, phase: open ? 'open' : 'close', reduced, position: layoutKey});
  useLayoutEffect(() => {
    if (open || !present) return;
    let current = true;
    const animations = [...(frameRef.current?.getAnimations() ?? []), ...(surfaceRef.current?.getAnimations() ?? [])];
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setPresent(false);
    });
    return () => { current = false; };
  }, [open, present, reduced, layoutKey]);
  return {present, frameRef, surfaceRef, reduced, animate};
}
