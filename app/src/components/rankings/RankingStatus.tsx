import type { Panel } from "../../data/rankings/rankingsView.ts";
import { Icon } from "../Icon.tsx";

/**
 * The non-data states of any ranking panel: loading (skeleton), error (with retry), unavailable (each reason)
 * and empty. A ready panel is rendered by its caller, so this component never shows fake content.
 */
export function RankingStatus<T>({ panel, onRetry, emptyText }: { panel: Panel<T>; onRetry?: () => void; emptyText: string }) {
  switch (panel.kind) {
    case "loading":
      return (
        <div role="status" aria-busy="true" aria-label="Loading" className="space-y-2.5 py-1">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <span className="size-8 animate-pulse rounded-full bg-raised motion-reduce:animate-none" />
              <span className="h-3 flex-1 animate-pulse rounded-full bg-raised motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      );
    case "error":
      return (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-danger/10 px-4 py-3">
          <p className="text-sm text-danger">Rankings could not be loaded. {panel.message}</p>
          {onRetry && (
            <button type="button" onClick={onRetry} className="rounded-xl border border-line px-3 py-1.5 text-xs font-medium hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Try again
            </button>
          )}
        </div>
      );
    case "unavailable":
      return (
        <div className="flex gap-3 rounded-xl bg-raised px-4 py-4">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-surface text-muted" aria-hidden="true">
            <Icon name="rankings" className="size-4" />
          </span>
          <div>
            <p className="text-sm font-semibold">Not available yet</p>
            <ul className="mt-1 space-y-1 text-sm text-muted">
              {panel.lines.map((l) => <li key={l}>{l}</li>)}
            </ul>
          </div>
        </div>
      );
    case "empty":
      return <p className="rounded-xl bg-raised px-4 py-3 text-sm text-muted">{emptyText}</p>;
    case "ready":
      return null;
  }
}
