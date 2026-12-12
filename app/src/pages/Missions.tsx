import { Card, EmptyNote } from "../components/ui/Card.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { ProgressBar } from "../components/ui/ProgressBar.tsx";
import { MissionCard } from "../components/missions/MissionCard.tsx";
import { MilestoneGrid } from "../components/missions/MilestoneGrid.tsx";
import { useAuth } from "../auth/useAuth.ts";
import { missionsAccess } from "../data/missionsAccess.ts";
import { useMissions } from "../data/useMissions.ts";
import { useAccountMissions } from "../data/useAccountMissions.ts";
import type { MissionsView } from "../data/missionsView.ts";
import { WEEKLY_CHALLENGES, type TieredMissionDef } from "../game.ts";
import { Link } from "react-router-dom";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Missions: daily, beginner, weekly and milestones. Rewards stay locked until validation. Beta practice is shown
 * as clearly labelled practice indicators only. It never completes a mission, earns XP or extends a streak.
 */
export function Missions() {
  const auth = useAuth();
  const access = missionsAccess(auth.status);
  // Signed-in accounts see the SERVER's persisted progress, or the locked card when rewards are off/unavailable.
  if (access === "account-locked") return <AccountMissions userId={auth.user?.id ?? null} />;
  if (access === "checking") {
    return (
      <div className="space-y-4" aria-busy="true">
        <h1 className="text-2xl font-semibold tracking-tight">Missions</h1>
        <EmptyNote>Checking your account…</EmptyNote>
      </div>
    );
  }
  return <LocalMissions />;
}

function LockedForAccounts() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Missions</h1>
      <Card title="Locked for accounts" subtitle="Rewards are not enabled yet">
        <p className="text-sm text-muted">Account progress for these challenges is not available yet. XP, achievements and streaks stay locked until workouts are validated.</p>
        <p className="mt-3 text-sm text-muted">Your accepted push-ups still count on the Dashboard.</p>
      </Card>
    </div>
  );
}

function AccountMissions({ userId }: { userId: string | null }) {
  const state = useAccountMissions(userId);
  if (state.status === "loading") {
    return (
      <div className="space-y-4" aria-busy="true">
        <h1 className="text-2xl font-semibold tracking-tight">Missions</h1>
        <EmptyNote>Loading your missions…</EmptyNote>
      </div>
    );
  }
  if (state.status === "locked") return <LockedForAccounts />;
  return <MissionsBody v={state.view} account />;
}

function LocalMissions() {
  const { state, lastSkip, skip } = useMissions();

  if (state.status === "loading") {
    return (
      <div className="space-y-4" aria-busy="true">
        <h1 className="text-2xl font-semibold tracking-tight">Missions</h1>
        <EmptyNote>Loading your missions…</EmptyNote>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <Card title="Missions could not be loaded">
        <p className="text-sm text-muted">{state.message}</p>
      </Card>
    );
  }

  return <MissionsBody v={state.view} lastSkip={lastSkip} skip={skip} />;
}

function MissionsBody({ v, account = false, lastSkip = null, skip }: {
  v: MissionsView; account?: boolean;
  lastSkip?: ReturnType<typeof useMissions>["lastSkip"]; skip?: ReturnType<typeof useMissions>["skip"];
}) {
  const onSkip = (row: { id: string; periodKey: string }) => {
    const def = WEEKLY_CHALLENGES.find((w) => w.id === row.id) as TieredMissionDef | undefined;
    if (def && skip) skip(def);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-muted">Play</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Missions</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">Complete challenges, build your streak and climb the ranks.</p>
        </div>
        <Chip tone="accent">{v.levelTitle} · Level {v.level}</Chip>
      </header>

      <Card title="Rewards" subtitle={v.rewardsOpen ? "Earned from validated workouts" : "Locked until your workouts are validated"}>
        <p className="text-sm text-muted">
          {v.rewardsOpen
            ? "Completed missions and unlocked milestones add XP to your level."
            : "Rewards unlock after counting is validated. Until then, missions show progress but award nothing."}
        </p>
        <div className="mt-4">
          <ProgressBar value={v.levelFraction} label="Level progress" />
        </div>
      </Card>

      <section aria-labelledby="sec-start" className="space-y-3">
        <h2 id="sec-start" className="text-base font-semibold tracking-tight">Getting started</h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {v.beginner.map((r) => <MissionCard key={r.id} row={r} rewardsOpen={v.rewardsOpen} />)}
        </ul>
      </section>

      <section aria-labelledby="sec-today" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="sec-today" className="text-base font-semibold tracking-tight">Today</h2>
          <p className="text-xs text-muted">Required</p>
        </div>
        <ul className="grid gap-3 md:grid-cols-3">
          {v.daily.map((r) => <MissionCard key={r.id} row={r} rewardsOpen={v.rewardsOpen} />)}
        </ul>
      </section>

      <section aria-labelledby="sec-week" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="sec-week" className="text-base font-semibold tracking-tight">This week</h2>
          <p className="text-xs text-muted">{account ? "Optional" : "Optional: you can skip these"}</p>
        </div>
        {lastSkip && !lastSkip.ok && (
          <p role="status" className="rounded-xl bg-energy/10 px-4 py-3 text-sm text-energy">That mission could not be skipped ({lastSkip.reason}). Nothing changed.</p>
        )}
        <ul className="grid gap-3 md:grid-cols-3">
          {v.weekly.map((r) => <MissionCard key={r.id} row={r} rewardsOpen={v.rewardsOpen} onSkip={account ? undefined : onSkip} />)}
        </ul>
      </section>

      {!account && <section aria-labelledby="sec-practice" className="space-y-3">
        <h2 id="sec-practice" className="text-base font-semibold tracking-tight">Practice</h2>
        <Card>
          <p className="text-sm text-muted">
            Your Beta sessions show here as practice. Practice earns no XP, completes no missions, and does not extend your streak.
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="rounded-xl bg-raised px-3 py-2.5"><dt className="text-xs text-muted">Sessions</dt><dd className="text-lg font-semibold tabular-nums">{v.practice.sessions}</dd></div>
            <div className="rounded-xl bg-raised px-3 py-2.5"><dt className="text-xs text-muted">Reps today</dt><dd className="text-lg font-semibold tabular-nums">{v.practice.repsToday}</dd></div>
            <div className="rounded-xl bg-raised px-3 py-2.5"><dt className="text-xs text-muted">Active days this week</dt><dd className="text-lg font-semibold tabular-nums">{v.practice.activeDaysThisWeek}</dd></div>
            <div className="rounded-xl bg-raised px-3 py-2.5"><dt className="text-xs text-muted">Practice days in a row</dt><dd className="text-lg font-semibold tabular-nums">{v.practice.practiceStreak}</dd></div>
          </dl>
        </Card>
      </section>}

      <section aria-labelledby="sec-milestones" className="space-y-3">
        <h2 id="sec-milestones" className="text-base font-semibold tracking-tight">Milestones</h2>
        <MilestoneGrid milestones={v.milestones} rewardsOpen={v.rewardsOpen} />
      </section>

      <p className="text-xs text-muted">
        Missions reset on their own schedule: daily missions each day, weekly challenges each Monday. Your progress is kept on this device.
        <Link to="/workout" className={`ml-2 underline ${focusRing}`}>Start a workout</Link>
      </p>
    </div>
  );
}
