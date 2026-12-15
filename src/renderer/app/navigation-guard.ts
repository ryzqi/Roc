import type { AppRoute } from './routes';

export const BEFORE_NAVIGATE = 'roc:before-navigate';
type Decision = {show: (resume: () => void) => void; dismiss: () => void};
export type NavigationRequest = {
  next: AppRoute;
  source: 'route' | 'window';
  /** Async work can start immediately. Only one editor may ask for a decision at a time. */
  defer: () => () => void;
  confirm: (show: Decision['show'], dismiss: Decision['dismiss']) => void;
  cancel: () => void;
  isCurrent: () => boolean;
};

let active: NavigationRequest | null = null;

export function cancelNavigation(): void {
  active?.cancel();
}

/** Each editor releases only its own turn. A newer destination retires the entire queue. */
export function requestNavigation(
  next: AppRoute, proceed: () => void, onCancel?: () => void, source: NavigationRequest['source'] = 'route'
): void {
  cancelNavigation();
  const queue: Decision[] = [];
  let current: Decision | undefined;
  let waiting = 0;
  let dispatched = false;
  const advance = (): void => {
    if (!dispatched || active !== request || current) return;
    if (event.defaultPrevented) return request.cancel();
    const decision = queue.shift();
    if (decision) {
      current = decision;
      decision.show(() => {
        if (current !== decision) return;
        current = undefined;
        advance();
      });
    } else if (waiting === 0) {
      active = null;
      proceed();
    }
  };
  const request: NavigationRequest = {
    next,
    source,
    isCurrent: () => active === request && !event.defaultPrevented,
    cancel: () => {
      if (active !== request) return;
      active = null;
      current?.dismiss();
      onCancel?.();
    },
    confirm: (show, dismiss) => {
      queue.push({show, dismiss});
    },
    defer: () => {
      waiting++;
      let resumed = false;
      return () => {
        if (resumed) return;
        resumed = true;
        waiting--;
        advance();
      };
    }
  };
  active = request;
  const event = new CustomEvent<NavigationRequest>(BEFORE_NAVIGATE, {cancelable: true, detail: request});
  window.dispatchEvent(event);
  dispatched = true;
  advance();
}
