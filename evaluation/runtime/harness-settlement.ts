import { mainResourceActivity, type ResourceActivity } from '../../src/main/services/resource-activity';

/** A worker owns exactly one run. A terminal/interrupt event is published *inside*
 * its pending execution: the next resume must observe the released slot, not
 * race notifications or guess a delay. The host still bounds the whole phase. */
export async function settledHarnessTerminal<T>(notification: Promise<T>, activity: ResourceActivity = mainResourceActivity): Promise<T> {
  const value = await notification;
  if (activity.isActive('agent')) await new Promise<void>(resolve => {
    const unsubscribe = activity.subscribe(() => {
      if (activity.isActive('agent')) return;
      unsubscribe();
      resolve();
    }, 'agent');
  });
  return value;
}
