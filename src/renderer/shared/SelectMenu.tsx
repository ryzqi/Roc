import {DesktopIcon} from './DesktopIcon';
import {Fragment, useId, useLayoutEffect, useRef, useState, type AriaAttributes, type KeyboardEvent, type Ref} from 'react';
import {Check} from 'reicon-react/icons/Check';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {Search} from 'reicon-react/icons/Search';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {useImeGuard} from './hooks/use-ime-guard';
import './choice-controls.css';

export type SelectMenuOption<T extends string> = {
  value: T;
  label: string;
  description?: string;
  group?: string;
  disabled?: boolean;
};

export type SelectMenuProps<T extends string> = Pick<AriaAttributes, 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid' | 'aria-required'> & {
  label: string;
  value: T;
  options: ReadonlyArray<SelectMenuOption<T>>;
  onChange: (next: T) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  testId?: string;
  className?: string;
  id?: string;
  name?: string;
  triggerRef?: Ref<HTMLButtonElement>;
};

/** A portal-backed single choice. The menu never participates in the owner's layout. */
export function SelectMenu<T extends string>({
  label, value, options, onChange, placeholder = '请选择', searchable = options.length > 8,
  disabled = false, testId, className = '', id, name, triggerRef, ...aria
}: SelectMenuProps<T>): React.JSX.Element {
  const instanceId = useId();
  const listId = `${instanceId}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const initialFocus = useRef<HTMLElement | null>(null);
  const typeahead = useRef({text: '', time: 0});
  const ime = useImeGuard();
  const selected = options.find(option => option.value === value);
  const filtered = options.filter(option => `${option.label} ${option.description ?? ''} ${option.group ?? ''}`
    .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const enabled = filtered.filter(option => !option.disabled);
  const initialValue = enabled.find(option => option.value === value)?.value ?? enabled[0]?.value;

  useLayoutEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  function changeOpen(next: boolean): void {
    const nextOpen = next && !disabled;
    // Keep the filtered list at its committed size throughout the exit.
    if (nextOpen && !open) setQuery('');
    setOpen(nextOpen);
    typeahead.current = {text: '', time: 0};
  }
  function choose(option: SelectMenuOption<T>): void {
    if (disabled || option.disabled) return;
    changeOpen(false);
    onChange(option.value);
  }
  function focusOption(next: T): void {
    const button = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
      .find(element => element.dataset.value === next);
    button?.focus({preventScroll: true});
    button?.scrollIntoView({block: 'nearest'});
  }
  function revealSelection(): void {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
  }
  function navigate(event: KeyboardEvent<HTMLElement>): void {
    if (ime.shouldIgnoreKeyDown(event) || !enabled.length) return;
    const target = event.target as HTMLElement;
    const inSearch = target.tagName === 'INPUT';
    const index = enabled.findIndex(option => option.value === target.dataset.value);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      if (inSearch && ['Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
        : event.key === 'ArrowDown' ? (index + 1) % enabled.length
          : index < 0 ? enabled.length - 1 : (index - 1 + enabled.length) % enabled.length;
      focusOption(enabled[next].value);
    } else if (inSearch && event.key === 'Enter') {
      event.preventDefault();
      choose(enabled[0]);
    } else if (!inSearch && event.key.length === 1 && event.key !== ' ' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const now = performance.now();
      const previous = now - typeahead.current.time < 700 ? typeahead.current.text : '';
      const text = (previous + event.key).toLocaleLowerCase();
      typeahead.current = {text, time: now};
      const prefix = [...text].every(char => char === text[0]) ? text[0] : text;
      const ordered = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)];
      const match = ordered.find(option => option.label.toLocaleLowerCase().startsWith(prefix));
      if (match) focusOption(match.value);
    }
  }

  return <>
    {name ? <input type="hidden" name={name} value={value} disabled={disabled} /> : null}
    <AnchoredPopover open={open && !disabled} onOpenChange={changeOpen} label={label}
      placement="bottom-start" initialFocusRef={initialFocus}
      className="ui-select-surface" testId={testId ? `${testId}-menu` : undefined}
      renderTrigger={props => <button {...props} {...aria} id={id} disabled={disabled}
        ref={element => {
          props.ref(element);
          if (typeof triggerRef === 'function') triggerRef(element);
          else if (triggerRef) triggerRef.current = element;
        }}
        aria-label={aria['aria-label'] ?? label} aria-haspopup="dialog"
        className={`ui-select-trigger ui-press ${className}`} data-testid={testId} data-value={value}
        onKeyDown={event => {
          if (['ArrowDown', 'ArrowUp'].includes(event.key) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            changeOpen(true);
          } else props.onKeyDown?.(event);
        }}>
        <span>{selected?.label ?? placeholder}</span><DesktopIcon glyph={ChevronDown} />
      </button>}>
      <div onKeyDown={navigate} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
        {searchable ? <label className="ui-select-search">
          <DesktopIcon glyph={Search} />
          <input ref={element => { if (searchable) initialFocus.current = element; }} aria-label={`搜索${label}`}
            aria-controls={listId} value={query} onChange={event => setQuery(event.target.value)}
            onFocus={revealSelection}
            placeholder="搜索" autoComplete="off" />
        </label> : null}
        <div id={listId} ref={list} role="listbox" aria-label={label} className="ui-select-options ui-scroll-region">
          {filtered.map((option, index) => <Fragment key={option.value}>
            {option.group && option.group !== filtered[index - 1]?.group
              ? <div className="ui-select-group" role="presentation">{option.group}</div> : null}
            <button type="button" role="option" aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined} disabled={option.disabled || disabled}
              data-value={option.value} tabIndex={option.value === initialValue ? 0 : -1}
              ref={element => {
                if (!searchable && option.value === initialValue) initialFocus.current = element;
              }} className="ui-select-option ui-press" onClick={() => choose(option)}
              onFocus={event => event.currentTarget.scrollIntoView({block: 'nearest'})}>
              <span><span>{option.label}</span>{option.description ? <small>{option.description}</small> : null}</span>
              {option.value === value ? <DesktopIcon glyph={Check} /> : null}
            </button>
          </Fragment>)}
          {filtered.length === 0 ? <p className="ui-select-empty" role="status">无匹配选项</p> : null}
        </div>
      </div>
    </AnchoredPopover>
  </>;
}
