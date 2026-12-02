import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { captureDialogOpener, focusDialogInitialElement, restoreDialogFocus, trapDialogTabFocus } from './focus-trap';
import { hasOpenDialog, popOverlay, pushOverlay, topModalOverlayId, topOverlayId, type OverlayLayer } from './overlay-stack';

export { overlayStackDepth, topOverlayId } from './overlay-stack';

/**
 * Overlay behaviour: focus trap, Escape layering, focus restore, background
 * inertness.
 *
 * Extracted from `ModalShell` so the rules can be reasoned about on their own,
 * and so a future non-modal overlay can opt into the same guarantees.
 *
 * ## Layering rules
 *
 * These interactions key off the shared stack in `overlay-stack.ts`, which is what
 * makes stacked overlays behave:
 *
 *   - **Escape** closes only the top layer (sequential case).
 *   - **Tab** is trapped only by the top layer. Without this, every open
 *     overlay's listener would refocus *its own* first element and Tab
 *     would ping-pong instead of advancing.
 *   - **Focus containment** belongs to the top modal even while one of its
 *     non-modal descendants owns keyboard input.
 *   - **`aria-hidden` on `#root`** follows modal semantics, not keyboard ownership:
 *     ambient drawers and non-modal popovers keep the page accessible.
 *
 * The stack is layered rather than strictly ordered by open time — see that module's
 * header for the covered dropdown this fixes.
 *     out of order: the first closer restores `null` while the second is still
 *     open, and the second then leaves `#root` permanently hidden from
 *     assistive technology.
 *
 * ## Focus *return* is deliberately not here
 *
 * Stack and keyboard ownership follow logical `open`. Focus return lives in
 * `OverlayFocusRestore`: live presence returns focus when interaction ends,
 * while real unmount still handles a parent removing an open overlay. A
 * finished return attempt is remembered so visual removal cannot steal focus.
 */

export type OverlayBehaviorOptions = {
  open: boolean;
  panelRef: RefObject<HTMLElement | null>;
  onRequestClose: () => void;
  /** Consulted before every close path; returning false vetoes the close. */
  canClose: () => boolean;
  initialFocusRef?: RefObject<HTMLElement | null> | undefined;
  /** Stable id used for stack ordering. */
  overlayId: string;
  /** Which layer this overlay lives in; see `overlay-stack.ts`. Defaults to `dialog`. */
  layer?: OverlayLayer;
  /** Whether Roc manages aria-hidden on #root. A modal primitive can own it instead. */
  inertBackground?: boolean;
  /** Modal semantics, independent of who manages aria-hidden. Defaults to inertBackground. */
  modal?: boolean;
  /** Set false when a primitive owns focus/Tab; captureEscape can still assign Escape to Roc. */
  manageFocus?: boolean;
  /** Own Escape before a primitive's document listener; focus and Tab can remain delegated. */
  captureEscape?: boolean;
  /** A responsive pane keeps an already focused editor when becoming a drawer. */
  preserveFocus?: boolean;
};

export function useOverlayBehavior({
  open,
  panelRef,
  onRequestClose,
  canClose,
  initialFocusRef,
  overlayId,
  layer = 'dialog',
  inertBackground = true,
  modal = inertBackground,
  manageFocus = true,
  captureEscape = false,
  preserveFocus = false
}: OverlayBehaviorOptions): void {
  // Keep the latest callbacks reachable from a listener installed once per open.
  const closeRef = useRef(onRequestClose);
  const canCloseRef = useRef(canClose);
  const composingRef = useRef(false);
  closeRef.current = onRequestClose;
  canCloseRef.current = canClose;

  // FocusScope can autofocus during passive effects before a primitive has rerendered its
  // highest-layer keyboard listener. Register ownership before that focus handoff.
  useLayoutEffect(() => {
    if (!open) {
      return;
    }

    const hadDialog = hasOpenDialog();
    pushOverlay(overlayId, layer, modal);

    const root = document.getElementById('root');
    // Only modal layers make the app inert. A non-modal popover owns keyboard input
    // without preventing a later modal from acquiring background accessibility.
    if (inertBackground && !hadDialog && hasOpenDialog() && root !== null) {
      root.setAttribute('aria-hidden', 'true');
    }

    let compositionTimer: number | undefined;
    const onCompositionStart = (): void => {
      window.clearTimeout(compositionTimer);
      composingRef.current = true;
    };
    const onCompositionEnd = (): void => {
      compositionTimer = window.setTimeout(() => {composingRef.current = false;}, 0);
    };
    const onEscape = (event: KeyboardEvent): void => {
      // Bubbling lets nested controls refuse Escape before their parent.
      if (event.key !== 'Escape' || event.isComposing || composingRef.current || event.defaultPrevented || topOverlayId() !== overlayId) return;
      event.preventDefault();
      event.stopPropagation();
      if (canCloseRef.current()) closeRef.current();
    };
    window.addEventListener('compositionstart', onCompositionStart, true);
    window.addEventListener('compositionend', onCompositionEnd, true);
    // Install before passive autofocus: a nested confirmation can receive a
    // key from its first focus event, before its own focus effect completes.
    const ownsEscape = captureEscape || manageFocus;
    if (ownsEscape) window.addEventListener('keydown', onEscape, captureEscape);
    return () => {
      if (ownsEscape) window.removeEventListener('keydown', onEscape, captureEscape);
      window.removeEventListener('compositionstart', onCompositionStart, true);
      window.removeEventListener('compositionend', onCompositionEnd, true);
      window.clearTimeout(compositionTimer);
      composingRef.current = false;
      popOverlay(overlayId);
      // Only re-expose the app once no modal is layered on it any more.
      if (inertBackground && !hasOpenDialog() && root !== null) {
        root.removeAttribute('aria-hidden');
      }
    };
  }, [open, overlayId, layer, inertBackground, modal, captureEscape, manageFocus]);

  useEffect(() => {
    if (!open || !manageFocus) return;
    const panel = panelRef.current;
    if (topOverlayId() === overlayId && panel !== null && !(preserveFocus && panel.contains(document.activeElement))) {
      focusDialogInitialElement(panel, initialFocusRef?.current ?? null);
    }
    let lastFocused = document.activeElement instanceof HTMLElement && panel?.contains(document.activeElement)
      ? document.activeElement : null;
    let restoringFocus = false;
    const onFocusIn = (event: FocusEvent): void => {
      if (!modal || topModalOverlayId() !== overlayId || restoringFocus) return;
      const current = panelRef.current;
      if (current === null) return;
      if (event.target instanceof HTMLElement && current.contains(event.target)) {
        lastFocused = event.target;
        return;
      }
      // Async receipts can focus their background owner after a modal opens.
      // Keep the user's editing target; the helper rejects removed/disabled nodes.
      restoringFocus = true;
      try {
        focusDialogInitialElement(current, lastFocused ?? initialFocusRef?.current ?? null);
        lastFocused = document.activeElement instanceof HTMLElement && current.contains(document.activeElement)
          ? document.activeElement : null;
      } finally {
        restoringFocus = false;
      }
    };

    const onTabKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing || composingRef.current) return;
      if (topOverlayId() !== overlayId) return;
      const current = panelRef.current;
      if (current !== null) trapDialogTabFocus(current, event);
    };

    window.addEventListener('keydown', onTabKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onTabKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [open, overlayId, panelRef, initialFocusRef, manageFocus, preserveFocus, modal]);
}

/**
 * Captures one opener per interactive lifetime, including StrictMode replay.
 * Presence ends interaction before visual exit; real unmount is the fallback
 * when the parent removes a still-open overlay.
 *
 * `returnFocusSelector` exists because the opener is not always what the user last
 * focused: the settings centre also opens from the native `⌘,` menu accelerator, where
 * `document.activeElement` is the body and focus would land nowhere. When the selector
 * matches nothing the captured opener wins.
 */
export function OverlayFocusRestore({ returnFocusSelector, restoreWhen, panelRef, present = true }: {
  returnFocusSelector?: string | undefined;
  restoreWhen?: () => boolean;
  panelRef?: RefObject<HTMLElement | null>;
  present?: boolean;
}): null {
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  const wasPresentRef = useRef(false);
  const restoreAttemptedRef = useRef(false);
  const restoreWhenRef = useRef(restoreWhen);
  restoreWhenRef.current = restoreWhen;

  useEffect(() => {
    // Runs before `useOverlayBehavior`'s effect (child effects fire first), so the
    // opener is still the focused element when it is captured.
    if (present && !wasPresentRef.current) {
      openerRef.current =
        returnFocusSelector === undefined
          ? captureDialogOpener()
          : document.querySelector<HTMLElement>(returnFocusSelector) ?? captureDialogOpener();
      restoreAttemptedRef.current = false;
    }
    wasPresentRef.current = present;
    // StrictMode replays effects and detaches refs while keeping the panel DOM.
    const panel = panelRef?.current;
    const restore = (): void => {
      if (openerRef.current === undefined || restoreAttemptedRef.current || !(restoreWhenRef.current?.() ?? true)) return;
      restoreAttemptedRef.current = true;
      restoreDialogFocus(openerRef.current);
    };
    if (!present) {
      restore();
      // A nested opener can be inside a closing parent. Never retry that old
      // return after the parent has reopened and acquired a new focus target.
      restoreAttemptedRef.current = true;
    }

    return () => {
      if (panel?.isConnected) return;
      restore();
    };
  }, [returnFocusSelector, panelRef, present]);

  return null;
}
