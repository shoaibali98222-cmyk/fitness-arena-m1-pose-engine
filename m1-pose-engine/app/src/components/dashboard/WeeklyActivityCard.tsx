import type { WorkoutStats } from "../../game.ts";
import { formatNumber, weekdayShort } from "../../lib/format.ts";
import { Card } from "../ui/Card.tsx";

/** Push-ups per day for the last 7 days, today highlighted. */
export function WeeklyActivityCard({ stats }: { stats: WorkoutStats }) {
  const max = Math.max(1, ...stats.last7.map((d) => d.reps));
  const best = stats.last7.reduce((a, d) => (d.reps > a.reps ? d : a), stats.last7[0]);
  const average = Math.round(stats.repsLast7 / 7);
  const summary = stats.last7.map((d) => `${weekdayShort(d.dayKey)} ${d.reps}`).join(", ");
  return (
    <Card title="This week" subtitle={`${formatNumber(stats.repsLast7)} push-ups · ${stats.activeDaysLast7} of 7 days active`}>
      <div role="img" aria-label={`Push-ups per day, last 7 days: ${summary}`} className="flex items-end gap-2">
        {stats.last7.map((d) => (
          <div key={d.dayKey} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <span className="text-[11px] tabular-nums text-muted">{d.reps || "–"}</span>
            <div className="flex h-28 w-full items-end justify-center">
              <div
                className={`w-full max-w-9 rounded-md ${d.isToday ? "bg-accent" : d.reps ? "bg-accent/40" : "bg-raised"}`}
                style={{ height: d.reps ? `${Math.max(8, (d.reps / max) * 100)}%` : "4px" }}
              />
            </div>
            <span className={`text-[11px] ${d.isToday ? "font-semibold text-ink" : "text-muted"}`}>{weekdayShort(d.dayKey)}</span>
          </div>
        ))}
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4">
        <div>
          <dt className="text-xs text-muted">Best day</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums">{best.reps > 0 ? `${weekdayShort(best.dayKey)} · ${best.reps}` : "–"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Daily average</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums">{average > 0 ? `${average} push-ups` : "–"}</dd>
        </div>
      </dl>
    </Card>
  );
}
