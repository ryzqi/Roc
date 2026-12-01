import {Children, isValidElement, useId, useLayoutEffect, useRef, useState, type ReactNode, type AriaAttributes} from 'react';
import {SegmentedControl} from './SegmentedControl';
import {SelectMenu, type SelectMenuOption} from './SelectMenu';

/** Option declarations remain data; selection, focus and keyboard behavior belong to shared primitives. */
export type ChoiceFieldProps = Pick<AriaAttributes, 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid'> & {
  children: ReactNode;
  value?: string | number;
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  name?: string;
  'data-testid'?: string;
  'data-reading-key'?: string;
};

function textOf(node: ReactNode): string {
  return Children.toArray(node).map(child => typeof child === 'string' || typeof child === 'number' ? String(child)
    : isValidElement<{children?: ReactNode}>(child) ? textOf(child.props.children) : '').join('').trim();
}

export function choiceOptions(children: ReactNode, group?: string, disabled = false): SelectMenuOption<string>[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<{children?: ReactNode; value?: string | number; label?: string; disabled?: boolean}>(child)) return [];
    if (child.type === 'option') return [{value: String(child.props.value ?? textOf(child.props.children)),
      label: child.props.label ?? textOf(child.props.children), disabled: disabled || child.props.disabled,
      ...(group === undefined ? {} : {group})}];
    return choiceOptions(child.props.children, child.type === 'optgroup' ? child.props.label : group,
      disabled || Boolean(child.props.disabled));
  });
}

export function ChoiceField({children, value = '', onChange, disabled = false, required = false, className, id, name,
  'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, 'aria-invalid': ariaInvalid,
  'data-testid': testId, 'data-reading-key': readingKey}: ChoiceFieldProps): React.JSX.Element {
  const root = useRef<HTMLSpanElement>(null), validity = useRef<HTMLInputElement>(null);
  const generatedId = useId(), [inheritedDisabled, setInheritedDisabled] = useState(false);
  const [label, setLabel] = useState(ariaLabel ?? '选择'), [invalid, setInvalid] = useState(false);
  const options = choiceOptions(children), current = String(value);
  const unavailable = disabled || inheritedDisabled;
  const resolvedId = id ?? generatedId;
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const associatedLabels = Array.from(document.querySelectorAll('label')).filter(label => label.htmlFor === resolvedId);
    if (!ariaLabel) {
      const labels = labelledBy?.split(/\s+/).map(key => document.getElementById(key)?.textContent ?? '').join(' ');
      const ancestor = element.closest('label');
      const clone = ancestor?.cloneNode(true) as HTMLLabelElement | undefined;
      clone?.querySelector('[data-choice-field]')?.remove();
      const associated = associatedLabels.map(label => label.textContent?.trim()).filter(Boolean).join(' ');
      setLabel(labels?.trim() || associated || clone?.textContent?.trim() || '选择');
    } else setLabel(ariaLabel);
    const read = (): void => setInheritedDisabled(!disabled && (validity.current?.matches(':disabled') ?? false));
    read();
    const observer = new MutationObserver(read);
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === 'FIELDSET') observer.observe(ancestor, {attributes: true, attributeFilter: ['disabled']});
    }
    const focusChoice = (event: MouseEvent): void => {
      const group = element.querySelector('[role="radiogroup"]');
      if (!group || event.defaultPrevented) return;
      // A wrapping label otherwise forwards its click to the first button,
      // changing the value. Labels focus the current choice; option clicks
      // and other interactive label content keep their own behavior.
      if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return;
      event.preventDefault();
      const radio = group?.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)')
        ?? group?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      radio?.focus();
    };
    const labels = new Set([...associatedLabels, element.closest('label')].filter((label): label is HTMLLabelElement => label !== null));
    labels.forEach(label => label.addEventListener('click', focusChoice));
    return () => {observer.disconnect(); labels.forEach(label => label.removeEventListener('click', focusChoice));};
  }, [ariaLabel, labelledBy, resolvedId, disabled]);
  const change = (next: string): void => {
    if (unavailable || validity.current?.matches(':disabled')) return;
    setInvalid(false); onChange(next);
  };
  const segmented = options.length >= 2 && options.length <= 4 && !options.some(option => option.group || option.description)
    && options.every(option => option.label.length <= 16);
  const aria = {id: resolvedId, 'aria-labelledby': labelledBy,
    'aria-describedby': [describedBy, invalid ? `${resolvedId}-error` : undefined].filter(Boolean).join(' ') || undefined,
    'aria-invalid': invalid || ariaInvalid, 'aria-required': required || undefined};
  return <span ref={root} data-choice-field="" style={{display: 'contents'}}>
    {segmented ? <SegmentedControl ariaLabel={label} value={current} options={options} onChange={change}
      disabled={unavailable} testId={testId} className={className} data-reading-key={readingKey} {...aria}/>
      : <SelectMenu label={label} value={current} options={options} onChange={change} disabled={unavailable}
        testId={testId} className={className} data-reading-key={readingKey} {...aria}/>}
    <input ref={validity} className="sr-only" tabIndex={-1} aria-hidden="true" name={name} value={options.some(option => option.value === current) ? current : ''}
      disabled={disabled} required={required} onChange={() => undefined}
      onInvalid={event => {event.preventDefault(); setInvalid(true); root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();}}/>
    {invalid ? <span id={`${resolvedId}-error`} role="alert" className="text-status-danger-ink">请选择{label}</span> : null}
  </span>;
}
