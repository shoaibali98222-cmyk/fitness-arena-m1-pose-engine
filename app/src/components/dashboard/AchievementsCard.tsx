import type { AchievementCategory, DashboardData } from "../../game.ts";
import { formatDayLabel, formatNumber } from "../../lib/format.ts";
import { Icon, type UiIconName } from "../Icon.tsx";
import { Card, EmptyNote } from "../ui/Card.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";

const CATEGORY_ICON: Record<AchievementCategory, UiIconName> = { consistency: "flame", volume: "workout", strength: "trophy" };

const SubHeading = ({ children }: { children: string }) => (
  <h3 className="text-xs font-medium uppercase tracking-wide text-muted">{children}</h3>
);

export function AchievementsCard({ achievements, today, locked = false }: { achievements: DashboardData["achievements"]; today: string; locked?: boolean }) {
  if (locked) {
    return (
      <Card title="Achievements" subtitle="Locked">
        <EmptyNote>Achievements are locked for accounts until workouts are validated. Nothing here counts yet.</EmptyNote>
      </Card>
    );
  }
  const { recent, next, unlockedCount, total } = achievements;
  return (
    <Card title="Achievements" subtitle={`${unlockedCount} of ${total} unlocked`}>
      <SubHeading>Recently earned</SubHeading>
      {recent.length === 0 ? (
        <div className="mt-3"><EmptyNote>Complete a workout to earn your first achievement.</EmptyNote></div>
      ) : (
        <ul className="mt-3 grid grid-cols-3 gap-2">
          {recent.map((a) => (
            <li key={a.def.id} className="flex flex-col items-center rounded-xl bg-raised px-2 py-3 text-center">
              <span className="grid size-10 place-items-center rounded-full bg-accent-soft text-accent">
                <Icon name={CATEGORY_ICON[a.def.category]} className="size-5" />
              </span>
              <p className="mt-2 text-xs font-medium leading-tight">{a.def.title}</p>
              <p className="mt-0.5 text-[11px] text-muted">{formatDayLabel(a.unlockedOn!, today)}</p>
            </li>
          ))}
        </ul>
      )}

      {next.length > 0 && (
        <>
          <div className="mt-5"><SubHeading>Next milestones</SubHeading></div>
          <ul className="mt-3 space-y-4">
            {next.map((a) => (
              <li key={a.def.id}>
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-sm font-medium">{a.def.title}</p>
                  <p className="text-xs tabular-nums text-muted">{formatNumber(a.current)} / {formatNumber(a.def.target)}</p>
                </div>
                <p className="text-xs text-muted">{a.def.description}</p>
                <div className="mt-2"><ProgressBar value={a.progress} size="sm" label={`${a.def.title}: ${a.current} of ${a.def.target}`} /></div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
