import {useContext, useId, useLayoutEffect, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject} from 'react';
import {
  autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, size,
  safePolygon, useHover, useClick, useClientPoint, useDismiss, useFloating, useInteractions, useRole,
  type Placement
} from '@floating-ui/react';
import {DialogPopoverRoot} from './dialog-popover-root';
import {OVERLAY_Z_INDEX} from './overlay-stack';
import {useOverlayBehavior} from './use-overlay-behavior';
import {useFloatingSurfacePresence} from './use-floating-surface-presence';
import {useViewSelected} from '../shared/view-activity';
import './anchored-popover.css';

export type AnchoredPopoverTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref: (element: HTMLButtonElement | null) => void;
};

type PopoverContentProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
  placement = 'bottom-end', role = 'dialog', returnFocusRef, initialFocusRef, id, autofocus = true, restoreFocus = true, inlineBoundarySelector
}: AnchoredPopoverProps): React.JSX.Element {
  const dialogRoot = useContext(DialogPopoverRoot);
  const selected = useViewSelected();
  const open = requestedOpen && selected;
  useLayoutEffect(() => {
    if (!selected && requestedOpen) onOpenChange(false);
  }, [selected, requestedOpen, onOpenChange]);
  const overlayId = useId();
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
    if (!inlineBoundarySelector) return undefined;
    const trigger = reference instanceof Element ? reference : reference.contextElement;
    const box = trigger?.closest(inlineBoundarySelector)?.getBoundingClientRect();
    if (!box) return undefined;
    const left = Math.max(0, box.left);
    const right = Math.min(window.innerWidth, box.right);
    return new DOMRect(left, 0, Math.max(0, right - left), window.innerHeight);
  };
  const {refs, floatingStyles, context, placement: resolvedPlacement, isPositioned, update} = useFloating({
    open,
    onOpenChange,
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(metrics.gap),
      flip(({elements}) => ({padding: gutterFor(), boundary: collisionBoundary(elements.reference)})),
      shift(({elements}) => ({padding: gutterFor(), boundary: collisionBoundary(elements.reference), crossAxis: true})),
      size(({elements}) => ({
        padding: gutterFor(),
        boundary: collisionBoundary(elements.reference),
        apply({availableWidth, availableHeight, elements}) {
          elements.floating.style.setProperty('--anchored-available-width', `${Math.max(0, availableWidth)}px`);
          elements.floating.style.setProperty('--anchored-available-height', `${Math.max(0, availableHeight)}px`);
        }
      }))
    ]
  });
  useLayoutEffect(() => {
    // Exit transitions retain the same DOM refs. Reopening must position again
    // even when autoUpdate sees no reference or geometry change.
    if (open) update();
  }, [open, update]);
  useOverlayBehavior({
    open, panelRef: refs.floating, overlayId, layer: 'dialog', modal: false,
    inertBackground: false, manageFocus: false, captureEscape: true,
    onRequestClose: () => onOpenChange(false), canClose: () => true
  });
  const setReference = refs.setReference;
  useLayoutEffect(() => {
    if (renderTrigger === undefined) setReference(returnFocusRef?.current ?? null);
  }, [renderTrigger, returnFocusRef, setReference, open]);

  const click = useClick(context, {enabled: renderTrigger !== undefined});
  const hover = useHover(context, {
    enabled: role === 'menu' && renderTrigger !== undefined && anchor === undefined,
    mouseOnly: true,
    delay: {open: 180, close: 240},
    handleClose: safePolygon({buffer: 4, requireIntent: false})
  });
  const clientPoint = useClientPoint(context, {enabled: anchor !== undefined, x: anchor?.x, y: anchor?.y});
  const dismiss = useDismiss(context, {outsidePressEvent: 'pointerdown', escapeKey: false});
  const accessibleRole = useRole(context, {role: role === 'toolbar' ? 'dialog' : role});
  const {getReferenceProps, getFloatingProps} = useInteractions([hover, click, clientPoint, dismiss, accessibleRole]);
  const {isMounted, state, visible, reduced} = useFloatingSurfacePresence(context, isPositioned, 'popover');

  return <>
    {renderTrigger?.({...getReferenceProps(), ref: setReference, type: 'button'})}
    {isMounted ? <FloatingPortal root={dialogRoot ?? undefined}>
      <FloatingFocusManager context={context} modal={false} disabled={!open || !isPositioned}
        initialFocus={autofocus ? initialFocusRef ?? 0 : -1} returnFocus={restoreFocus && (returnFocusRef ?? true)}>
        <div ref={refs.setFloating}
          {...getFloatingProps({
            ...(id === undefined ? {} : {id}),
            ...(role === 'toolbar' ? {role} : {}),
            onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
              if ((role !== 'menu' && role !== 'listbox') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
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
          data-placement={resolvedPlacement}
          style={{...floatingStyles, zIndex: OVERLAY_Z_INDEX.dialog, visibility: visible ? undefined : 'hidden'}}
        >
          <div className={`anchored-popover-surface ${className ?? ''}`}>{children}</div>
        </div>
      </FloatingFocusManager>
    </FloatingPortal> : null}
  </>;
}
