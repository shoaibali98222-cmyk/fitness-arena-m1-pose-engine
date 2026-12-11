import type { DayKey, RecentWorkout } from "../../game.ts";
import { formatDayLabel, formatDuration, formatTime } from "../../lib/format.ts";
import { Icon } from "../Icon.tsx";
import { Card, EmptyNote } from "../ui/Card.tsx";

export function RecentActivityCard({ recent, today, showXp = true }: { recent: RecentWorkout[]; today: DayKey; showXp?: boolean }) {
  return (
    <Card title="Recent activity" subtitle="Your latest workouts">
      {recent.length === 0 ? (
        <EmptyNote>No workouts yet. Your sessions will appear here.</EmptyNote>
      ) : (
        <ul className="divide-y divide-line">
          {recent.map(({ workout, xp }) => (
            <li key={workout.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-raised text-muted">
                <Icon name="workout" className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Push-ups</p>
                <p className="truncate text-xs text-muted">
                  {formatDayLabel(workout.dayKey, today)} · {formatTime(workout.startedAt)} · {formatDuration(workout.durationSec)}
                </p>
              </div>
              <div className="text-right">
                <p className="text-sm font-semibold tabular-nums">{workout.reps} reps</p>
                {showXp && xp > 0 && <p className="text-xs tabular-nums text-success">+{xp} XP</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
