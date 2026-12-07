/** Two or more mutually exclusive options. Buttons expose aria-pressed, so keyboard and screen-reader users know the state. */
export function SegmentedControl<T extends string>({
  label, options, value, onChange, fullWidth = false,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  fullWidth?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className={`inline-flex rounded-xl border border-line bg-surface p-1 ${fullWidth ? "flex w-full" : ""}`}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              active ? "bg-accent-soft text-accent" : "text-muted hover:text-ink"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
