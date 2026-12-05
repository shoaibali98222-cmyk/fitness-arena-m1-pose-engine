import type { DashboardData } from "../../game.ts";
import { formatNumber } from "../../lib/format.ts";
import { StatTile } from "../ui/StatTile.tsx";
import { AchievementsCard } from "./AchievementsCard.tsx";
import { HeroCard } from "./HeroCard.tsx";
import { MissionsCard } from "./MissionsCard.tsx";
import { QuickNav } from "./QuickNav.tsx";
import { RecentActivityCard } from "./RecentActivityCard.tsx";
import { WeeklyActivityCard } from "./WeeklyActivityCard.tsx";

/** The whole dashboard from already-computed data. Pure presentation: no loading, no fetching. */
export function DashboardView({ data, greeting }: { data: DashboardData; greeting: string }) {
  const { stats } = data;
  return (
    <div className="space-y-4">
      <h1 className="sr-only">Dashboard</h1>
      <HeroCard data={data} greeting={greeting} />

      <section aria-label="Workout overview" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile icon="workout" label="Workouts" value={formatNumber(stats.totalWorkouts)} hint={`${stats.activeDaysLast7} of 7 days active`} />
        <StatTile icon="bolt" label="Push-ups" value={formatNumber(stats.totalReps)} hint={`${formatNumber(stats.repsLast7)} this week`} />
        <StatTile icon="flame" label="Current streak" value={`${stats.currentStreak} ${stats.currentStreak === 1 ? "day" : "days"}`} hint={`Longest: ${stats.longestStreak}`} />
        <StatTile icon="trophy" label="Best set" value={formatNumber(stats.bestSet)} hint="push-ups in one workout" />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <MissionsCard missions={data.missions} done={data.missionsDone} />
        <WeeklyActivityCard stats={stats} />
        <RecentActivityCard recent={data.recent} today={data.today} />
        <AchievementsCard achievements={data.achievements} today={data.today} />
      </div>

      <QuickNav data={data} />

      <p className="pt-2 text-xs text-muted">Sample data for design review. Your real progress will appear here once workouts are recorded.</p>
    </div>
  );
}
