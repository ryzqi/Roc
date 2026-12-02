/** Immediate appearance choices share one labeled segmented control. */
export function PreferenceRow<T extends string | number>({
  label, description, value, options, onChange, testId
}: {
  label: string;
  description: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  testId: string;
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} aria-description={description} className="settings-preference">
      <span>{label}</span>
      <div className="settings-segments">
        {options.map((option) => (
          <button key={option.value} type="button" aria-pressed={value === option.value}
            data-testid={`${testId}-${option.value}`} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
