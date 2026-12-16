import {useCallback, useLayoutEffect, useRef} from 'react';
import {flushSync} from 'react-dom';
import {motionDurationSeconds} from './motion';
import {motionMilliseconds} from './motion-input';
import {useEffectiveReducedMotion} from './motion-preference';
import {claimViewTransitionScope} from './view-transition-scope';
import './shared-navigation.css';

type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
type Part = 'title' | 'frame' | 'body';
export type NavigationElements = Partial<Record<Part, HTMLElement | null>> & {
  anchor?: HTMLElement | null;
  details?: readonly HTMLElement[];
};
type Snapshot = {rect: Rect; opacity: string};
type Word = {element: HTMLElement; rect: Rect; fontSize: number};
type WordSnapshot = Snapshot & {fontSize: number};
type Owner = {identity: string; stop: () => void; discard: () => void;
  sample: () => Partial<Record<Part, Snapshot>>; words: () => Map<string, WordSnapshot>};
let documentOwner: Owner | null = null;
const parts: Part[] = ['frame', 'body', 'title'];
const visible = (element: HTMLElement | null | undefined): element is HTMLElement =>
  rect(element) !== undefined;
function rect(element: HTMLElement | null | undefined): DOMRect | undefined {
  if (!element?.isConnected || element.getClientRects().length === 0) return undefined;
  // ROC-005: Capture shared-navigation endpoints and clipping in transformed viewport coordinates; observer sizes omit their origin and painted scale.
  const bounds = element.getBoundingClientRect();
  return bounds.width > 0 ? bounds : undefined;
}
function titleWords(title: HTMLElement | null | undefined): Map<string, Word> {
  const bounds = rect(title), result = new Map<string, Word>();
  if (!bounds || !title) return result;
  for (const element of title.querySelectorAll<HTMLElement>('[data-navigation-word]')) {
    // ROC-005: Match complete glyph runs to the title's current viewport clip before capture; observer sizes cannot establish word position or wrapping.
    const word = element.getBoundingClientRect();
    // A word split by overflow-wrap, or clipped by ellipsis, remains in the
    // title capture. Only complete visible words can keep a single glyph run.
    if (element.getClientRects().length !== 1 || word.left < bounds.left - .5 || word.right > bounds.right + .5 ||
      word.top < bounds.top - .5 || word.bottom > bounds.bottom + .5) continue;
    result.set(element.dataset.navigationWord!, {element, rect: word, fontSize: parseFloat(getComputedStyle(element).fontSize)});
  }
  return result;
}

/** Shared titles can cross a portal. Only explicitly named parts move; the document
 * root, native controls and retained readers never scale or acquire an input lock. */
export function useSharedNavigation({scopeKey, active}: {scopeKey: string; active: boolean}) {
  const reduced = useEffectiveReducedMotion();
  const live = useRef({scopeKey, active, reduced});
  live.current = {scopeKey, active, reduced};
  const owned = useRef<Owner | null>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {owned.current?.discard();}, [scopeKey, active]);
  useLayoutEffect(() => {owned.current?.stop();}, [reduced]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false; owned.current?.discard();};
  }, []);

  const run = useCallback((change: () => void, options: {
    from: () => NavigationElements; to: () => NavigationElements;
    focus?: () => void; identity?: string; canCommit?: () => boolean;
  }): void => {
    if (!mounted.current || options.canCommit?.() === false) return;
    const root = document.documentElement;
    const origin = options.from();
    const identity = options.identity ?? origin.title?.textContent ?? '';
    const scope = live.current.scopeKey;
    const previous = documentOwner?.sample() ?? {};
    const previousWords = documentOwner?.identity === identity ? documentOwner.words() : new Map<string, WordSnapshot>();
    if (documentOwner?.identity !== identity) delete previous.title;
    documentOwner?.discard();
    if (!live.current.active || typeof document.startViewTransition !== 'function') {
      change(); options.focus?.(); return;
    }
    let transition: ViewTransition | undefined;
    let cancelled = false, stopped = false, applied = false, cleaned = false, ready = false;
    const releaseScope = claimViewTransitionScope(document, () => {stop(); void commit();});
    let target: NavigationElements = {};
    const sourceRects = Object.fromEntries(parts.map(part => [part, previous[part]?.rect ?? rect(origin[part])])) as Partial<Record<Part, Rect>>;
    sourceRects.frame ??= rect(origin.anchor);
    const destinationRects: Partial<Record<Part, Rect>> = {};
    const names = new Map<HTMLElement, string>();
    const sourceWords = titleWords(origin.title);
    const destinationWords = new Map<string, Word>();
    const wordStyles = document.createElement('style');
    const properties = new Set<string>();
    const reducedMotion = live.current.reduced;
    const duration = reducedMotion ? motionDurationSeconds.reduced * 1000 : motionMilliseconds(motionDurationSeconds.modal);
    const set = (name: string, value: string): void => {properties.add(name); root.style.setProperty(name, value);};
    const name = (element: HTMLElement | null | undefined, part: string): void => {
      if (!visible(element)) return;
      if (!names.has(element)) names.set(element, element.style.viewTransitionName);
      element.style.viewTransitionName = `roc-navigation-${part}`;
    };
    const unname = (): void => {for (const [element, value] of names) element.style.viewTransitionName = value; names.clear();};
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      releaseScope();
      observer.disconnect();
      window.removeEventListener('resize', stop);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('visibilitychange', stop);
      unname();
      wordStyles.remove();
      if (documentOwner === owner) {
        documentOwner = null;
        root.removeAttribute('data-shared-navigation');
        for (const property of properties) root.style.removeProperty(property);
      }
      if (owned.current === owner) owned.current = null;
    };
    const stop = (): void => {stopped = true; transition?.skipTransition(); cleanup();};
    const scroll = (event: Event): void => {
      if (!(event.target instanceof Node)) return;
      if ([...parts.map(part => origin[part]), ...parts.map(part => target[part]), origin.anchor, target.anchor].some(element => element && event.target instanceof Node &&
        (event.target.contains(element) || element.contains(event.target)))) stop();
    };
    const observer = new ResizeObserver(() => {
      if (!ready) return;
      for (const part of parts) {
        const next = rect(target[part]), before = destinationRects[part];
        if (next && before && (Math.abs(next.width - before.width) > .5 || Math.abs(next.height - before.height) > .5)) {stop(); return;}
      }
    });
    const owner: Owner = {
      identity,
      stop,
      discard: () => {cancelled = true; stop();},
      sample: () => {
        if (!ready || cleaned) return {};
        const result: Partial<Record<Part, Snapshot>> = {};
        for (const part of parts) {
          const bounds = destinationRects[part];
          if (!bounds) continue;
          const style = getComputedStyle(root, `::view-transition-group(roc-navigation-${part})`);
          const matrix = new DOMMatrixReadOnly(style.transform);
          result[part] = {rect: {left: matrix.m41, top: matrix.m42,
            width: bounds.width * matrix.m11, height: bounds.height * matrix.m22}, opacity: style.opacity};
        }
        return result;
      },
      words: () => {
        const result = new Map<string, WordSnapshot>();
        if (!ready || cleaned) return result;
        for (const [key, word] of destinationWords) {
          const style = getComputedStyle(root, `::view-transition-group(roc-navigation-word-${key})`);
          const matrix = new DOMMatrixReadOnly(style.transform);
          result.set(key, {rect: {left: matrix.m41, top: matrix.m42,
            width: word.rect.width * matrix.m11, height: word.rect.height * matrix.m22},
            fontSize: word.fontSize * matrix.m11, opacity: style.opacity});
        }
        return result;
      }
    };
    owned.current = documentOwner = owner;
    root.dataset.sharedNavigation = reducedMotion ? 'reduced' : 'normal';
    set('--navigation-duration', `${duration}ms`);
    for (const part of parts) name(origin[part], part === 'body' ? 'outgoing' : part);
    origin.details?.forEach((element, index) => name(element, `detail-${index}-out`));
    const nameWord = (key: string, word: Word): void => {
      if (!names.has(word.element)) names.set(word.element, word.element.style.viewTransitionName);
      word.element.style.viewTransitionName = `roc-navigation-word-${key}`;
    };
    for (const [key, word] of sourceWords) nameWord(key, word);
    document.head.append(wordStyles);
    window.addEventListener('resize', stop, {passive: true});
    document.addEventListener('scroll', scroll, {capture: true, passive: true});
    document.addEventListener('visibilitychange', stop);
    const commit = async (): Promise<void> => {
      if (applied || cancelled || !mounted.current || live.current.scopeKey !== scope || !live.current.active || options.canCommit?.() === false) return;
      applied = true;
      unname();
      flushSync(change);
      if (cleaned) {options.focus?.(); return;}
      // Rendering is paused inside a document capture, so rAF cannot complete
      // here. Yield one task for the portal's collision-positioning microtasks.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (cancelled || cleaned) return;
      target = options.to();
      // A row can remain in the list while its title travels into the inspector.
      // Capture its retained pixels separately so they do not paint a second
      // title underneath the flight. Names never alter hit testing or semantics.
      if (origin.body !== target.body && visible(origin.body)) name(origin.body, 'retained-body');
      if (origin.title !== target.title && visible(origin.title)) name(origin.title, 'retained-title');
      origin.details?.forEach((element, index) => {if (!target.details?.includes(element)) name(element, `detail-${index}-retained`);});
      target.details?.forEach((element, index) => name(element, `detail-${index}-in`));
      for (const part of parts) {
        name(target[part], part);
        const destination = rect(target[part]) ?? (part === 'frame' ? rect(target.anchor) : undefined) ?? sourceRects[part];
        const source = sourceRects[part] ?? (part === 'frame' ? rect(origin.anchor) : undefined) ?? destination;
        if (!source || !destination) continue;
        destinationRects[part] = destination;
        const prefix = `--navigation-${part}`;
        set(`${prefix}-width`, `${destination.width}px`);
        set(`${prefix}-height`, `${destination.height}px`);
        set(`${prefix}-from`, `translate(${source.left}px, ${source.top}px) scale(${source.width / destination.width}, ${source.height / destination.height})`);
        set(`${prefix}-to`, `translate(${destination.left}px, ${destination.top}px)`);
        set(`${prefix}-opacity`, previous[part]?.opacity ?? '1');
        set(`${prefix}-old`, visible(target[part]) ? 'none' : 'block');
        set(`${prefix}-new`, visible(target[part]) ? 'block' : 'none');
        if (target[part]) observer.observe(target[part]!);
      }
      const matchingTitle = origin.title?.textContent === target.title?.textContent;
      const words = titleWords(target.title);
      for (const [key, word] of words) {destinationWords.set(key, word); nameWord(key, word);}
      const starts = [...words.keys()].flatMap(key => {
        const source = matchingTitle ? previousWords.get(key) ?? sourceWords.get(key) : undefined;
        return source ? [source.rect.top] : [];
      });
      const ends = [...words.values()].map(word => word.rect.top);
      const startTop = Math.min(...starts), endTop = Math.min(...ends);
      const unwrap = Math.max(...starts) - startTop > 4 && Math.max(...ends) - endTop < 4;
      const wrap = Math.max(...starts) - startTop < 4 && Math.max(...ends) - endTop > 4;
      const rules: string[] = [];
      for (let index = 0; index < Math.max(origin.details?.length ?? 0, target.details?.length ?? 0); index++) {
        for (const suffix of ['out', 'in', 'retained']) {
          const id = `roc-navigation-detail-${index}-${suffix}`;
          const exiting = suffix === 'out';
          rules.push(`:root[data-shared-navigation]::view-transition-group(${id}){z-index:${suffix === 'retained' ? 0 : 2};}`,
            `:root[data-shared-navigation]::view-transition-${exiting ? 'old' : 'new'}(${id}){animation:${
              reducedMotion ? `roc-navigation-fade-${exiting ? 'out' : 'in'} var(--duration-reduced)` :
                `roc-navigation-${exiting ? 'out' : 'in'} var(--navigation-duration)`} linear both;}`);
        }
      }
      for (const key of new Set([...sourceWords.keys(), ...words.keys()])) {
        const destination = words.get(key), source = matchingTitle ? previousWords.get(key) ?? sourceWords.get(key) : undefined;
        const word = destination ?? sourceWords.get(key)!;
        const end = word.rect;
        const start = source?.rect ?? end;
        const scale = source ? source.fontSize / word.fontSize : 1;
        // Separate line baselines before folding words onto a single line.
        // A straight diagonal path makes the last word of one line collide
        // with the first word of the next as their vertical gap closes.
        const flight = source && (wrap || unwrap) ? `roc-navigation-word-flight-${key}` : 'roc-navigation-flight';
        if (flight !== 'roc-navigation-flight') {
          const middleX = unwrap ? end.left : start.left;
          const middleY = unwrap ? endTop + start.top - startTop : startTop + end.top - endTop;
          rules.push(`@keyframes ${flight}{from{transform:var(--flight-from)}50%{transform:translate(${middleX}px,${middleY}px) scale(${unwrap ? 1 : scale})}to{transform:var(--flight-to)}}`);
        }
        const group = `:root[data-shared-navigation]::view-transition-group(roc-navigation-word-${key})`;
        const old = `:root[data-shared-navigation]::view-transition-old(roc-navigation-word-${key})`;
        const fresh = `:root[data-shared-navigation]::view-transition-new(roc-navigation-word-${key})`;
        rules.push(`${group}{width:${end.width}px;height:${end.height}px;z-index:4;transform-origin:0 0;` +
          `--flight-from:translate(${start.left}px,${start.top}px) scale(${scale});--flight-to:translate(${end.left}px,${end.top}px);` +
          (reducedMotion ? 'transform:var(--flight-to);animation:none;' : `animation:${flight} var(--navigation-duration) var(--ease-apple-out) both;`) + '}',
        `${old},${fresh}{width:100%;height:100%;mix-blend-mode:normal;animation:none;}`,
        `${old}{display:${destination ? 'none' : 'block'};animation:${reducedMotion ? 'roc-navigation-fade-out var(--duration-reduced)' : 'roc-navigation-out var(--navigation-duration)'} linear both;}`,
        `${fresh}{display:${destination ? 'block' : 'none'};${reducedMotion ? 'animation:roc-navigation-fade-in var(--duration-reduced) linear both;' : !source ? 'animation:roc-navigation-in var(--navigation-duration) linear both;' : ''}}`);
      }
      wordStyles.textContent = rules.join('\n');
      options.focus?.();
    };
    // Coalesce the native click/click/dblclick sequence before capture. Starting
    // a document capture inside its first click retargets the second to <html>.
    requestAnimationFrame(() => {
      if (cancelled) return;
      if (stopped) {void commit(); return;}
      try {
        transition = document.startViewTransition(commit);
        if (stopped) transition.skipTransition();
        void transition.ready.then(() => {ready = true;}, () => {});
        void transition.finished.then(cleanup, cleanup);
      } catch {
        stop();
        if (!applied && !cancelled && options.canCommit?.() !== false) {flushSync(change); options.focus?.();}
      }
    });
  }, []);
  const cancel = useCallback(() => {owned.current?.discard();}, []);
  return {run, cancel};
}
