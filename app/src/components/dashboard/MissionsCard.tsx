import { Link } from "react-router-dom";
import type { MissionProgress } from "../../game.ts";
import { Icon } from "../Icon.tsx";
import { Card, EmptyNote } from "../ui/Card.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";

export function MissionsCard({ missions, done, locked = false }: { missions: MissionProgress[]; done: number; locked?: boolean }) {
  if (locked) {
    return (
      <Card title="Daily missions" subtitle="Locked">
        <EmptyNote>Missions are locked for accounts until workouts are validated. Nothing here counts yet.</EmptyNote>
      </Card>
    );
  }
  return (
    <Card
      title="Daily missions"
      subtitle={`${done} of ${missions.length} complete`}
      action={
        // min-h-11 (44px) touch target; negative margins keep the header compact
        <Link to="/missions" className="-mr-2 -my-3 inline-flex min-h-11 items-center px-2 text-xs font-medium text-accent hover:underline">
          View all
        </Link>
      }
    >
      <ul className="space-y-4">
        {missions.map((p) => (
          <li key={p.mission.id} className="flex gap-3" data-done={p.done ? "true" : "false"}>
            <span
              className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${p.done ? "bg-success/15 text-success" : "bg-raised text-muted"}`}
            >
              <Icon name={p.done ? "check" : "bolt"} className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{p.mission.title}</p>
                  <p className="text-xs text-muted">{p.mission.description}</p>
                </div>
                <span className={`shrink-0 text-xs font-medium ${p.done ? "text-success" : "text-muted"}`}>
                  {p.done ? "Completed" : `+${p.mission.xpReward} XP`}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div className="flex-1">
                  <ProgressBar value={p.fraction} size="sm" tone={p.done ? "success" : "accent"} label={`${p.mission.title}: ${Math.min(p.current, p.target)} of ${p.target}`} />
                </div>
                <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted">
                  {Math.min(p.current, p.target)} / {p.target}
                </span>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-muted">New missions every day at midnight.</p>
    </Card>
  );
}
