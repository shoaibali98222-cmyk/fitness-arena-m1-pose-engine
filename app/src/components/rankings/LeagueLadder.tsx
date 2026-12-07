import type { LadderRow } from "../../data/rankings/rankingsView.ts";
import { Card } from "../ui/Card.tsx";

/** The league ladder's shape. Only one row can be placed, and only after a rated result. Thresholds are not shown. */
export function LeagueLadder({ ladder, rated }: { ladder: LadderRow[]; rated: boolean }) {
  return (
    <Card title="League ladder" subtitle={rated ? "Your league" : "Placement follows your first rated result"}>
      <ol className="space-y-2">
        {ladder.map((row, i) => (
          <li
            key={row.name}
            aria-current={row.placed ? "true" : undefined}
            className={`flex items-center justify-between rounded-xl border px-4 py-2.5 ${row.placed ? "border-accent bg-accent-soft" : "border-line bg-surface"}`}
          >
            <span className="flex items-center gap-3">
              <span className={`grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums ${row.placed ? "bg-accent text-accent-ink" : "bg-raised text-muted"}`}>{i + 1}</span>
              <span className={`text-sm font-medium ${row.placed ? "text-accent" : "text-ink"}`}>{row.name}</span>
            </span>
            <span className="text-xs text-muted">{row.placed ? "You" : ""}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
