import {useCallback, useEffect, useRef, useState} from 'react';
import type {RocClient} from '../../shared/roc-client';
import {useTransientSettingsEditor} from '../settings-editor-guard';

type Reply<T> = {ok: true; data: T} | {ok: false; error: {message: string}};
class SearchSettingsError extends Error {}
function unwrap<T>(reply: Reply<T>): T {
  if (!reply.ok) throw new SearchSettingsError(reply.error.message);
  return reply.data;
}
async function read(client: RocClient) {
  const replies = await Promise.all([
    client.api.search.getSettings(), client.api.search.getStatus(),
    client.api.search.getUsage(), client.api.search.getMetrics()
  ]);
  return {settings: unwrap(replies[0]), status: unwrap(replies[1]),
    usage: unwrap(replies[2]), metrics: unwrap(replies[3])};
}

/** One write owner, no persisted drafts, and no raw transport errors (which can contain input). */
export function useSearchSettings(client: RocClient) {
  const [data, setData] = useState<Awaited<ReturnType<typeof read>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(true);
  const reload = useCallback(async () => {
    const next = await read(client);
    if (mounted.current) setData(next);
  }, [client]);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void read(client).then(next => {if (active) setData(next);}).catch(() => {
      if (active) setError('搜索设置读取失败，请重试。');
    });
    return () => {active = false; mounted.current = false;};
  }, [client]);
  useTransientSettingsEditor({label: '搜索与网络', dirty: false, busy, pendingRef: pending, discard: () => {}});

  const act = async <T,>(operation: () => Promise<Reply<T>>, success?: (value: T) => void,
    message?: string): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true); setError(null); setNotice(null);
    try {
      const value = unwrap(await operation());
      if (!mounted.current) return true;
      // Clear a saved secret before a status refresh that could fail independently.
      success?.(value);
      if (message) setNotice(message);
      try {await reload();} catch {setError('操作已完成，但状态刷新失败。请刷新后查看。');}
      return true;
    } catch (caught) {
      if (mounted.current) setError(caught instanceof SearchSettingsError ? caught.message : '操作失败，请重试。');
      return false;
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const refresh = (): void => {
    void act(async () => ({ok: true, data: null}));
  };
  return {client, data, busy, pending, error, notice, setNotice, act, refresh};
}
export type SearchSettingsController = ReturnType<typeof useSearchSettings>;
