import {DesktopIcon} from '../shared/DesktopIcon';
import {useScrollPause} from '../shared/hooks/use-scroll-pause';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {Search} from 'reicon-react/icons/Search';
import { ModalShell } from './ModalShell';
import './search-palette.css';

/**
 * ⌘K search palette (P1 shell; data sources land in P5/P6).
 *
 * P1 delivers the interaction contract only: a query field, grouped results,
 * arrow-key navigation, and Enter to open. Groups come from the caller so
 * availability is explicit — a group whose backend query failed renders as
 * "该分组不可用" instead of silently disappearing, and an empty group renders
 * an empty state rather than fabricated rows (R12).
 *
 * Querying is the caller's job (P5/T5.8 fans out to projects, library, files,
 * sessions, skills, concepts and artifacts, and each group degrades
 * independently).
 */

export type SearchItem = {
  id: string;
  title: string;
  subtitle?: string;
  onOpen: () => void;
};

export type SearchGroup = {
  id: string;
  label: string;
  status: 'ready' | 'loading' | 'unavailable';
  items: SearchItem[];
  /** Shown when the group is ready but has no matches. */
  emptyLabel?: string;
  /** Why the group is unavailable (backend error text). */
  unavailableReason?: string;
};

export type SearchPaletteModalProps = {
  open: boolean;
  onClose: () => void;
  query: string;
  onQueryChange: (query: string) => void;
  groups: SearchGroup[];
};

export function SearchPaletteModal({
  open,
  onClose,
  query,
  onQueryChange,
  groups
}: SearchPaletteModalProps): React.JSX.Element {
  const [activeIndex, setActiveIndex] = useState(0);
  // Focus the query field, not the header's close button. Relying on React's
  // `autoFocus` lost to the overlay's own "focus the first focusable" pass, so
  // the ref is handed to `ModalShell` explicitly.
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const compositionEndedAt = useRef(Number.NEGATIVE_INFINITY);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const scrollPause = useScrollPause<HTMLDivElement>();
  const selectionId = useId();
  const resultsId = useId();
  const hasQuery = query.trim().length > 0;

  // Flat list drives arrow navigation across group boundaries.
  const flat = useMemo(() => {
    const items: Array<{ groupId: string; item: SearchItem }> = [];
    if (!hasQuery) {
      return items;
    }
    for (const group of groups) {
      if (group.status !== 'ready') {
        continue;
      }
      for (const item of group.items) {
        items.push({ groupId: group.id, item });
      }
    }
    return items;
  }, [groups, hasQuery]);

  const optionIndices = useMemo(
    () => new Map(flat.map(({ groupId, item }, index) => [`${groupId}:${item.id}`, index])),
    [flat]
  );

  const clampedIndex = flat.length === 0 ? 0 : Math.min(activeIndex, flat.length - 1);
  const activeKey = flat.length === 0 ? null : `${flat[clampedIndex]!.groupId}:${flat[clampedIndex]!.item.id}`;

  useEffect(() => {
    setActiveIndex(0);
  }, [open, query]);

  useEffect(() => {
    composingRef.current = false;
    compositionEndedAt.current = Number.NEGATIVE_INFINITY;
  }, [open]);

  useEffect(() => {
    if (open && activeKey !== null) {
      optionRefs.current.get(activeKey)?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeKey]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || composingRef.current || event.nativeEvent.keyCode === 229) {
      return;
    }
    // Chromium may deliver the candidate-confirmation Enter after compositionend.
    if (event.key === 'Enter' && performance.now() - compositionEndedAt.current < 500) {
      event.preventDefault();
      compositionEndedAt.current = Number.NEGATIVE_INFINITY;
      return;
    }
    if (event.key !== 'Shift' && event.key !== 'Control' && event.key !== 'Meta') {
      compositionEndedAt.current = Number.NEGATIVE_INFINITY;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (flat.length === 0) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (Math.min(index, flat.length - 1) + 1) % flat.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (Math.min(index, flat.length - 1) - 1 + flat.length) % flat.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      flat[clampedIndex]!.item.onOpen();
      onClose();
    }
  };

  return (
    <ModalShell
      open={open}
      title="搜索"
      onClose={onClose}
      widthClassName="w-[720px]"
      testId="search-palette"
      initialFocusRef={inputRef}
      footer={<p className="me-auto text-ink-muted text-[length:var(--font-meta-size)]">↑ ↓ 选择，Enter 打开，Esc 关闭</p>}
    >
      <div className="search-palette-content flex flex-col gap-3">
        <div className="flex min-h-[var(--control-height)] items-center gap-2 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2">
          <DesktopIcon glyph={Search} className="shrink-0 text-ink-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
              compositionEndedAt.current = Number.NEGATIVE_INFINITY;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              compositionEndedAt.current = performance.now();
            }}
            placeholder="搜索内容"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={hasQuery}
            aria-controls={resultsId}
            aria-activedescendant={activeKey === null ? undefined : `${resultsId}-option-${clampedIndex}`}
            aria-label="搜索"
            data-testid="search-palette-input"
            className="min-h-6 min-w-0 flex-1 bg-transparent text-ink-primary placeholder:text-ink-muted"
          />
          {query.length === 0 ? null : (
            <button
              type="button"
              onClick={() => {
                onQueryChange('');
                inputRef.current?.focus({ preventScroll: true });
              }}
              className="ui-press min-h-6 shrink-0 rounded-control px-2 text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
            >
              清空
            </button>
          )}
        </div>

        <div
          ref={scrollPause}
          id={resultsId}
          role="listbox"
          aria-label="搜索结果"
          aria-busy={hasQuery && groups.some((group) => group.status === 'loading')}
          className="search-palette-results ui-scroll-region min-h-[8rem]"
        >
          {!hasQuery ? (
            /* An empty query is not a search that found nothing: rendering the
               groups here would show "没有匹配的文件名" the moment ⌘K opens, which
               reads as "your files are gone" rather than "type something". */
            <p className="px-1 py-6 text-center text-ink-muted" data-testid="search-palette-idle">
              输入关键词搜索
            </p>
          ) : groups.length === 0 ? (
            <p className="px-1 py-6 text-center text-ink-muted">暂无可搜索的内容</p>
          ) : (
            groups.map((group) => (
              <section
                key={group.id}
                role="group"
                aria-label={group.label}
                className="search-palette-group mb-3"
                data-testid={`search-group-${group.id}`}
                data-status={group.status}
              >
                <h3 className="search-palette-group-heading"><span>{group.label}</span>{group.items.length > 0 ? <span className="tabular-nums">{group.items.length} 项</span> : null}</h3>
                {group.status === 'unavailable' ? (
                  <p className="px-1 py-1.5 text-[var(--st-warn)] text-[length:var(--font-meta-size)]">
                    该分组不可用{group.unavailableReason === undefined ? '' : `：${group.unavailableReason}`}
                  </p>
                ) : group.status === 'loading' ? (
                  <p className="px-1 py-1.5 text-ink-muted text-[length:var(--font-meta-size)]">正在搜索…</p>
                ) : group.items.length === 0 ? (
                  <p className="px-1 py-1.5 text-ink-muted text-[length:var(--font-meta-size)]">
                    {group.emptyLabel ?? '没有匹配项'}
                  </p>
                ) : (
                  <ul role="presentation" className="flex flex-col">
                    {group.items.map((item) => {
                      const key = `${group.id}:${item.id}`;
                      const active = key === activeKey;
                      return (
                        <li key={key} role="presentation">
                          <button
                            ref={(element) => {
                              if (element === null) optionRefs.current.delete(key);
                              else optionRefs.current.set(key, element);
                            }}
                            type="button"
                            role="option"
                            id={`${resultsId}-option-${optionIndices.get(key)}`}
                            aria-selected={active}
                            tabIndex={-1}
                            onClick={() => {
                              item.onOpen();
                              onClose();
                            }}
                            data-testid={`search-item-${item.id}`}
                            className={
                              ['ui-press', active
                                ? 'relative isolate flex w-full flex-col items-start rounded-control px-2 py-1.5 text-left active:bg-[var(--accent-soft-strong)]'
                                : 'relative isolate flex w-full flex-col items-start rounded-control px-2 py-1.5 text-left hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]'].join(' ')
                            }
                          >
                            {active ? <SelectionIndicator layoutId={selectionId} testId="search-result-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                            <span className="search-palette-result-title text-ink-primary">{item.title}</span>
                            {item.subtitle === undefined ? null : (
                              <span className="w-full truncate text-ink-muted text-[length:var(--font-micro-size)]">
                                {item.subtitle}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ))
          )}
        </div>

      </div>
    </ModalShell>
  );
}
