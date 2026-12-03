import {useLayoutEffect, useRef, type HTMLAttributes, type RefObject} from 'react';
import {usePresence} from 'motion/react';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import {useAnchoredSurfaceMotion} from './use-anchored-surface-motion';

/** Layout and input remain at their real coordinates; only the opaque frame expands. */
export function OverlayMotionSurface({kind, panelRef, originSelector, className, children, ...props}: HTMLAttributes<HTMLDivElement> & {
  kind: 'modal' | 'drawer'; panelRef: RefObject<HTMLDivElement | null>; originSelector?: string;
}): React.JSX.Element {
  const [present, safeToRemove] = usePresence();
  const frameRef = useRef<HTMLDivElement>(null);
  const originRef = useRef<Element | null>(null);
  const reduced = useEffectiveReducedMotion();
  useLayoutEffect(() => {
    if (originRef.current !== null) return;
    const active = document.activeElement;
    originRef.current = active instanceof HTMLElement && active !== document.body && !panelRef.current?.contains(active)
      ? active : originSelector ? document.querySelector(originSelector) : null;
  }, [panelRef, originSelector]);
  useAnchoredSurfaceMotion({frameRef, surfaceRef: panelRef, referenceRef: originRef, kind,
    edge: kind === 'drawer' ? 'end' : undefined, mounted: true, visible: true,
    phase: present ? 'open' : 'close', reduced, position: undefined});
  useLayoutEffect(() => {
    if (present) return;
    let current = true;
    const animations = [...(frameRef.current?.getAnimations() ?? []), ...(panelRef.current?.getAnimations() ?? [])];
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) safeToRemove?.();
    });
    return () => { current = false; };
  }, [present, reduced, safeToRemove, panelRef]);
  return <div className={className} data-surface-kind={kind} data-motion-reduced={reduced}>
    <div ref={frameRef} className="overlay-motion-frame" aria-hidden="true"/>
    <div {...props} ref={panelRef} className="overlay-motion-content">{children}</div>
  </div>;
}
