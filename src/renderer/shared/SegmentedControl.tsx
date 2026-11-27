import {useId, useRef, type AriaAttributes} from 'react';
import {SelectionIndicator} from './SelectionIndicator';
import './choice-controls.css';

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
};

export type SegmentedControlProps<T extends string> = Pick<AriaAttributes, 'aria-labelledby' | 'aria-describedby' | 'aria-invalid' | 'aria-required'> & {
  ariaLabel: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (next: T) => void;
  size?: 'compact' | 'default';
  testId?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
};

/** Small, mutually exclusive choices. Focus follows selection and skips unavailable options. */
export function SegmentedControl<T extends string>({
  ariaLabel, value, options, onChange, size = 'default', testId, disabled = false, className = '', id: controlId, ...aria
}: SegmentedControlProps<T>): React.JSX.Element {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const enabled = options.filter(option => !disabled && !option.disabled);
  const tabValue = enabled.find(option => option.value === value)?.value ?? enabled[0]?.value;
  return <div {...aria} id={controlId} ref={root} role="radiogroup" aria-label={ariaLabel} aria-disabled={disabled || undefined}
    className={`ui-segmented ${className}`} data-size={size} data-testid={testId}>
    {options.map(option => <button key={option.value} type="button" role="radio"
      data-value={option.value} aria-label={option.label} aria-checked={option.value === value} disabled={disabled || option.disabled}
      tabIndex={option.value === tabValue ? 0 : -1} className="ui-segmented-option ui-press"
      onClick={() => onChange(option.value)} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !enabled.length) return;
        event.preventDefault();
        const index = enabled.findIndex(item => item.value === option.value);
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const backward = event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
          : (index + (backward ? -1 : 1) + enabled.length) % enabled.length;
        const next = enabled[nextIndex];
        onChange(next.value);
        Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])
          .find(button => button.dataset.value === next.value)?.focus({preventScroll: true});
      }}>
      {option.value === value ? <SelectionIndicator layoutId={`${id}-selection`}
        className="ui-choice-indicator" testId={`${testId ?? id}-indicator`} /> : null}
      <span>{option.label}</span>
      {option.count !== undefined ? <span className="ui-choice-count">{option.count.toLocaleString()}</span> : null}
    </button>)}
  </div>;
}
