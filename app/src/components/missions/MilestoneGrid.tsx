import type { AchievementStatus } from "../../game.ts";
import { Icon } from "../Icon.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";

/** Achievement milestones as a compact tile grid. Locked tiles show progress; unlocked tiles show a check and the date. */
export function MilestoneGrid({ milestones, rewardsOpen }: { milestones: readonly AchievementStatus[]; rewardsOpen: boolean }) {
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3" aria-label="Milestones">
      {milestones.map((m) => {
        const unlocked = rewardsOpen && m.unlocked;
        return (
          <li key={m.def.id} className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3" data-unlocked={unlocked ? "true" : "false"}>
            <div className="flex items-center justify-between gap-2">
              <span className={`grid size-7 place-items-center rounded-full ${unlocked ? "bg-success/15 text-success" : "bg-raised text-muted"}`} aria-hidden="true">
                <Icon name={unlocked ? "check" : "trophy"} className="size-3.5" />
              </span>
              <span className="text-xs tabular-nums text-muted">{m.current} / {m.def.target}</span>
            </div>
            <p className="text-sm font-semibold leading-tight">{m.def.title}</p>
            <p className="text-xs text-muted">{m.def.description}</p>
            <ProgressBar value={m.progress} label={`${m.def.title} progress`} size="sm" />
            {unlocked && m.unlockedOn && <p className="text-[11px] text-muted">Unlocked {m.unlockedOn}</p>}
          </li>
        );
      })}
    </ul>
  );
}
