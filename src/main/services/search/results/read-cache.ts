import { createHash } from 'node:crypto';
import type { WebReadRequest, WebReadResponse } from '../../web-read-contract';
import { webReadResponseSchema } from '../../web-read-result-schema';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export function readRequestHash(request: WebReadRequest): string {
  return createHash('sha256').update(JSON.stringify(canonical(request))).digest('hex');
}

/** Private process memory, bounded by both entry count and bytes; credentials are never cache inputs. */
export class ReadCache {
  private readonly entries = new Map<string, {value: WebReadResponse; storedAt: number; expiresAt: number; bytes: number}>();
  private bytes = 0;
  constructor(private readonly now: () => number = Date.now, private readonly maxBytes = 16 * 1024 * 1024) {}
  get(hash: string, revision: number, request: WebReadRequest): WebReadResponse | null {
    if (request.noCache || request.cacheToleranceSeconds === 0) return null;
    const key = `${revision}:${hash}`, entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now() || this.now() - entry.storedAt >= (request.cacheToleranceSeconds ?? 86400) * 1000) {
      this.remove(key); return null;
    }
    this.entries.delete(key); this.entries.set(key, entry);
    return structuredClone(entry.value);
  }
  set(hash: string, revision: number, value: WebReadResponse): void {
    const result = webReadResponseSchema.parse(value);
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > this.maxBytes) return;
    const key = `${revision}:${hash}`;
    this.remove(key);
    for (const [old, entry] of this.entries) if (entry.expiresAt <= this.now()) this.remove(old);
    while (this.entries.size && (this.entries.size >= 64 || this.bytes + bytes > this.maxBytes)) this.remove(this.entries.keys().next().value!);
    this.entries.set(key, {value: structuredClone(result), storedAt: this.now(), expiresAt: this.now() + (result.ok ? 86400_000 : 30_000), bytes});
    this.bytes += bytes;
  }
  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) { this.bytes -= entry.bytes; this.entries.delete(key); }
  }
}
