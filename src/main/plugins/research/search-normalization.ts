import type {Database} from 'better-sqlite3';
import {Converter} from 'opencc-js/t2cn';
import {pinyin} from 'pinyin-pro';

let simplify: ReturnType<typeof Converter> | undefined;
const han = /\p{Script=Han}/u;
const dashes = /[\p{Dash_Punctuation}\u2212]/gu;
const cacheEntries = 2_048;
const cacheBytes = 8 * 1024 * 1024;
export const searchNormalizationLimits = {
  projectionCharacters: 32_768, queryCharacters: 4_000, cacheEntries, cacheBytes
} as const;

type PhoneticProjection = {full: string; initials?: string};
type Projection = {
  folded: string;
  canonical: string;
  compact: string;
  phonetic?: PhoneticProjection;
};
type CacheEntry = {projection: Projection; bytes: number; phoneticKey?: string};
type SharedPhonetic = {key: string; projection: PhoneticProjection; references: number; bytes: number};

/** Content-keyed projections never cache permissions, document identities or search results. */
class ProjectionCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly phonetics = new Map<string, SharedPhonetic>();
  private bytes = 0;

  get(text: string): Projection {
    const cached = this.cached(text);
    if (cached) return cached;
    const folded = fold(text);
    // Opening a workspace or searching ASCII does not build the Han dictionary.
    const canonical = han.test(folded) ? (simplify ??= Converter({from: 't', to: 'cn'}))(folded) : folded;
    const projection: Projection = {folded, canonical, compact: compact(canonical)};
    // Short ASCII keys/queries are cheap to fold and must not evict costly metadata projections.
    if (text.length > 64 || han.test(folded)) this.store(text, projection);
    return projection;
  }

  phonetic(text: string, projection: Projection, pattern: keyof PhoneticProjection): string {
    const cached = projection.phonetic?.[pattern];
    if (cached !== undefined) return cached;
    const options = {toneType: 'none', type: 'array', nonZh: 'consecutive', v: true} as const;
    // Decimal digits are literal barriers, never part of a phonetic query or
    // the pinned pinyin dictionary. Reuse equal-width numeric variants within
    // the same LRU budget. Keep the entire string and every character position:
    // pinyin's probability-based segmentation can change even across JSON
    // punctuation, so independently converting Chinese fragments is not safe.
    const template = projection.canonical.replace(/[1-9]/gu, '0');
    // Share only the transliteration, not a second source projection. Aliases
    // live until their final source is evicted and count toward the same byte
    // budget, so distinct titles retain the original whole-document capacity.
    projection.phonetic ??= this.phonetics.get(template)?.projection ?? {
      full: compact(pinyin(template, options).join(''))
    };
    if (pattern === 'initials' && projection.phonetic.initials === undefined) {
      projection.phonetic.initials = compact(pinyin(template, {...options, pattern: 'first'}).join(''));
    }
    this.store(text, projection, template);
    return projection.phonetic[pattern]!;
  }

  private cached(text: string): Projection | undefined {
    const cached = this.entries.get(text);
    if (!cached) return undefined;
    this.entries.delete(text);
    this.entries.set(text, cached);
    return cached.projection;
  }

  private store(text: string, projection: Projection, phoneticKey?: string): void {
    this.remove(text);
    // JS strings use up to two bytes per code unit. Include keys and every retained projection.
    const size = 2 * (text.length + projection.folded.length + projection.canonical.length + projection.compact.length);
    const shared = phoneticKey === undefined ? undefined : this.phonetics.get(phoneticKey);
    const phoneticSize = phoneticKey === undefined ? 0
      : 2 * (phoneticKey.length + projection.phonetic!.full.length + (projection.phonetic!.initials?.length ?? 0));
    if (shared) {
      // Initials are added lazily to the shared object. Charge them once even
      // when another retained source already references that object.
      this.bytes += phoneticSize - shared.bytes;
      shared.bytes = phoneticSize;
    }
    if (size + phoneticSize <= cacheBytes) {
      this.entries.set(text, {projection, bytes: size, phoneticKey: shared?.key ?? phoneticKey});
      this.bytes += size;
      if (phoneticKey !== undefined) {
        if (shared) shared.references++;
        else {
          this.phonetics.set(phoneticKey, {key: phoneticKey, projection: projection.phonetic!, references: 1, bytes: phoneticSize});
          this.bytes += phoneticSize;
        }
      }
    }
    while (this.entries.size > cacheEntries || this.bytes > cacheBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
  }

  private remove(text: string): void {
    const entry = this.entries.get(text);
    if (!entry) return;
    this.entries.delete(text);
    this.bytes -= entry.bytes;
    if (entry.phoneticKey !== undefined) {
      const shared = this.phonetics.get(entry.phoneticKey)!;
      if (--shared.references === 0) {
        this.phonetics.delete(entry.phoneticKey);
        this.bytes -= shared.bytes;
      }
    }
  }
}

const projections = new ProjectionCache();
const registered = new WeakSet<Database>();

function fold(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\u00ad/gu, '').replace(dashes, '-').replace(/\s+/gu, ' ').trim();
}
function compact(value: string): string {
  return value.replace(/[-\s]/gu, '');
}
function phoneticQuery(value: string): string | null {
  // Tone marks and ü/v are spelling variants. Punctuation remains literal in every matching path.
  const plain = value.normalize('NFD').replace(/u\u0308/gu, 'v').replace(/\p{Mark}/gu, '');
  if (!/^[a-zv\s-]+$/u.test(plain)) return null;
  const key = compact(plain);
  return key.length >= 2 ? key : null;
}

/**
 * Read-time lexical tolerance, ordered below literal matches. Original bytes and stored indexes
 * remain untouched; '%'/'_'/'\\' keep their literal meaning rather than becoming wildcards.
 */
export function searchMatchScore(text: string, query: string, allowPhonetic = true): number {
  // Scientific/library contracts cap queries below this. Legacy oversized keyword requests still
  // use their existing literal FTS path, rather than creating unbounded tolerant projections.
  if (query.length > searchNormalizationLimits.queryCharacters) return 0;
  const needle = projections.get(query);
  if (!needle.folded) return 0;
  const overlap = Math.max(64, query.length + 64);
  const stride = searchNormalizationLimits.projectionCharacters - overlap;
  let score = 0;
  for (let offset = 0; offset < text.length; offset += stride) {
    const window = text.slice(offset, offset + searchNormalizationLimits.projectionCharacters);
    score = Math.max(score, projectionScore(window, needle, allowPhonetic));
    if (score === 4) return score;
  }
  return score;
}

function projectionScore(text: string, needle: Projection, allowPhonetic: boolean): number {
  const source = projections.get(text);
  if (source.folded.includes(needle.folded)) return 4;
  if (source.canonical.includes(needle.canonical)) return 3;
  if (needle.compact && source.compact.includes(needle.compact)) return 2;
  const phonetic = allowPhonetic ? phoneticQuery(needle.canonical) : null;
  if (phonetic === null || !han.test(source.canonical)) return 0;
  if (projections.phonetic(text, source, 'full').includes(phonetic)) return 1;
  // Initials are useful for short abbreviations, but a single letter would match almost everything.
  return phonetic.length <= 8 && projections.phonetic(text, source, 'initials').includes(phonetic) ? 1 : 0;
}

/** Preserve OR-term retrieval while trying an entire spaced pinyin/compound query first. */
export function searchTerms(query: string): string[] {
  return [...new Set([query.trim(), ...query.trim().split(/\s+/u)])].filter(Boolean).slice(0, 33);
}

export function searchTermsScore(text: string, terms: readonly string[]): number {
  return terms.reduce((score, term, index) => Math.max(score,
    searchMatchScore(text, term, index === 0 || term.length <= searchNormalizationLimits.queryCharacters &&
      (phoneticQuery(fold(term))?.length ?? 0) >= 4)), 0);
}

/** Registered on every connection, including the read-only query worker, without schema changes. */
export function registerSearchFunctions(db: Database): void {
  if (registered.has(db)) return;
  db.function('roc_search_match', {deterministic: true}, (text: unknown, query: unknown) =>
    typeof text === 'string' && typeof query === 'string' ? searchMatchScore(text, query) : 0);
  db.function('roc_search_terms', {deterministic: true}, (text: unknown, serialized: unknown) => {
    if (typeof text !== 'string' || typeof serialized !== 'string') return 0;
    const terms: unknown = JSON.parse(serialized);
    return Array.isArray(terms) && terms.every((term): term is string => typeof term === 'string')
      ? searchTermsScore(text, terms) : 0;
  });
  registered.add(db);
}
