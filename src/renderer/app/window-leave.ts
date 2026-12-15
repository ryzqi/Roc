import type { RocPreloadApi } from '../../shared/ipc';
import { cancelNavigation, requestNavigation } from './navigation-guard';
import { parseAppRoute } from './routes';

/** Unidentified native unloads still run each editor's synchronous veto. */
export function installWindowLeaveGuard(bridge: RocPreloadApi['window']): void {
  let pending: string | null = null;
  bridge.onLeave(({id, step}) => {
    if (step === 'cancel') {
      if (pending === id) {
        pending = null;
        cancelNavigation();
      }
      return;
    }
    const reply = (allowed: boolean): void => {
      if (pending !== id) return;
      if (!allowed || step === 'verify') pending = null;
      void bridge.replyToLeave({id, step, allowed});
    };
    if (step === 'verify') {
      reply(window.dispatchEvent(new Event('beforeunload', {cancelable: true})));
      return;
    }
    pending = id;
    // Exiting the document leaves every project surface. No route is actually written.
    requestNavigation(parseAppRoute(new URLSearchParams()), () => reply(true), () => reply(false), 'window');
  });
  void bridge.replyToLeave({step: 'ready'});
}
