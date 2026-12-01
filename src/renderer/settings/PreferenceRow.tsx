import {useId} from 'react';

/** A labeled row of immediate appearance choices, shared by all four preference controls. */
export function PreferenceRow<T extends string | number>({
  label,
  description,
  value,
  options,
  onChange,
  testId
}: {
  label: string;
  description: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  testId: string;
}): React.JSX.Element {
  const descriptionId = useId();
  return (
    <div role="group" aria-label={label} aria-describedby={descriptionId} className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-[180px] flex-1 flex-col gap-1">
        <span className="text-ink-primary">{label}</span>
        <span id={descriptionId} className="text-ink-muted text-[length:var(--font-meta-size)]">{description}</span>
      </div>
      <div className="inline-flex flex-wrap gap-1 rounded-control border-[0.5px] border-line-default bg-surface-rail p-1">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            data-testid={`${testId}-${option.value}`}
            onClick={() => onChange(option.value)}
            className="min-h-[var(--control-height-compact)] rounded-control px-3 text-ink-muted text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] aria-pressed:bg-[var(--overlay-active)] aria-pressed:text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
