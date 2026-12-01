import { useCallback, useId, useRef, type ReactNode, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {captureDialogOpener, focusDialogInitialElement, restoreDialogFocus} from './focus-trap';
import {DialogPopoverRoot} from './dialog-popover-root';
import { AnimatePresence, useIsPresent } from 'motion/react';
import * as motion from 'motion/react-m';
import { X } from 'lucide-react';
import { OverlayMotionSurface } from './OverlayMotionSurface';
import { useOverlayBehavior, OverlayFocusRestore } from './use-overlay-behavior';
import { OVERLAY_Z_INDEX, type OverlayLayer } from './overlay-stack';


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
    <OverlayFocusRestore present={present} returnFocusSelector={returnFocusSelector} panelRef={panelRef} />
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
  beforeClose,
  closeDisabled = false,
  closeOnBackdrop = true,
  bodyPadding = 'default',
  hideHeader = false,
  layer = 'dialog'
}: ModalShellProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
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
  const openRef = useRef(open);
  openRef.current = open;

  const close = (): void => {
    if (!openRef.current || !canClose()) {
      return;
    }
    onClose();
  };

  // Roc orders nested modal and nonmodal Escape ownership across portals.
  // Radix owns the focus trap and modal semantics.
  useOverlayBehavior({
    open: open && !embedded, panelRef, overlayId, layer, onRequestClose: close,
    canClose: () => true, inertBackground: false, modal: true, manageFocus: false, captureEscape: true
  });

  const titleElement = (className: string): React.JSX.Element => {
    const heading = <h2 id={embedded ? titleId : undefined} className={className}>{title}</h2>;
    return embedded ? heading : <Dialog.Title asChild>{heading}</Dialog.Title>;
  };

  const content = <>
    {hideHeader ? titleElement('sr-only') : (
    <div className="flex shrink-0 items-center gap-2 border-b-[0.5px] border-line-default px-4 py-2">
      {titleElement('min-w-0 flex-1 wrap-anywhere text-balance text-ink-primary text-[length:var(--font-h3-size)]')}
      <button
        type="button"
        onClick={close}
        disabled={closeDisabled}
        aria-label={`关闭${title}`}
        data-testid={testId === undefined ? undefined : `${testId}-close`}
        className="flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted enabled:hover:bg-[var(--overlay-hover)] enabled:hover:text-ink-primary enabled:active:bg-[var(--overlay-active)] disabled:opacity-50"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
    )}

    <div
      id={bodyId}
      ref={bodyRef}
      className={
        bodyPadding === 'none'
          ? 'min-h-0 min-w-0 flex-1 overflow-hidden'
          : 'ui-scroll-region flex-1 px-4 py-3'
      }
    >
      {children}
    </div>

    {footer === undefined ? null : (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t-[0.5px] border-line-default px-4 py-2">
        {footer}
      </div>
    )}
  </>;

  if (embedded) {
    return open ? <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={testId ?? 'overlay'}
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

  return <Dialog.Root open={open} onOpenChange={next => {if (!next) close();}}>
    <Dialog.Portal forceMount>
    <div className="contents">
    {/* Keep the portal mounted while the scrim and panel finish their exit. */}
    <AnimatePresence>
      {open ? (
        <OverlayPresence kind={kind} layer={layer} testId={testId}
          panelRef={panelRef} returnFocusSelector={returnFocusSelector}>
          <Dialog.Overlay asChild forceMount>
          <OverlayMotionSurface kind={kind} scrim
            aria-hidden="true"
            data-testid={testId === undefined ? undefined : `${testId}-scrim`}
            className={
              kind === 'drawer'
                ? 'absolute inset-0 bg-[var(--overlay-backdrop)]'
                : 'absolute inset-0 bg-[var(--overlay-scrim)]'
            }
          />
          </Dialog.Overlay>
          <Dialog.Content asChild forceMount
            aria-describedby={descriptionId ?? bodyId}
            onEscapeKeyDown={event => event.preventDefault()}
            onPointerDownOutside={event => {
              if (!closeOnBackdrop || !openRef.current) event.preventDefault();
            }}
            onOpenAutoFocus={event => {
              event.preventDefault();
              openerRef.current = (returnFocusSelector ? document.querySelector<HTMLElement>(returnFocusSelector) : null)
                ?? captureDialogOpener();
              if (panelRef.current !== null) focusDialogInitialElement(panelRef.current, initialFocusRef?.current ?? null);
            }}
            onCloseAutoFocus={event => {
              event.preventDefault();
              // Closing parent and confirmation together can temporarily leave focus
              // in the parent's exit tree. Retry only if no live control has focus.
              const active = document.activeElement;
              if (!openRef.current && (active === document.body || active?.closest('[data-present="false"]'))) {
                restoreDialogFocus(openerRef.current);
              }
            }}
          >
          <OverlayMotionSurface kind={kind}
            ref={panelRef}
            aria-modal="true"
            data-testid={testId === undefined ? undefined : `${testId}-panel`}
            className={
              kind === 'drawer'
                ? `relative z-10 ml-auto flex h-full max-w-[calc(100vw-var(--shadow-modal-gutter-inline))] flex-col border-l-[0.5px] border-line-default bg-surface-overlay shadow-[var(--shadow-modal)] ${widthClassName ?? 'w-[520px]'}`
                : `relative z-10 row-start-2 mx-auto flex max-h-[min(86vh,calc(100dvh-2*var(--shadow-modal-gutter-block)))] max-w-[min(92vw,calc(100vw-2*var(--shadow-modal-gutter-inline)))] flex-col overflow-clip rounded-window border-[0.5px] border-line-default bg-surface-overlay shadow-[var(--shadow-modal)] ${widthClassName ?? 'w-[680px]'}`
            }
          >
            <DialogPopoverRoot value={panelRef}>{content}</DialogPopoverRoot>
          </OverlayMotionSurface>
          </Dialog.Content>
        </OverlayPresence>
      ) : null}
    </AnimatePresence>
    </div>
    </Dialog.Portal>
  </Dialog.Root>;
}
