import { ipcChannels } from '../../shared/ipc';
import { isRecord } from '../../shared/records';
import { withLogContext, type LogCorrelation } from '../services/log-record';
import { parseIpcRequestArgs, parseIpcResult } from '../../shared/ipc-registry';
import type { IpcResult } from '../../shared/types';
import { toRocError } from '../services/errors';

// Keep channel-specific payload types while storing handlers behind one IPC registry shape.
export type IpcMainHandler = {
  handle(...args: unknown[]): Promise<IpcResult<unknown>> | IpcResult<unknown>;
}['handle'];
export type TimedHandle = (channel: string, handler: IpcMainHandler) => void;

export async function executeIpcRequest(
  channel: string,
  event: unknown,
  args: unknown[],
  handler: IpcMainHandler,
  onCorrelation?: (correlation: LogCorrelation) => void
): Promise<IpcResult<unknown>> {
  try {
    const parsedArgs = parseIpcRequestArgs(channel, args);
    const correlation = readIpcRunCorrelation(channel, parsedArgs[0], 'request');
    onCorrelation?.(correlation);
    return await withLogContext(correlation, async () => {
      try {
        return parseIpcResult(channel, await handler(event, ...parsedArgs));
      } catch (error) {
        return toIpcError(channel, error);
      }
    });
  } catch (error) {
    return toIpcError(channel, error);
  }
}

function toIpcError(channel: string, error: unknown): IpcResult<never> {
  return { ok: false, error: toRocError(error, {
    service: 'ipc', component: 'executeIpcRequest', metadata: { channel }
  }) };
}

export function readIpcRunCorrelation(channel: string, value: unknown, direction: 'request' | 'response'): LogCorrelation {
  if (!channel.startsWith('roc:chat:')) return {};
  const isIdentifier = (id: unknown): id is string =>
    typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(id);
  if (direction === 'request' && channel === ipcChannels.chatCancelRun && isIdentifier(value)) return { runId: value };
  if (!isRecord(value)) return {};
  return {
    ...(isIdentifier(value.runId) ? { runId: value.runId } : {}),
    ...(isIdentifier(value.threadId) ? { threadId: value.threadId } : {})
  };
}
