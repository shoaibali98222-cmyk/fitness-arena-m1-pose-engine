import type { DashboardData } from "../../game.ts";
import { formatNumber } from "../../lib/format.ts";
import { StatTile } from "../ui/StatTile.tsx";
import { AchievementsCard } from "./AchievementsCard.tsx";
import { HeroCard } from "./HeroCard.tsx";
import { MissionsCard } from "./MissionsCard.tsx";
import { QuickNav } from "./QuickNav.tsx";
import { RecentActivityCard } from "./RecentActivityCard.tsx";
import { WeeklyActivityCard } from "./WeeklyActivityCard.tsx";
import { showsStreak, statTileKeys, type DashboardMode } from "./dashboardModes.ts";

/**
 * The whole dashboard from already-computed data. Pure presentation: no loading, no fetching.
 * `mode` says where the numbers come from; "demo" is labelled so sample data is never mistaken for progress.
 */
export function DashboardView({ data, greeting, mode = "local" }: { data: DashboardData; greeting: string; mode?: DashboardMode }) {
  const { stats } = data;
  const demo = mode === "demo";
  // Account mode shows only the agreed statistics. XP, missions, achievements and streaks stay locked.
  const rewardsLocked = mode === "account" && data.rewardsEnabled !== true;
  const tiles = new Set(statTileKeys(mode, data.rewardsEnabled === true));
  return (
    <div className="space-y-4">
      <h1 className="sr-only">Dashboard</h1>
      {demo && (
        <p role="note" className="rounded-xl border border-energy/40 bg-energy/10 px-4 py-2.5 text-sm text-energy">
          Demo data for design review. These numbers are not your progress.
        </p>
      )}
      <HeroCard data={data} greeting={greeting} showXp={!rewardsLocked} showStreak={showsStreak(mode, data.rewardsEnabled === true)} />

      <section aria-label="Workout overview" className={`grid grid-cols-2 gap-3 ${tiles.size === 4 ? "md:grid-cols-4" : "md:grid-cols-2"}`}>
        {tiles.has("workouts") && <StatTile icon="workout" label="Workouts" value={formatNumber(stats.totalWorkouts)} hint={`${stats.activeDaysThisWeek} of 7 days active this week`} />}
        {tiles.has("push-ups") && <StatTile icon="bolt" label="Push-ups" value={formatNumber(stats.totalReps)} hint={`${formatNumber(stats.repsThisWeek)} this week`} />}
        {tiles.has("streak") && <StatTile icon="flame" label="Current streak" value={`${stats.currentStreak} ${stats.currentStreak === 1 ? "day" : "days"}`} hint={`Longest: ${stats.longestStreak}`} />}
        {tiles.has("best-set") && <StatTile icon="trophy" label="Best set" value={formatNumber(stats.bestSet)} hint="push-ups in one workout" />}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <MissionsCard missions={data.missions} done={data.missionsDone} locked={rewardsLocked} />
        <WeeklyActivityCard stats={stats} />
        <RecentActivityCard recent={data.recent} today={data.today} showXp={!rewardsLocked} />
        <AchievementsCard achievements={data.achievements} today={data.today} locked={rewardsLocked} />
      </div>

      <QuickNav data={data} rewardsLocked={rewardsLocked} />

      <p className="pt-2 text-xs text-muted">
        {demo
          ? "Demo mode (development only). Remove ?demo=1 to see your own progress."
          : mode === "account" && data.rewardsEnabled
            ? "Totals, XP, missions, achievements and streaks come from workouts your account has had accepted by the server. Days follow your account time zone."
          : mode === "account"
            ? "Totals and activity come from workouts your account has had accepted by the server. Rewards are not enabled yet, so XP, missions, achievements and streaks are hidden."
            : "Progress is saved in this browser only (Local Storage). Sign in to count Standard workouts toward your account."}
      </p>
    </div>
  );
}
