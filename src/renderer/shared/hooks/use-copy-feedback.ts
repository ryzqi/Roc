import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Copy-to-clipboard with a short "已复制" confirmation.
 *
 * The legacy shell grew several near-identical copies of this; one hook keeps
 * the failure path (clipboard denied) visible instead of silently doing
 * nothing.
 */

export type CopyFeedback = {
  copied: boolean;
  pending: boolean;
  error: string | null;
  copy: (value: string) => Promise<boolean>;
};

export function useCopyFeedback(resetAfterMs = 2500): CopyFeedback {
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const generation = useRef(0);
  const mounted = useRef(false);

  useEffect(
    () => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        generation.current++;
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      };
    },
    []
  );

  const copy = useCallback(
    async (value: string): Promise<boolean> => {
      const request = ++generation.current;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      setPending(true);
      setCopied(false);
      setError(null);
      let succeeded = false;
      try {
        await navigator.clipboard.writeText(value);
        if (!mounted.current || request !== generation.current) return false;
        setCopied(true);
        setError(null);
        succeeded = true;
      } catch {
        if (!mounted.current || request !== generation.current) return false;
        setCopied(false);
        setError('剪贴板不可用，请手动复制。');
      }
      setPending(false);
      timerRef.current = window.setTimeout(() => {
        if (mounted.current && request === generation.current) setCopied(false);
        timerRef.current = null;
      }, resetAfterMs);
      return succeeded;
    },
    [resetAfterMs]
  );

  return { copied, pending, error, copy };
}
