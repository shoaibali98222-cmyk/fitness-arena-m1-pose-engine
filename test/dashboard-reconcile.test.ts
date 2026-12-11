
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SupabaseProgressRepository } from "../app/src/data/supabaseProgressRepository.ts";
import { acceptedWorkoutRecords } from "../app/src/data/remoteProgress.ts";
import { buildAccountDashboard, buildDashboard, type WorkoutRecord } from "../game/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p: string) => readFileSync(root + p, "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date(2026, 11, 10, 14, 0);
const at = (day: number) => new Date(2026, 11, day, 9, 0, 0).toISOString();
let n = 0;
const row = (owner: string, status: string, reps: number, day: number) => ({ id: `r-${++n}`, user_id: owner, status, reps, duration_seconds: 60, started_at: at(day) });

/** A fake client that, like RLS, only returns the signed-in user's rows. */
function client(rows: Record<string, unknown>[], signedInAs: string) {
  return {
    from(table: string) {
      const f: Array<[string, unknown]> = [];
      let range: [number, number] | null = null;
      const b = {
        select() { return b; }, eq(c: string, v: unknown) { f.push([c, v]); return b; }, order() { return b; },
        range(a: number, z: number) { range = [a, z]; return b; }, maybeSingle() { return b; },
        then(resolve: (v: unknown) => unknown) {
          if (table === "profiles") return Promise.resolve({ data: { display_name: signedInAs === A ? "Alex" : "Bo" }, error: null }).then(resolve);
          let out = rows.filter((r) => r.user_id === signedInAs && f.every(([c, v]) => r[c] === v));
          if (range) out = out.slice(range[0], range[1] + 1);
          return Promise.resolve({ data: out, error: null }).then(resolve);
        },
      };
      return b;
    },
  } as never;
}

const rows = [row(A, "accepted", 20, 8), row(A, "accepted", 31, 9), row(A, "pending", 99, 9), row(A, "rejected", 99, 9), row(B, "accepted", 77, 9)];

test("account A's dashboard is built from A's accepted rows only, and rewards stay closed", async () => {
  const snap = await new SupabaseProgressRepository(client(rows, A), A, "2026-11-20T10:00:00.000Z").load();
  const d = buildAccountDashboard(snap, NOW);
  assert.equal(d.stats.totalReps, 51);
  assert.equal(d.stats.bestSet, 31);
  assert.equal(d.stats.totalWorkouts, 2);
  assert.equal(d.profile.displayName, "Alex");
  assert.equal(d.profile.memberSince, "2026-11-20");
  assert.equal(d.level.totalXp, 0);
  assert.equal(d.achievements.unlockedCount, 0);
  assert.equal(d.missionsDone, 0);
  assert.equal(d.stats.currentStreak, 0);
});

test("account B never sees A's history and A never sees B's", async () => {
  const a = await new SupabaseProgressRepository(client(rows, A), A, null).load();
  const b = await new SupabaseProgressRepository(client(rows, B), B, null).load();
  assert.deepEqual(a.workouts.map((w) => w.reps).sort(), [20, 31]);
  assert.deepEqual(b.workouts.map((w) => w.reps), [77]);
  assert.equal(b.profile.id, B);
});

test("even records carrying XP (a data-layer mistake) cannot grant a reward through the account builder", () => {
  const forged: WorkoutRecord[] = acceptedWorkoutRecords([row(A, "accepted", 40, 9), row(A, "accepted", 40, 10)], A).map((w) => ({ ...w, xpEarned: 500 }));
  const snap = { profile: { id: A, displayName: "A", handle: "", memberSince: "2026-11-20" }, workouts: forged, bonusXp: 250, weeklyRank: null };
  const gated = buildAccountDashboard(snap, NOW);
  assert.equal(gated.level.totalXp, 0);
  assert.ok(gated.recent.every((r) => r.xp === 0));
  assert.ok(buildDashboard(snap, NOW).level.totalXp > 0, "the ungated builder would have granted it");
});

test("the hook delegates scope isolation and stale-request protection to ScopedResource", () => {
  const src = code("app/src/data/useDashboard.ts");

  assert.match(src, /new ScopedResource<DashboardData>\(\)/);
  assert.match(src, /resource\.read\(scope\)/);
  assert.match(src, /resource\.load\(\s*scope,/);
  assert.match(src, /return \(\) => resource\.cancel\(\)/);
});

test("the page uses the gated builder for real and local data, the plain builder only for the labelled demo", () => {
  const page = code("app/src/pages/Dashboard.tsx");
  assert.match(page, /build: source === "demo" \? buildDashboard : buildAccountDashboard/);
  assert.match(page, /auth\.status === "loading"\) return <DashboardSkeleton/);
  assert.match(page, /<SyncNotice userId=\{userId\}/);
  assert.match(page, /source === "account" && userId/);
});

test("the sync notice reads only the signed-in user's own queue and is the only dashboard file that touches the outbox", () => {
  const notice = code("app/src/components/dashboard/SyncNotice.tsx");
  assert.match(notice, /useOutboxState\(userId\)/);
  assert.doesNotMatch(notice, /localStorage|insert\(|update\(|delete\(/);
  for (const f of ["app/src/pages/Dashboard.tsx", "app/src/data/useDashboard.ts", "app/src/data/supabaseProgressRepository.ts", "app/src/data/remoteProgress.ts", "app/src/data/dashboardScope.ts"]) {
    assert.doesNotMatch(code(f), /outbox/i, f);
  }
});

test("Missions never touches mission state for an account before the lock", () => {
  const page = code("app/src/pages/Missions.tsx");
  assert.ok(page.indexOf('access === "account-locked"') < page.indexOf("useMissions()"), "the lock comes first, and the hook lives in the local-only component");
  assert.match(page, /return <LocalMissions \/>/);
});
