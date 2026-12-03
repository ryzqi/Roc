import {DesktopIcon} from '../shared/DesktopIcon';
import { useCallback, useId, useRef, type ReactNode, type RefObject } from 'react';
import {createPortal} from 'react-dom';
import {DialogPopoverRoot} from './dialog-popover-root';
import { AnimatePresence, useIsPresent } from 'motion/react';
import * as motion from 'motion/react-m';
import {X} from 'reicon-react/icons/X';
import {getScrimVariants} from '../shared/motion';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import { OverlayMotionSurface } from './OverlayMotionSurface';
import { useOverlayBehavior, OverlayFocusRestore } from './use-overlay-behavior';
import { hasOpenDialog, OVERLAY_Z_INDEX, type OverlayLayer } from './overlay-stack';


export type OverlayKind = 'modal' | 'drawer';

export type ModalShellProps = {
  open: boolean;
  title: string;
  kind?: OverlayKind;
  /** Reuse the header, guarded close and scrolling body inside a workspace pane. */
  embedded?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** Rendered in a fixed footer, below the scrolling body. */
  footer?: React.ReactNode;
  widthClassName?: string;
  testId?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  descriptionId?: string;
  /** Allows the owning view to preserve its reading position across closing. */
  bodyRef?: RefObject<HTMLDivElement | null>;
  /**
   * Where focus returns when the overlay closes, as a CSS selector.
   *
   * Defaults to the element that opened the overlay. The settings centre passes its gear
   * button because ⌘, arrives from the native menu, where the opener is the document body
   * and focus would otherwise be lost on close. Handled by `OverlayFocusRestore`, which
   * reads live presence inside the animated subtree and returns focus when interaction
   * ends. The remaining exit pixels cannot receive input.
   */
  returnFocusSelector?: string;
  /** Explicit visual origin, including when a native shortcut opens the dialog. */
  motionOriginSelector?: string;
  motionEvent?: 'anchored' | 'modal' | 'drawer';
  /** Return false to keep the overlay open (e.g. unsaved draft confirmation). */
  beforeClose?: () => boolean;
  /** Prevent dismissal while an operation in the overlay is in flight. */
  closeDisabled?: boolean;
  /** Clicking the scrim closes. Set false for destructive flows. */
  closeOnBackdrop?: boolean;
  /**
   * Body padding.
   *
   * `default` is the padded form body every overlay wants. `none` exists for a body
   * that brings its own **columns**: the settings centre's left navigation is a
   * coloured rail that has to reach the panel's edges — inner padding would trap it inside the
   * panel and the
   * rail would stop reading as a rail. A `p-0` override appended to the class list
   * could not be trusted for this: both `p-0` and `px-4` are plain utilities, so order
   * in the attribute decides nothing.
   */
  bodyPadding?: 'default' | 'none';
  /** Content with its own toolbar can supply the visible title and close action. */
  hideHeader?: boolean;
  /**
   * Which layering band the overlay is painted in.
   *
   * `dialog` (default) is every overlay the user opens. `ambient` is for surfaces the
   * *layout* raises on its own — the sidebar and assistant drawers at narrow widths — which
   * belong to the page background and must never paint over a dialog. See
   * `overlay-stack.ts` for the bug this encodes.
   */
  layer?: OverlayLayer;
};

function OverlayScrim({kind, ...props}: React.ComponentProps<typeof motion.div> & {kind: 'anchored' | OverlayKind}) {
  const reduced = useEffectiveReducedMotion();
  return <motion.div {...props} variants={getScrimVariants(kind, reduced)} initial="initial" animate="animate" exit="exit"/>;
}

function OverlayPresence({ kind, layer, testId, panelRef, returnFocusSelector, children }: {
  kind: OverlayKind;
  layer: OverlayLayer;
  testId: string | undefined;
  panelRef: RefObject<HTMLDivElement | null>;
  returnFocusSelector: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  // This component is retained by AnimatePresence and receives its live state.
  const present = useIsPresent();
  return <motion.div
    style={{ zIndex: OVERLAY_Z_INDEX[layer], pointerEvents: present ? undefined : 'none' }}
    className={kind === 'drawer' ? 'fixed inset-0 flex' : 'ui-modal-layout fixed inset-0'}
    data-testid={testId ?? 'overlay'}
    data-overlay-kind={kind}
    data-overlay-layer={layer}
    data-present={present}
    inert={!present}
    aria-hidden={!present || undefined}
  >
    <OverlayFocusRestore present={present} returnFocusSelector={returnFocusSelector} panelRef={panelRef}
      restoreWhen={() => layer === 'dialog' || !hasOpenDialog()} />
    {children}
  </motion.div>;
}

export function ModalShell({
  open,
  title,
  kind = 'modal',
  embedded = false,
  onClose,
  children,
  footer,
  widthClassName,
  testId,
  initialFocusRef,
  bodyRef,
  descriptionId,
  returnFocusSelector,
  motionOriginSelector,
  motionEvent = kind,
  beforeClose,
  closeDisabled = false,
  closeOnBackdrop = true,
  bodyPadding = 'default',
  hideHeader = false,
  layer = 'dialog'
}: ModalShellProps): React.JSX.Element | null {
  // AnimatePresence retains a closing parent's old children. End their
  // interaction too, so a nested dialog cannot intercept the parent's return.
  const ancestorPresent = useIsPresent();
  const interactiveOpen = open && ancestorPresent;
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const overlayId = useId();
  const bodyId = useId();

  const canClose = useCallback(() => !closeDisabled && (beforeClose?.() ?? true), [beforeClose, closeDisabled]);
  /**
   * Live `open`, for handlers that outlive their own render.
   *
   * `AnimatePresence` keeps the exiting subtree mounted with the props it had
   * while open, so `open` inside those closures is stale `true` for the length of
   * the exit; reading the ref is what keeps a stray click from closing twice.
   */
  const openRef = useRef(interactiveOpen);
  openRef.current = interactiveOpen;

  const close = (): void => {
    if (!openRef.current || !canClose()) {
      return;
    }
    onClose();
  };

  const ambient = layer === 'ambient';
  useOverlayBehavior({
    open: interactiveOpen && !embedded, panelRef, overlayId, layer, onRequestClose: close,
    canClose: () => true, inertBackground: !ambient, modal: !ambient, manageFocus: true,
    initialFocusRef
  });

  const titleElement = (className: string): React.JSX.Element => {
    return <h2 id={titleId} className={className}>{title}</h2>;
  };

  const content = <>
    {hideHeader ? titleElement('sr-only') : (
    <div className="flex shrink-0 items-center gap-2 px-4 py-2">
      {titleElement('min-w-0 flex-1 wrap-anywhere text-balance text-ink-primary text-[length:var(--font-h3-size)]')}
      <button
        type="button"
        onClick={close}
        disabled={closeDisabled}
        aria-label={`关闭${title}`}
        data-testid={testId === undefined ? undefined : `${testId}-close`}
        className="flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted enabled:hover:bg-[var(--overlay-hover)] enabled:hover:text-ink-primary enabled:active:bg-[var(--overlay-active)] disabled:opacity-50"
      >
        <DesktopIcon glyph={X} />
      </button>
    </div>
    )}

    <div
      id={bodyId}
      ref={bodyRef}
      className={
        bodyPadding === 'none'
          ? 'min-h-0 min-w-0 flex-1 overflow-hidden'
          : 'ui-scroll-region flex-1 px-6 py-4'
      }
    >
      {children}
    </div>

    {footer === undefined ? null : (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 py-4">
        {footer}
      </div>
    )}
  </>;

  if (embedded) {
    return interactiveOpen ? <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={testId ?? 'overlay'}
      data-presentation="embedded">
      <OverlayFocusRestore returnFocusSelector={returnFocusSelector} panelRef={panelRef} />
      <section ref={panelRef} aria-labelledby={titleId} aria-describedby={bodyId}
        data-testid={testId === undefined ? undefined : `${testId}-panel`}
        className={`flex min-h-0 min-w-0 flex-1 flex-col bg-surface-rail ${widthClassName ?? ''}`}
        style={{width: '100%'}}>
        {content}
      </section>
    </div> : null;
  }

  const scrim = <OverlayScrim kind={motionEvent} aria-hidden="true"
    data-testid={testId === undefined ? undefined : `${testId}-scrim`}
    onClick={closeOnBackdrop ? close : undefined}
    className={kind === 'drawer' ? 'absolute inset-0 bg-[var(--overlay-backdrop)]' : 'absolute inset-0 bg-[var(--overlay-scrim)]'} />;
  const panel = <OverlayMotionSurface kind={kind} motionEvent={motionEvent} panelRef={panelRef}
    originSelector={motionOriginSelector} fallbackOriginSelector={returnFocusSelector}
    id={overlayId}
    role="dialog" aria-modal={!ambient || undefined} aria-labelledby={titleId}
    aria-describedby={descriptionId ?? bodyId}
    tabIndex={-1}
    data-testid={testId === undefined ? undefined : `${testId}-panel`}
    className={kind === 'drawer'
      ? `relative z-10 ml-auto flex h-full max-w-[calc(100vw-var(--shadow-modal-gutter-inline))] flex-col ${widthClassName ?? 'w-[520px]'}`
      : `relative z-10 row-start-2 mx-auto flex max-h-[min(86vh,calc(100dvh-2*var(--shadow-modal-gutter-block)))] max-w-[min(92vw,calc(100vw-2*var(--shadow-modal-gutter-inline)))] flex-col ${widthClassName ?? 'w-[680px]'}`}>
    <DialogPopoverRoot value={panelRef}>{content}</DialogPopoverRoot>
  </OverlayMotionSurface>;

  if (ambient) {
    // The layout can open a drawer behind a live modal. Keep it in the same
    // accessibility subtree as the rest of the background workspace.
    return <AnimatePresence>{interactiveOpen ? <OverlayPresence key="surface" kind={kind} layer={layer} testId={testId}
      panelRef={panelRef} returnFocusSelector={returnFocusSelector}>
      {scrim}{panel}
    </OverlayPresence> : null}</AnimatePresence>;
  }

  return createPortal(<AnimatePresence>
    {interactiveOpen ? <OverlayPresence key="surface" kind={kind} layer={layer} testId={testId}
      panelRef={panelRef} returnFocusSelector={returnFocusSelector}>
      {scrim}{panel}
    </OverlayPresence> : null}
  </AnimatePresence>, document.body);
}
