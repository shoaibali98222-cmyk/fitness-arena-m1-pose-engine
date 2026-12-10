import type { DashboardData } from "../../game.ts";
import { formatNumber } from "../../lib/format.ts";
import { StatTile } from "../ui/StatTile.tsx";
import { showsStreak, statTileKeys } from "./dashboardModes.ts";
import { AchievementsCard } from "./AchievementsCard.tsx";
import { HeroCard } from "./HeroCard.tsx";
import { MissionsCard } from "./MissionsCard.tsx";
import { QuickNav } from "./QuickNav.tsx";
import { RecentActivityCard } from "./RecentActivityCard.tsx";
import { WeeklyActivityCard } from "./WeeklyActivityCard.tsx";

/**
 * The whole dashboard from already-computed data. Pure presentation: no loading, no fetching.
 * `mode` says where the numbers come from; "demo" is labelled so sample data is never mistaken for progress.
 */
export function DashboardView({ data, greeting, mode = "local" }: { data: DashboardData; greeting: string; mode?: "local" | "demo" | "account" }) {
  const { stats } = data;
  const demo = mode === "demo";
  // Account mode: XP, missions and achievements stay disabled (the reward gate is closed for accounts).
  const rewardsLocked = mode === "account";
  const tiles = new Set(statTileKeys(mode));
  return (
    <div className="space-y-4">
      <h1 className="sr-only">Dashboard</h1>
      {demo && (
        <p role="note" className="rounded-xl border border-energy/40 bg-energy/10 px-4 py-2.5 text-sm text-energy">
          Demo data for design review. These numbers are not your progress.
        </p>
      )}
      <HeroCard data={data} greeting={greeting} showXp={!rewardsLocked} showStreak={showsStreak(mode)} />

      <section aria-label="Workout overview" className="grid grid-cols-2 gap-3 md:grid-cols-4">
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
          : mode === "account"
            ? "Synced to your account. Only workouts the server has accepted count toward these numbers."
            : "Progress is saved in this browser only. Sign in to see your accepted workouts on any device."}
      </p>
    </div>
  );
}
