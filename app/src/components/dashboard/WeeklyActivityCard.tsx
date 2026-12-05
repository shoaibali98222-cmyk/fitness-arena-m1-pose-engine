import type { WorkoutStats } from "../../game.ts";
import { formatNumber, weekdayShort } from "../../lib/format.ts";
import { Card, EmptyNote } from "../ui/Card.tsx";

/** Push-ups per day for the current calendar week (Monday to Sunday). Future days stay empty. */
export function WeeklyActivityCard({ stats }: { stats: WorkoutStats }) {
  const { week, repsThisWeek, activeDaysThisWeek } = stats;
  const max = Math.max(1, ...week.map((d) => d.reps));
  const best = week.reduce((a, d) => (d.reps > a.reps ? d : a), week[0]);
  const daysSoFar = week.filter((d) => !d.isFuture).length;
  const average = Math.round(repsThisWeek / Math.max(1, daysSoFar));
  const summary = week.map((d) => `${weekdayShort(d.dayKey)} ${d.reps}`).join(", ");
  return (
    <Card title="This week" subtitle={`${formatNumber(repsThisWeek)} push-ups · ${activeDaysThisWeek} of 7 days active`}>
      {repsThisWeek === 0 && <EmptyNote>No push-ups logged this week yet.</EmptyNote>}
      <div role="img" aria-label={`Push-ups per day, this week: ${summary}`} className={`flex items-end gap-2 ${repsThisWeek === 0 ? "mt-4" : ""}`}>
        {week.map((d) => (
          <div key={d.dayKey} className={`flex min-w-0 flex-1 flex-col items-center gap-1.5 ${d.isFuture ? "opacity-40" : ""}`}>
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
