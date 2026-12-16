import {useContext, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type RefObject} from 'react';
import {
  autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, size,
  safePolygon, useHover, useClick, useClientPoint, useDismiss, useFloating, useInteractions, useRole,
  type OpenChangeReason, type Placement
} from '@floating-ui/react';
import {DialogPopoverRoot} from './dialog-popover-root';
import {OVERLAY_Z_INDEX} from './overlay-stack';
import {useOverlayBehavior} from './use-overlay-behavior';
import {useFloatingSurfacePresence} from './use-floating-surface-presence';
import {useAnchoredSurfaceMotion} from './use-anchored-surface-motion';
import {useViewSelected} from '../shared/view-activity';
import {useImeGuard} from '../shared/hooks/use-ime-guard';
import {useMenuHighlight} from '../shared/use-menu-highlight';
import {focusDialogInitialElement} from './focus-trap';
import './anchored-popover.css';

export type AnchoredPopoverTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref: (element: HTMLButtonElement | null) => void;
};

type PopoverContentProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openOnHover?: boolean;
  openOnArrowDown?: boolean;
  onEscape?: () => void;
  label: string;
  testId?: string;
  children: ReactNode;
  className?: string;
  placement?: Placement;
  role?: 'dialog' | 'menu' | 'listbox' | 'toolbar';
  id?: string;
  autofocus?: boolean;
  restoreFocus?: boolean;
  inlineBoundarySelector?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
};

export type AnchoredPopoverProps = PopoverContentProps & (
  | {renderTrigger: (props: AnchoredPopoverTriggerProps) => ReactNode; anchor?: {x: number; y: number}}
  | {renderTrigger?: never; anchor: {x: number; y: number}}
  | {renderTrigger?: never; anchor?: {x: number; y: number}; returnFocusRef: RefObject<HTMLElement | null>}
);

function readLength(name: string): number {
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

/**
 * An interactive, non-modal surface. Positioning stays on the outer element;
 * only its child transitions, so Floating UI's translate never fights motion.
 * FloatingPortal preserves the trigger's natural Tab order without locking body
 * scrolling or changing the list's geometry.
 */
export function AnchoredPopover({
  open: requestedOpen, onOpenChange, label, testId, children, className, renderTrigger, anchor,
  placement = 'bottom-end', role = 'dialog', returnFocusRef, initialFocusRef, id, autofocus = true, restoreFocus = true, inlineBoundarySelector,
  openOnHover = role === 'menu', openOnArrowDown = role === 'menu' || role === 'listbox', onEscape
}: AnchoredPopoverProps): React.JSX.Element {
  const dialogRoot = useContext(DialogPopoverRoot);
  const selected = useViewSelected();
  const open = requestedOpen && selected;
  const positioningOpen = useRef(open);
  useLayoutEffect(() => {
    positioningOpen.current = open;
    if (!selected && requestedOpen) onOpenChange(false);
  }, [open, selected, requestedOpen, onOpenChange]);
  const overlayId = useId();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const focusHandoff = useRef({open: false, pending: false, revision: 0, previous: null as HTMLElement | null});
  const ime = useImeGuard();
  const [pointerOpening, setPointerOpening] = useState(false);
  const [hoverDismissed, setHoverDismissed] = useState(false);
  const referenceHovered = useRef(false);
  const changeOpen = (next: boolean, _event?: Event, reason?: OpenChangeReason): void => {
    if (next) setPointerOpening(reason === 'hover' || reason === 'safe-polygon');
    onOpenChange(next);
  };
  const closeFromEscape = (): void => {
    if (referenceHovered.current) setHoverDismissed(true);
    (onEscape ?? (() => onOpenChange(false)))();
  };
  const [metrics, setMetrics] = useState({gutter: 0, gap: 0});
  const gutterFor = (): number => readLength('--shadow-popover-gutter');
  useLayoutEffect(() => {
    if (!open) return;
    const readMetrics = (): void => {
      const gutter = readLength('--shadow-popover-gutter');
      const gap = readLength('--space-2');
      setMetrics(current => current.gutter === gutter && current.gap === gap ? current : {gutter, gap});
    };
    readMetrics();
    const observer = new MutationObserver(readMetrics);
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-high-contrast']});
    return () => observer.disconnect();
  }, [open]);

  const collisionBoundary = (reference: Element | {contextElement?: Element}): DOMRect | undefined => {
    const trigger = reference instanceof Element ? reference : reference.contextElement;
    // ROC-005: Floating UI needs the current pane's viewport collision boundary after scrolling, not just observer sizes.
    const inline = inlineBoundarySelector ? trigger?.closest(inlineBoundarySelector)?.getBoundingClientRect() : undefined;
    const panel = dialogRoot?.current;
    // ROC-005: Intersect the dialog's current viewport clip with the inline boundary during this placement calculation.
    const rect = panel?.getBoundingClientRect();
    const border = panel ? getComputedStyle(panel) : undefined;
    const dialog = rect && border ? {
      left: rect.left + Number.parseFloat(border.borderLeftWidth),
      right: rect.right - Number.parseFloat(border.borderRightWidth),
      top: rect.top + Number.parseFloat(border.borderTopWidth),
      bottom: rect.bottom - Number.parseFloat(border.borderBottomWidth)
    } : undefined;
    if (!inline && !dialog) return undefined;
    // The portal belongs to the dialog's clipped panel. Reserve its shadow
    // gutter there as well as at the viewport and any inline pane boundary.
    const left = Math.max(0, inline?.left ?? 0, dialog?.left ?? 0);
    const right = Math.min(window.innerWidth, inline?.right ?? window.innerWidth, dialog?.right ?? window.innerWidth);
    const top = Math.max(0, dialog?.top ?? 0);
    const bottom = Math.min(window.innerHeight, dialog?.bottom ?? window.innerHeight);
    return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
  };
  const {refs, floatingStyles, context, placement: resolvedPlacement, isPositioned, update} = useFloating({
    open,
    onOpenChange: changeOpen,
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(metrics.gap),
      flip(({elements}) => ({padding: gutterFor(), boundary: collisionBoundary(elements.reference)})),
      // Keep the trigger reachable for reversal. A point anchor has no hit area
      // to protect, so context menus can still shift away from either edge.
      shift(({elements}) => ({padding: gutterFor(), boundary: collisionBoundary(elements.reference), crossAxis: anchor !== undefined})),
      size(({elements}) => ({
        padding: gutterFor(),
        boundary: collisionBoundary(elements.reference),
        apply({availableWidth, availableHeight, elements}) {
          // A pending measurement can finish after close. Preserve the outgoing
          // surface's constraints as well as its last rendered position.
          if (!positioningOpen.current) return;
          elements.floating.style.setProperty('--anchored-available-width', `${Math.max(0, availableWidth)}px`);
          elements.floating.style.setProperty('--anchored-available-height', `${Math.max(0, availableHeight)}px`);
        }
      }))
    ]
  });
  const retainedPosition = useRef<{styles: CSSProperties; placement: Placement} | null>(null);
  const renderedPosition = !open && retainedPosition.current !== null
    ? retainedPosition.current : {styles: floatingStyles, placement: resolvedPlacement};
  useLayoutEffect(() => {
    if (open && (isPositioned || retainedPosition.current !== null)) {
      retainedPosition.current = {styles: floatingStyles, placement: resolvedPlacement};
    }
  }, [open, isPositioned, floatingStyles, resolvedPlacement]);
  useLayoutEffect(() => {
    // Exit transitions retain the same DOM refs. Reopening must position again
    // even when autoUpdate sees no reference or geometry change.
    if (open) update();
  }, [open, update]);
  useOverlayBehavior({
    open, panelRef: refs.floating, overlayId, layer: 'dialog', modal: false,
    inertBackground: false, manageFocus: false, captureEscape: true,
    onRequestClose: closeFromEscape, canClose: () => true
  });
  const setReference = refs.setReference;
  useLayoutEffect(() => {
    if (renderTrigger === undefined) setReference(returnFocusRef?.current ?? null);
  }, [renderTrigger, returnFocusRef, setReference, open]);

  const click = useClick(context, {enabled: renderTrigger !== undefined});
  const hover = useHover(context, {
    enabled: openOnHover && !hoverDismissed && renderTrigger !== undefined && anchor === undefined,
    mouseOnly: true,
    delay: {open: 180, close: 240},
    handleClose: safePolygon({buffer: 4, requireIntent: false})
  });
  const clientPoint = useClientPoint(context, {enabled: anchor !== undefined, x: anchor?.x, y: anchor?.y});
  const dismiss = useDismiss(context, {outsidePressEvent: 'pointerdown', escapeKey: false});
  const accessibleRole = useRole(context, {role: role === 'toolbar' ? 'dialog' : role});
  const {getReferenceProps, getFloatingProps} = useInteractions([hover, click, clientPoint, dismiss, accessibleRole]);
  const {isMounted, state, visible, reduced} = useFloatingSurfacePresence(context, isPositioned, 'anchored');
  useLayoutEffect(() => {
    const handoff = focusHandoff.current, panel = refs.floating.current;
    const revision = ++handoff.revision;
    let focusFrame = 0;
    if (!isMounted) handoff.pending = false;
    if (!open && handoff.open && panel) {
      handoff.pending = true;
      handoff.previous = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
        ? document.activeElement : null;
    }
    handoff.open = open;
    if (open && isPositioned && handoff.pending && autofocus && !pointerOpening) {
      // The focus manager returns focus in a microtask, then queues its initial
      // focus for the next frame. A retained reopen must follow both operations;
      // its portaled controls can still have temporary tabindex=-1 in between.
      queueMicrotask(() => {
        if (handoff.revision !== revision || panel === null || !panel.isConnected) return;
        focusFrame = requestAnimationFrame(() => {
          if (handoff.revision !== revision || !panel.isConnected) return;
          handoff.pending = false;
          const active = document.activeElement;
          if (active === document.body || active === panel || active === refs.domReference.current || active === returnFocusRef?.current) {
            focusDialogInitialElement(panel, initialFocusRef?.current ?? handoff.previous);
          }
        });
      });
    }
    return () => { handoff.revision += 1; cancelAnimationFrame(focusFrame); };
  }, [open, isMounted, isPositioned, autofocus, pointerOpening, refs.floating, refs.domReference, returnFocusRef, initialFocusRef]);
  useAnchoredSurfaceMotion({frameRef, surfaceRef, referenceRef: refs.domReference, anchor,
    mounted: isMounted, visible, phase: state, reduced, position: renderedPosition.styles.transform});
  useMenuHighlight({surfaceRef, present: isMounted && visible, open: open && visible, reduced});

  return <>
    {renderTrigger?.({...getReferenceProps({
      onMouseEnter(): void {
        referenceHovered.current = true;
      },
      onMouseLeave(): void {
        referenceHovered.current = false;
        setHoverDismissed(false);
      },
      onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
        if (!openOnArrowDown || event.key !== 'ArrowDown' || event.defaultPrevented || ime.shouldIgnoreKeyDown(event)) return;
        event.preventDefault();
        setPointerOpening(false);
        if (open) {
          const first = initialFocusRef?.current ?? refs.floating.current?.querySelector<HTMLElement>('input, button:not(:disabled)');
          first?.focus();
        } else onOpenChange(true);
      },
      onCompositionStartCapture: ime.onCompositionStart,
      onCompositionEndCapture: ime.onCompositionEnd
    }), ref: setReference, type: 'button'})}
    {isMounted ? <FloatingPortal root={dialogRoot ?? undefined}>
      <FloatingFocusManager context={context} modal={false} disabled={!open || !isPositioned}
        initialFocus={autofocus && !pointerOpening ? initialFocusRef ?? 0 : -1} returnFocus={restoreFocus && !pointerOpening && (returnFocusRef ?? true)}>
        <div ref={refs.setFloating}
          {...getFloatingProps({
            ...(id === undefined ? {} : {id}),
            ...(role === 'toolbar' ? {role} : {}),
            onCompositionStartCapture: ime.onCompositionStart,
            onCompositionEndCapture: ime.onCompositionEnd,
            onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
              if ((role !== 'menu' && role !== 'listbox') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
                event.defaultPrevented || ime.shouldIgnoreKeyDown(event)) return;
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
                role === 'listbox' ? '[role="option"]' : '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
              )).filter(element => !element.matches(':disabled, [aria-disabled="true"]') && element.getClientRects().length > 0);
              if (items.length === 0) return;
              const index = items.findIndex(element => element === document.activeElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (index + 1) % items.length
                  : index < 0 ? items.length - 1 : (index + items.length - 1) % items.length;
              event.preventDefault();
              items[next]?.focus({preventScroll: role !== 'listbox'});
            }
          })}
          id={id ?? context.floatingId}
          role={role}
          className="anchored-popover-position"
          aria-label={label}
          aria-labelledby={undefined}
          aria-hidden={!open || undefined}
          inert={!open}
          data-testid={testId}
          data-state={state}
          data-motion-reduced={reduced}
          data-placement={renderedPosition.placement}
          style={{...renderedPosition.styles, zIndex: OVERLAY_Z_INDEX.dialog, visibility: visible ? undefined : 'hidden'}}
        >
          <div ref={frameRef} className="anchored-popover-frame" aria-hidden="true" />
          <div ref={surfaceRef} className={`anchored-popover-surface ${className ?? ''}`}>{children}</div>
        </div>
      </FloatingFocusManager>
    </FloatingPortal> : null}
  </>;
}
