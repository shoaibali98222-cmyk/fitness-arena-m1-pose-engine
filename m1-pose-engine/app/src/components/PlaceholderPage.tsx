import type { NavItem } from "../nav.ts";

export function PlaceholderPage({ item }: { item: NavItem }) {
  return (
    <section>
      <h1 className="text-2xl font-semibold tracking-tight">{item.label}</h1>
      <p className="mt-1 text-muted">{item.summary}</p>

      <div className="mt-6 rounded-xl border border-line bg-surface p-5">
        <span className="inline-block rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
          Planned for Stage {item.stage}
        </span>
        <h2 className="mt-3 text-sm font-semibold">What will be here</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
          {item.planned.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted">This is a placeholder. The screen is built with mock data in Stage {item.stage}.</p>
      </div>
    </section>
  );
}
