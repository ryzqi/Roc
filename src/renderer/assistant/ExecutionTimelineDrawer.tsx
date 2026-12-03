import {useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import {focusDialogInitialElement} from '../shell/focus-trap';
import {useAnchoredSurfaceMotion} from '../shell/use-anchored-surface-motion';

export function ExecutionTimelineDrawer({open, onClose, triggerRef, focusOnOpen, children}: {
  open: boolean; onClose: () => void; triggerRef: RefObject<HTMLButtonElement | null>;
  focusOnOpen: boolean; children: ReactNode;
}): React.JSX.Element | null {
  const [visited, setVisited] = useState(open);
  const [present, setPresent] = useState(open);
  if (open && !visited) setVisited(true);
  if (open && !present) setPresent(true);
  const panelRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const reduced = useEffectiveReducedMotion();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useAnchoredSurfaceMotion({frameRef, surfaceRef: panelRef, referenceRef: triggerRef,
    mounted: present, visible: present, phase: open ? 'open' : 'close', reduced, position: undefined});
  useLayoutEffect(() => {
    if (open || !present) return;
    let current = true;
    const animations = [...(frameRef.current?.getAnimations() ?? []), ...(panelRef.current?.getAnimations() ?? [])];
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setPresent(false);
    });
    return () => { current = false; };
  }, [open, present, reduced]);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel && open && !wasOpen.current && focusOnOpen) focusDialogInitialElement(panel, null);
    if (panel && !open && wasOpen.current && panel.contains(document.activeElement)) {
      triggerRef.current?.focus({preventScroll: true});
    }
    wasOpen.current = open;
  }, [open, focusOnOpen, triggerRef]);
  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: Event): void => {
      // The header also owns the trigger. Keep normal Tab navigation through
      // this non-modal disclosure, then close when focus or a click leaves it.
      const header = panelRef.current?.parentElement?.parentElement;
      if (header && event.target instanceof Node && !header.contains(event.target)) closeRef.current();
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [open]);
  if (!visited) return null;
  return <div className="assistant-timeline-position absolute top-10 z-20" hidden={!present}
    inert={!open} aria-hidden={!open || undefined} data-state={open ? 'open' : 'close'} data-motion-reduced={reduced}
    style={{insetInline: 'var(--shadow-popover-gutter)'}}>
    <div ref={frameRef} className="assistant-timeline-frame" aria-hidden="true" />
    <div ref={panelRef} id="assistant-execution-timeline"
    // Percentage height resolves against the 40px header. Bound the disclosure
    // to the viewport instead, and reserve the token's full shadow clearance.
    style={{maxHeight: 'min(45dvh, 24rem)'}}
    className="assistant-execution-timeline relative overflow-y-auto rounded-card border border-transparent p-4 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring"
    data-testid="assistant-execution-timeline" role="region" aria-label="执行时间线" tabIndex={0}>
    {children}
    </div>
  </div>;
}
