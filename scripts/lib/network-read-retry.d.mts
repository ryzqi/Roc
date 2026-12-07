export class HttpReadError extends Error {
  readonly status: number;
  readonly retryAfter: string | number | string[] | null | undefined;
  constructor(status: number, headers: Headers | Record<string, string | string[] | undefined>, message?: string);
}

export function retryNetworkRead<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options?: {signal?: AbortSignal; timeoutMs?: number}
): Promise<T>;

export function fetchBytes(
  url: string,
  options?: {headers?: HeadersInit; signal?: AbortSignal; timeoutMs?: number}
): Promise<Buffer>;

export function withScriptSignal<T>(operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>;
