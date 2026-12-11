import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboard } from "../app/src/game.ts";
import { acceptedWorkoutRecords, profileDisplayName } from "../app/src/data/remoteProgress.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SupabaseProgressRepository, SUBMISSION_COLUMNS, SUBMISSION_PAGE_SIZE, WorkoutLoadError } from "../app/src/data/supabaseProgressRepository.ts";
import { DEMO_SCOPE, LOCAL_SCOPE, accountScope, reconcileEntry, stateForScope, type ScopedEntry } from "../app/src/data/dashboardScope.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
// Wednesday 9 Dec 2026, midday local time, so the calendar week is Mon 7 to Sun 13.
const NOW = new Date(2026, 11, 9, 12, 0, 0);
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour, 0, 0).toISOString();
let n = 0;
const row = (owner: string, status: string, reps: number, day: number, extra: Record<string, unknown> = {}) => ({
  id: `s-${++n}`, user_id: owner, status, reps, duration_seconds: 60, started_at: at(day), ...extra,
});

// ---- Accepted-only calculations ----

test("only accepted rows count toward totals, personal best and recent activity", () => {
  const rows = [
    row(A, "accepted", 20, 7),
    row(A, "pending", 50, 8),
    row(A, "rejected", 90, 8),
    row(A, "accepted", 30, 9),
  ];
  const records = acceptedWorkoutRecords(rows, A);
  assert.equal(records.length, 2);
  const data = buildDashboard({ profile: { id: A, displayName: "Sam", handle: "", memberSince: "2026-01-01" }, workouts: records, bonusXp: 0, weeklyRank: null }, NOW);
  assert.equal(data.stats.totalReps, 50, "total accepted push-ups");
  assert.equal(data.stats.bestSet, 30, "personal best = highest accepted workout");
  assert.equal(data.stats.totalWorkouts, 2);
  assert.equal(data.stats.repsThisWeek, 50, "weekly activity uses accepted rows only");
  assert.equal(data.recent.length, 2);
  assert.equal(data.recent[0].workout.reps, 30, "most recent first");
});

test("malformed, foreign, duplicate and unknown-status rows never count", () => {
  const rows: unknown[] = [
    row(B, "accepted", 99, 8),                       // another owner
    row(A, "accepted", 0, 8),                        // zero reps
    row(A, "accepted", 5, 8, { started_at: "soon" }), // bad date
    row(A, "accepted", 5, 8, { duration_seconds: 0 }),
    { ...row(A, "accepted", 12, 8), id: "dup" },
    { ...row(A, "accepted", 12, 8), id: "dup" },    // duplicate id
    { ...row(A, "accepted", 7, 8), id: "" },
    null,
    "garbage",
  ];
  const records = acceptedWorkoutRecords(rows, A);
  assert.deepEqual(records.map((r) => r.reps), [12]);
});

test("account XP stays disabled: accepted workouts carry zero XP and never change the level", () => {
  const [w] = acceptedWorkoutRecords([row(A, "accepted", 10, 8), row(A, "accepted", 40, 8)], A);
  assert.equal(w.xpEarned, 0);
  const data = buildDashboard({ profile: { id: A, displayName: "Sam", handle: "", memberSince: "2026-01-01" }, workouts: [w], bonusXp: 0, weeklyRank: null }, NOW);
  assert.equal(data.level.totalXp, 0);
  assert.equal(data.level.level, 1);
  assert.equal(data.weeklyRank, null);
  assert.equal(data.stats.totalReps, 10, "push-up totals still update");
});

test("display name falls back to the generic name and trims real names", () => {
  assert.equal(profileDisplayName(null), "Athlete");
  assert.equal(profileDisplayName({ display_name: "   " }), "Athlete");
  assert.equal(profileDisplayName({ display_name: "  Sam  " }), "Sam");
});

// ---- Empty states ----

test("an account with no accepted workouts gets a clean empty dashboard", () => {
  const records = acceptedWorkoutRecords([row(A, "pending", 10, 8), row(A, "rejected", 10, 8)], A);
  assert.deepEqual(records, []);
  const data = buildDashboard({ profile: { id: A, displayName: "Sam", handle: "", memberSince: "2026-01-01" }, workouts: records, bonusXp: 0, weeklyRank: null }, NOW);
  assert.equal(data.stats.totalWorkouts, 0);
  assert.equal(data.stats.totalReps, 0);
  assert.equal(data.stats.bestSet, 0);
  assert.equal(data.stats.currentStreak, 0);
  assert.deepEqual(data.recent, []);
});

// ---- Repository against a simulated server (applies filters the way PostgREST does) ----

type Query = {
  table: string;
  filters: [string, unknown][];
  orders: string[];
  range: [number, number] | null;
};

function fakeServer(opts: {
  rows?: Record<string, unknown>[];
  profiles?: Record<string, { display_name: string | null }>;
  workoutError?: boolean;
  profileError?: boolean;
  ignoreFilters?: boolean;
} = {}) {
  const queries: Query[] = [];
  const client = {
    from(table: string) {
      const q: Query = { table, filters: [], orders: [], range: null };
      const builder = {
        select() { return builder; },
        eq(col: string, val: unknown) { q.filters.push([col, val]); return builder; },
        order(col: string) { q.orders.push(col); return builder; },
        range(from: number, to: number) { q.range = [from, to]; return builder; },
        maybeSingle() { return builder; },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          queries.push(q);
          return Promise.resolve(answer(q)).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  function answer(q: Query) {
    if (q.table === "profiles") {
      if (opts.profileError) return { data: null, error: { message: "boom" } };
      const id = q.filters.find(([c]) => c === "id")?.[1] as string;
      const p = opts.profiles?.[id];
      return { data: p ?? null, error: null };
    }
    if (opts.workoutError) return { data: null, error: { message: "relation details must not leak" } };
    let rows = (opts.rows ?? []).filter((r) => opts.ignoreFilters || q.filters.every(([c, v]) => r[c] === v));
    rows = [...rows].sort((x, y) => String(x.started_at).localeCompare(String(y.started_at)) || String(x.id).localeCompare(String(y.id)));
    if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
    return { data: rows, error: null };
  }
  return { client, queries };
}

const snapshotFor = (userId: string, server: ReturnType<typeof fakeServer>) =>
  new SupabaseProgressRepository(server.client as never, userId, "2026-01-05T10:00:00.000Z").load();

test("loads only the signed-in user's accepted submissions, with owner and status filters on the query", async () => {
  const rows = [row(A, "accepted", 20, 7), row(A, "pending", 9, 7), row(B, "accepted", 40, 7), row(B, "accepted", 41, 8), row(B, "accepted", 42, 9)];
  const server = fakeServer({ rows, profiles: { [A]: { display_name: "Alex" }, [B]: { display_name: "Bo" } } });
  const snap = await snapshotFor(A, server);
  assert.deepEqual(snap.workouts.map((w) => w.reps), [20]);
  assert.equal(snap.profile.displayName, "Alex");
  assert.equal(snap.profile.memberSince, "2026-01-05");
  const submissionQuery = server.queries.find((q) => q.table === "workout_submissions")!;
  assert.deepEqual(submissionQuery.filters, [["user_id", A], ["status", "accepted"]]);
  assert.deepEqual(submissionQuery.orders, ["started_at", "id"]);
});

test("user isolation holds even if the server returned another owner's rows", async () => {
  const rows = [row(A, "accepted", 20, 7), row(B, "accepted", 99, 7)];
  const server = fakeServer({ rows, ignoreFilters: true, profiles: {} });
  const snap = await snapshotFor(A, server);
  assert.deepEqual(snap.workouts.map((w) => w.reps), [20]);
});

test("a rejected or pending row is excluded even if the server returned it", async () => {
  const rows = [row(A, "pending", 9, 7), row(A, "rejected", 9, 7), row(A, "accepted", 11, 7)];
  const server = fakeServer({ rows, ignoreFilters: true, profiles: {} });
  const snap = await snapshotFor(A, server);
  assert.deepEqual(snap.workouts.map((w) => w.reps), [11]);
});

test("pagination reads every accepted row across pages", async () => {
  const total = SUBMISSION_PAGE_SIZE * 2 + 37;
  const rows = Array.from({ length: total }, (_, i) => ({
    id: `p-${String(i).padStart(6, "0")}`, user_id: A, status: "accepted", reps: 1 + (i % 50), duration_seconds: 30, started_at: at(1 + (i % 9)),
  }));
  const server = fakeServer({ rows, profiles: {} });
  const snap = await snapshotFor(A, server);
  assert.equal(snap.workouts.length, total);
  assert.equal(server.queries.filter((q) => q.table === "workout_submissions").length, 3);
});

test("a profile error falls back to the generic name and still loads workouts", async () => {
  const server = fakeServer({ rows: [row(A, "accepted", 8, 7)], profileError: true });
  const snap = await snapshotFor(A, server);
  assert.equal(snap.profile.displayName, "Athlete");
  assert.equal(snap.workouts.length, 1);
});

test("a workout error throws a message with the code but never the raw server text", async () => {
  const server = fakeServer({ workoutError: true, profiles: {} });
  await assert.rejects(() => snapshotFor(A, server), (err: Error) => {
    assert.ok(err instanceof WorkoutLoadError);
    assert.equal(err.message, "Could not load your workouts (code unknown, HTTP unknown).");
    assert.doesNotMatch(err.message, /relation|details/);
    return true;
  });
});

test("regression: a PostgREST error surfaces its code and status instead of being replaced by a generic message", async () => {
  const errs: unknown[] = [];
  const server = fakeServer({ profiles: {} });
  const original = server.client.from;
  server.client.from = (table: string) => {
    if (table !== "workout_submissions") return original.call(server.client, table);
    const failing = {
      select() { return failing; }, eq() { return failing; }, order() { return failing; }, range() { return failing; },
      then(resolve: (v: unknown) => unknown) { return Promise.resolve({ data: null, error: { code: "42703", message: "column x does not exist" }, status: 400 }).then(resolve); },
    };
    return failing as never;
  };
  const origError = console.error;
  console.error = (...a: unknown[]) => { errs.push(a); };
  try {
    await assert.rejects(() => snapshotFor(A, server), (err: WorkoutLoadError) => {
      assert.equal(err.code, "42703");
      assert.equal(err.status, 400);
      assert.match(err.message, /code 42703, HTTP 400/);
      return true;
    });
  } finally {
    console.error = origError;
  }
  assert.ok(errs.length >= 1, "the detailed error is logged for diagnosis");
});

test("regression: every column the repository selects exists on workout_submissions in the migrations", () => {
  const sql = readFileSync(fileURLToPath(new URL("../supabase/migrations/20261207000100_initial_database_foundation.sql", import.meta.url)), "utf8");
  const block = sql.slice(sql.indexOf("create table public.workout_submissions"));
  const body = block.slice(0, block.indexOf(");"));
  for (const col of SUBMISSION_COLUMNS.split(",").map((c) => c.trim())) {
    assert.match(body, new RegExp(`^\\s+${col}\\s`, "m"), `column ${col} is missing from the schema`);
  }
});

test("an account with no accepted rows loads an empty snapshot", async () => {
  const server = fakeServer({ rows: [row(A, "pending", 8, 7)], profiles: {} });
  const snap = await snapshotFor(A, server);
  assert.deepEqual(snap.workouts, []);
});

// ---- Account switching, sign-out and cache scope ----

const readyFor = (scope: string): ScopedEntry => ({
  scope,
  state: { status: "ready", data: buildDashboard({ profile: { id: "x", displayName: "x", handle: "", memberSince: "2026-01-01" }, workouts: [], bonusXp: 0, weeklyRank: null }, NOW) },
});

test("switching accounts never shows the previous account's numbers, even before a reload", () => {
  const cachedA = readyFor(accountScope(A));
  assert.equal(stateForScope(cachedA, accountScope(A)).status, "ready");
  assert.equal(stateForScope(cachedA, accountScope(B)).status, "loading");
  assert.equal(reconcileEntry(cachedA, accountScope(B)), null, "A's cache is released on switch");
});

test("sign-out clears the account's data at once and shows the local experience only", () => {
  const cachedA = readyFor(accountScope(A));
  assert.equal(stateForScope(cachedA, LOCAL_SCOPE).status, "loading");
  assert.equal(reconcileEntry(cachedA, LOCAL_SCOPE), null);
});

test("signing back into the same account reloads rather than trusting a stale cache from another scope", () => {
  const cachedA = readyFor(accountScope(A));
  const released = reconcileEntry(cachedA, LOCAL_SCOPE);
  assert.equal(released, null);
  assert.equal(stateForScope(released, accountScope(A)).status, "loading");
});

test("demo and local scopes never display account data", () => {
  const cachedA = readyFor(accountScope(A));
  assert.equal(stateForScope(cachedA, DEMO_SCOPE).status, "loading");
  assert.equal(stateForScope(null, LOCAL_SCOPE).status, "loading");
});

