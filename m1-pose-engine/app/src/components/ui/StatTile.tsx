import { Icon, type UiIconName } from "../Icon.tsx";

export function StatTile({ label, value, hint, icon }: { label: string; value: string; hint?: string; icon: UiIconName }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <p className="flex items-center gap-2 text-xs text-muted">
        <Icon name={icon} className="size-4" />
        {label}
      </p>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}
