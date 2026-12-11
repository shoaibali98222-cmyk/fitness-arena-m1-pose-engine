import { Link } from "react-router-dom";
import type { DashboardData } from "../../game.ts";
import { firstName, formatNumber, heroSummary, heroSummaryAccount } from "../../lib/format.ts";
import { Icon } from "../Icon.tsx";
import { Avatar } from "../ui/Avatar.tsx";
import { Chip } from "../ui/Chip.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";

/** Welcome, level, streak, the primary action, and progress to the next level. */
/**
 * `showXp` false (account mode) hides the level chip, the level progress and any XP wording.
 * `showStreak` false hides the streak chip. Both default to true, so local and demo dashboards are unchanged.
 */
export function HeroCard({ data, greeting, showXp = true, showStreak = true }: { data: DashboardData; greeting: string; showXp?: boolean; showStreak?: boolean }) {
  const { profile, level, stats } = data;
  return (
    <section aria-label="Welcome and level" className="rounded-xl border border-line bg-surface">
      <div className="flex flex-col gap-5 p-5 sm:p-6 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={profile.displayName} />
          <div className="min-w-0">
            <p className="text-sm text-muted">{greeting}</p>
            <p className="truncate text-2xl font-semibold tracking-tight">{firstName(profile.displayName)}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {showXp && <Chip tone="accent">Level {level.level} · {level.title}</Chip>}
              {showStreak && stats.currentStreak > 0 && (
                <Chip tone="energy">
                  <Icon name="flame" className="size-3.5" />
                  {stats.currentStreak}-day streak
                </Chip>
              )}
            </div>
          </div>
        </div>

        <div className="md:text-right">
          <Link
            to="/workout"
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-6 py-3.5 text-base font-semibold text-accent-ink transition-opacity hover:opacity-90 md:inline-flex md:w-auto"
          >
            <Icon name="play" className="size-5" />
            Start workout
          </Link>
          <p className="mt-2 text-xs text-muted">{showXp ? heroSummary(data) : heroSummaryAccount(data)}</p>
        </div>
      </div>

      {showXp && (
      <div className="border-t border-line p-5 sm:p-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium">Progress to Level {level.level + 1}</p>
          <p className="text-sm tabular-nums text-muted">
            <span className="font-semibold text-ink">{formatNumber(level.xpIntoLevel)}</span> / {formatNumber(level.xpForNextLevel)} XP
          </p>
        </div>
        <div className="mt-3">
          <ProgressBar value={level.fraction} label={`Progress to level ${level.level + 1}`} />
        </div>
        <p className="mt-2 text-xs text-muted">
          {formatNumber(level.xpRemaining)} XP to go · {formatNumber(level.totalXp)} XP total
        </p>
      </div>
      )}
    </section>
  );
}
