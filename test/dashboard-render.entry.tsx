/// <reference types="vite/client" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext, type AuthContextValue, type AuthStatus } from "../app/src/auth/AuthProvider.tsx";
import { DashboardView } from "../app/src/components/dashboard/DashboardView.tsx";
import { Missions } from "../app/src/pages/Missions.tsx";
import { buildAccountDashboard, type ProgressSnapshot, type WorkoutRecord } from "../game/index.ts";

const html = (el: unknown) => renderToStaticMarkup(el as never);
const NOW = new Date(2026, 11, 10, 14, 0);
const rec = (n: number, day: string, reps: number): WorkoutRecord => ({
  id: `w-${n}`, dayKey: day, startedAt: `${day}T09:00:00.000Z`, exercise: "pushups", reps, durationSec: 60, xpEarned: 0,
});
// Four consecutive days of accepted workouts, so a streak WOULD exist if it were not gated.
const snapshot: ProgressSnapshot = {
  profile: { id: "u", displayName: "Real User", handle: "", memberSince: "2026-11-20" },
  workouts: [rec(1, "2026-12-07", 10), rec(2, "2026-12-08", 12), rec(3, "2026-12-09", 14), rec(4, "2026-12-10", 31)],
  bonusXp: 0, weeklyRank: null,
};
const data = buildAccountDashboard(snapshot, NOW);
const view = (mode: "local" | "demo" | "account") =>
  html(h(MemoryRouter, null, h(DashboardView, { data, greeting: "Good afternoon", mode })));

function authValue(status: AuthStatus): AuthContextValue {
  const never = async () => ({ kind: "error", message: "unused" }) as const;
  return { status, user: status === "signed-in" ? ({ id: "u", email: "a@b.c", user_metadata: {} } as never) : null, session: null, signUp: never, signIn: never, signOut: never };
}
const missions = (status: AuthStatus) => html(h(AuthContext.Provider, { value: authValue(status) }, h(MemoryRouter, null, h(Missions))));

test("account mode shows the real statistics: push-up total, personal best, weekly and recent activity", () => {
  const out = view("account");
  assert.match(out, />Push-ups</);
  assert.match(out, />Best set</);
  assert.match(out, />67</, "10 + 12 + 14 + 31 accepted push-ups");
  assert.match(out, />31</, "personal best");
  assert.match(out, /Recent activity/);
  assert.match(out, /Weekly activity|This week/i);
  assert.match(out, /31 reps/);
});

test("account mode shows no workout-count tile, no streak, no level, no XP and no mission or achievement progress", () => {
  const out = view("account");
  assert.doesNotMatch(out, />Workouts</);
  assert.doesNotMatch(out, /Current streak|-day streak|Longest:/);
  assert.doesNotMatch(out, /Progress to Level|XP to go|XP total|Level \d/);
  assert.doesNotMatch(out, /\+\d+ XP/);
  assert.doesNotMatch(out, /of \d+ complete|\d of \d+ done today|\d+ of \d+ unlocked/);
  assert.match(out, /Missions are locked for accounts/);
  assert.match(out, /Achievements are locked for accounts/);
  assert.match(out, /Locked for now/, "the Missions shortcut does not advertise progress");
  assert.doesNotMatch(out, /Start your first workout to earn XP|daily missions are waiting|mission left|missions? left/);
});

test("the account data itself carries no streak or XP, although four consecutive days were accepted", () => {
  assert.equal(data.stats.currentStreak, 0, "streak is gated at the data level too");
  assert.equal(data.level.totalXp, 0);
  assert.equal(data.stats.totalReps, 67);
});

test("signed-out (local) and demo dashboards keep all four tiles, level and mission cards unchanged", () => {
  for (const mode of ["local", "demo"] as const) {
    const out = view(mode);
    for (const label of ["Workouts", "Push-ups", "Current streak", "Best set"]) assert.match(out, new RegExp(`>${label}<`), `${mode}: ${label}`);
    assert.match(out, /Level \d/);
    assert.match(out, /Progress to Level/);
    assert.doesNotMatch(out, /locked for accounts/);
  }
});

test("Missions: signed-in accounts wait for the server's reward state and never render local or Beta progress", () => {
  // First paint: loading the account's persisted rewards. (Rewards off or unavailable resolves to the locked card.)
  const out = missions("signed-in");
  assert.match(out, /aria-busy="true"/);
  assert.match(out, /Loading your missions/);
  assert.doesNotMatch(out, /Practice|Beta sessions|Getting started|Milestones/);
});

test("Missions: checking shows a busy state; signed-out keeps the existing local page", () => {
  assert.match(missions("loading"), /aria-busy="true"/);
  assert.match(missions("loading"), /Checking your account/);
  assert.doesNotMatch(missions("loading"), /Locked for accounts/);
  const signedOut = missions("signed-out");
  assert.doesNotMatch(signedOut, /Locked for accounts/);
  assert.match(signedOut, /Loading your missions/);
});
