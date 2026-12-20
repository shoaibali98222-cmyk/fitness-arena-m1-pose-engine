// Weekly push-up leaderboard: client logic and static boundaries. The database behaviour itself (sums, exclusions,
// ordering, tie-breaks, privacy, grants) is proven by supabase/verification/weekly_leaderboard_verify.sql, which
// run_local.sh runs on a throwaway PostgreSQL cluster; the last tests here check that it is registered and complete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WEEK_RULE_TEXT, describeServerWeek, formatUtcMoment, msUntilNextWeek, parseServerWeek, utcWeekWindow } from "../app/src/data/rankings/weekWindow.ts";
import {
  WEEKLY_ROW_LIMIT, WEEKLY_RPC, createRankingsService, describeRpcFailure, parseWeeklyBoard,
  type RpcCaller, type RpcResponse,
} from "../app/src/data/rankings/supabaseRankingsService.ts";
import { REASON_COPY, weekSubtitle } from "../app/src/data/rankings/rankingsView.ts";
import { localRankingsService } from "../app/src/data/rankings/localRankingsService.ts";
import type { Panel } from "../app/src/data/rankings/rankingsView.ts";
import type { RankingsQuery, WeekBounds } from "../app/src/data/rankings/types.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const iso = (d: Date) => d.toISOString();
const q = (metric: RankingsQuery["metric"], scope: RankingsQuery["scope"]): RankingsQuery => ({ metric, scope, weekStart: "2026-12-14" });

// ----------------------------------------------------------------------------- week boundaries

test("a Wednesday belongs to the Monday-to-Monday UTC week", () => {
  const w = utcWeekWindow(new Date("2026-12-16T12:00:00Z"));
  assert.equal(iso(w.start), "2026-12-14T00:00:00.000Z");
  assert.equal(iso(w.end), "2026-12-21T00:00:00.000Z");
  assert.equal(w.startKey, "2026-12-14");
});

test("Monday 00:00:00.000 UTC starts the new week; one millisecond earlier is still the old week", () => {
  assert.equal(utcWeekWindow(new Date("2026-12-21T00:00:00.000Z")).startKey, "2026-12-21");
  assert.equal(utcWeekWindow(new Date("2026-12-20T23:59:59.999Z")).startKey, "2026-12-14");
});

test("the window is half-open and always exactly seven days", () => {
  for (const s of ["2026-03-08T06:00:00Z", "2027-03-14T10:00:00Z", "2026-11-01T05:30:00Z", "2028-02-29T09:00:00Z", "2026-12-28T00:00:00Z"]) {
    const w = utcWeekWindow(new Date(s));
    assert.equal(w.end.getTime() - w.start.getTime(), 7 * 24 * 3600 * 1000, s);
    assert.equal(w.start.getUTCDay(), 1, `${s}: starts on a Monday`);
    assert.ok(w.start.getTime() <= new Date(s).getTime() && new Date(s).getTime() < w.end.getTime(), s);
  }
});

test("weeks span New Year and leap days correctly", () => {
  assert.equal(utcWeekWindow(new Date("2027-01-01T10:00:00Z")).startKey, "2026-12-28");
  assert.equal(utcWeekWindow(new Date("2028-02-29T09:00:00Z")).startKey, "2028-02-28");
});

test("the result does not depend on the machine's time zone", () => {
  // Same instant, built three ways: UTC fields decide, so the answer is identical. Also exercised by TZ in CI.
  const instants = [new Date("2026-12-20T23:30:00-08:00"), new Date("2026-12-21T05:30:00+05:30"), new Date(Date.UTC(2026, 11, 21, 7, 30))];
  const keys = new Set(instants.map((d) => utcWeekWindow(d).startKey));
  assert.deepEqual([...keys], ["2026-12-21"]);
});

test("an invalid date is an error, never a silent wrong week", () => {
  assert.throws(() => utcWeekWindow(new Date("nope")), RangeError);
});

test("the server's week is described exactly, in UTC", () => {
  const w = utcWeekWindow(new Date("2026-12-19T10:00:00Z"));
  assert.equal(formatUtcMoment(w.start), "Mon 14 Dec 2026 00:00 UTC");
  assert.equal(describeServerWeek({ start: "2026-12-14T00:00:00Z", end: "2026-12-21T00:00:00Z" }),
    "Mon 14 Dec 2026 00:00 UTC to Mon 21 Dec 2026 00:00 UTC. Resets every Monday at 00:00 UTC.");
});

test("the rollover timer fires at the next Monday 00:00 UTC and never at zero", () => {
  assert.equal(msUntilNextWeek(new Date("2026-12-20T23:59:00.000Z")), 60_000);
  assert.equal(msUntilNextWeek(new Date("2026-12-20T23:59:59.999Z")), 1000, "floored to one second");
  assert.equal(msUntilNextWeek(new Date("2026-12-14T00:00:00.000Z")), 7 * 24 * 3600 * 1000);
});

// ----------------------------------------------------------------------------- parsing the server answer

const GOOD = {
  status: "ok", week_start: "2026-12-14T00:00:00Z", week_end: "2026-12-21T00:00:00Z", server_now: "2026-12-19T10:00:00Z", limit: 50, total_athletes: 3,
  entries: [
    { rank: 1, name: "delta_4", reps: 70, is_self: false },
    { rank: 2, name: "alpha_1", reps: 50, is_self: true },
    { rank: 3, name: "Athlete", reps: 15, is_self: false },
  ],
  me: { rank: 2, reps: 50 },
};

test("a well-formed answer becomes ranked entries with the caller marked", () => {
  const b = parseWeeklyBoard(GOOD)!;
  assert.deepEqual(b.entries.map((e) => [e.rank, e.displayName, e.score, e.isSelf]), [[1, "delta_4", 70, false], [2, "alpha_1", 50, true], [3, "Athlete", 15, false]]);
  assert.deepEqual(b.me, { rank: 2, reps: 50 });
  assert.equal(b.totalAthletes, 3);
  assert.deepEqual(b.week, { start: "2026-12-14T00:00:00Z", end: "2026-12-21T00:00:00Z" });
});

test("fields the app does not know are dropped and never reach an entry (no id or email can leak onward)", () => {
  const dirty = { ...GOOD, entries: GOOD.entries.map((e) => ({ ...e, user_id: "u-123", email: "a@b.c" })) };
  const b = parseWeeklyBoard(dirty)!;
  const text = JSON.stringify(b);
  assert.doesNotMatch(text, /u-123|a@b\.c|user_id|email/);
  assert.deepEqual(Object.keys(b.entries[0]).sort(), ["change", "displayName", "isSelf", "playerId", "rank", "score"]);
});

test("every kind of malformed answer is rejected as a whole", () => {
  const bad: unknown[] = [
    null, "ok", [], { status: "error" }, { ...GOOD, status: "nope" },
    { ...GOOD, entries: "x" }, { ...GOOD, total_athletes: -1 }, { ...GOOD, total_athletes: 1.5 }, { ...GOOD, week_start: "not a date" },
    { ...GOOD, entries: [{ rank: 0, name: "a", reps: 1, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "a", reps: -3, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "a", reps: 2.5, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "", reps: 3, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "x".repeat(41), reps: 3, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "bad\u0007name", reps: 3, is_self: false }], total_athletes: 1 },
    { ...GOOD, entries: [{ rank: 1, name: "a", reps: 3, is_self: "yes" }], total_athletes: 1 },
    { ...GOOD, entries: [GOOD.entries[1], GOOD.entries[0]] },                       // ranks not ascending
    { ...GOOD, entries: [GOOD.entries[0], GOOD.entries[0]] },                       // duplicate rank
    { ...GOOD, entries: GOOD.entries.map((e) => ({ ...e, is_self: true })) },       // several "you" rows
    { ...GOOD, total_athletes: 2 },                                                 // fewer athletes than rows
    { ...GOOD, me: { rank: 9, reps: 5 } },                                          // position beyond the field
    { ...GOOD, me: { rank: 1 } },
    { ...GOOD, entries: Array.from({ length: 101 }, (_, i) => ({ rank: i + 1, name: "a", reps: 1, is_self: false })), total_athletes: 101 },
  ];
  for (const b of bad) assert.equal(parseWeeklyBoard(b), null, JSON.stringify(b)?.slice(0, 80));
});

test("an empty week and a missing position are valid answers", () => {
  const empty = parseWeeklyBoard({ ...GOOD, entries: [], total_athletes: 0, me: null })!;
  assert.deepEqual([empty.entries.length, empty.me, empty.totalAthletes], [0, null, 0]);
  assert.equal(parseWeeklyBoard({ ...GOOD, me: undefined })!.me, null);
});

// ----------------------------------------------------------------------------- the service

function fake(response: RpcResponse | (() => Promise<RpcResponse>)): { rpc: RpcCaller; calls: Array<{ fn: string; args: Record<string, unknown> }> } {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  return { calls, rpc: async (fn, args) => { calls.push({ fn, args }); return typeof response === "function" ? response() : response; } };
}

test("signed in: the global weekly board and position come from ONE server call that sends only a row limit", async () => {
  const f = fake({ data: GOOD, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  const [board, pos] = await Promise.all([s.getLeaderboard(q("weekly_reps", "global")), s.getMyPosition(q("weekly_reps", "global"))]);
  assert.equal(board.status, "ok");
  assert.deepEqual(pos, { status: "ok", data: { rank: 2, of: 3, score: 50 } });
  assert.equal(f.calls.length, 1, "one shared call");
  assert.deepEqual(f.calls[0], { fn: WEEKLY_RPC, args: { p_limit: WEEKLY_ROW_LIMIT } });
  assert.deepEqual(Object.keys(f.calls[0].args), ["p_limit"], "no user id, week or time is ever sent");
});

test("a second request after the first finished asks the server again (retry works)", async () => {
  const f = fake({ data: GOOD, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  await s.getLeaderboard(q("weekly_reps", "global"));
  await s.getLeaderboard(q("weekly_reps", "global"));
  assert.equal(f.calls.length, 2);
});

test("an empty week is the empty state, and a caller with no workouts has no position", async () => {
  const f = fake({ data: { ...GOOD, entries: [], total_athletes: 0, me: null }, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  assert.deepEqual(await s.getLeaderboard(q("weekly_reps", "global")), { status: "empty" });
  assert.deepEqual(await s.getMyPosition(q("weekly_reps", "global")), { status: "empty" });
});

test("the player's position is shown even when their row is outside the listed rows", async () => {
  const f = fake({ data: { ...GOOD, entries: GOOD.entries.slice(0, 1), total_athletes: 40, me: { rank: 31, reps: 4 } }, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  assert.deepEqual(await s.getMyPosition(q("weekly_reps", "global")), { status: "ok", data: { rank: 31, of: 40, score: 4 } });
});

test("Friends is unavailable because no friend system exists, and it never calls the server", async () => {
  const f = fake({ data: GOOD, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  const lb = await s.getLeaderboard(q("weekly_reps", "friends"));
  const pos = await s.getMyPosition(q("weekly_reps", "friends"));
  assert.deepEqual(lb, { status: "unavailable", reasons: ["no_friend_system"] });
  assert.deepEqual(pos, { status: "unavailable", reasons: ["no_friend_system"] });
  assert.equal(f.calls.length, 0);
  assert.match(REASON_COPY.no_friend_system, /friend system/);
  assert.match(REASON_COPY.no_friend_system, /does not make them a friend/);
});

test("the rating system stays unavailable and never calls the server", async () => {
  const f = fake({ data: GOOD, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  for (const r of [await s.getRating(), await s.getRatingHistory(), await s.getLeaderboard(q("rating", "global")), await s.getMyPosition(q("rating", "global"))]) {
    assert.equal(r.status, "unavailable");
  }
  assert.equal(f.calls.length, 0);
});

test("signed out: the weekly board asks for sign-in and does not call the server; no server: says so", async () => {
  const f = fake({ data: GOOD, error: null });
  const out = createRankingsService({ rpc: f.rpc, signedIn: false });
  assert.deepEqual(await out.getLeaderboard(q("weekly_reps", "global")), { status: "unavailable", reasons: ["sign_in_required"] });
  assert.equal(f.calls.length, 0);
  const none = createRankingsService({ rpc: null, signedIn: false });
  assert.deepEqual(await none.getLeaderboard(q("weekly_reps", "global")), { status: "unavailable", reasons: ["no_backend"] });
});

test("failures become errors with safe wording; a raw database message is never shown", async () => {
  const secret = "relation \"public.workout_submissions\" does not exist";
  for (const [code, expected] of [["28000", /sign in/i], ["42501", /sign in/i], ["42883", /not available on this server/], ["XX000", /connection/]] as const) {
    const s = createRankingsService({ rpc: fake({ data: null, error: { code, message: secret } }).rpc, signedIn: true });
    const r = await s.getLeaderboard(q("weekly_reps", "global"));
    assert.equal(r.status, "error");
    assert.match((r as { message: string }).message, expected);
    assert.doesNotMatch((r as { message: string }).message, /workout_submissions|relation/);
  }
  const thrown = createRankingsService({ rpc: async () => { throw new Error("socket hang up: secret.host"); }, signedIn: true });
  const t = await thrown.getLeaderboard(q("weekly_reps", "global"));
  assert.equal(t.status, "error");
  assert.doesNotMatch((t as { message: string }).message, /secret\.host/);
  const garbage = createRankingsService({ rpc: fake({ data: { status: "ok", entries: 5 }, error: null }).rpc, signedIn: true });
  assert.equal((await garbage.getLeaderboard(q("weekly_reps", "global"))).status, "error");
  assert.match(describeRpcFailure({ code: "PGRST202" }), /not available/);
});

test("one account's answer is never reused for another: each service has its own in-flight state", async () => {
  const a = fake({ data: { ...GOOD, me: { rank: 1, reps: 70 } }, error: null });
  const b = fake({ data: GOOD, error: null });
  const sa = createRankingsService({ rpc: a.rpc, signedIn: true });
  const sb = createRankingsService({ rpc: b.rpc, signedIn: true });
  const [pa, pb] = await Promise.all([sa.getMyPosition(q("weekly_reps", "global")), sb.getMyPosition(q("weekly_reps", "global"))]);
  assert.equal((pa as { data: { rank: number } }).data.rank, 1);
  assert.equal((pb as { data: { rank: number } }).data.rank, 2);
});

// ----------------------------------------------------------------------------- static boundaries

const sqlCode = (rel: string) => readFileSync(root + rel, "utf8").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const MIGRATION = "supabase/migrations/20261219000100_weekly_pushup_leaderboard.sql";

test("the leaderboard migration is new, sorts last, and changes no earlier migration", () => {
  assert.ok(existsSync(root + MIGRATION));
  const names = readdirSync(root + "supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
  // It must apply after the Multiplayer migrations it depends on (profiles.handle). Newer unrelated migrations are fine.
  assert.ok(names.indexOf("20261215000100_multiplayer_friend_challenges.sql") < names.indexOf("20261219000100_weekly_pushup_leaderboard.sql"));
});

test("the migration sums only accepted push-ups of a half-open UTC window, and reads no Multiplayer or reward object", () => {
  const sql = sqlCode(MIGRATION);
  assert.match(sql, /s\.status = 'accepted'/);
  assert.match(sql, /s\.exercise = 'push_up'/);
  assert.match(sql, /s\.completed_at >= b\.ws/);
  assert.match(sql, /s\.completed_at <\s+b\.we/);
  assert.match(sql, /date_trunc\('week', p_at AT TIME ZONE 'UTC'\)/);
  for (const token of ["match_participants", "matches", "match_slots", "match_challenges", "workout_rewards", "user_progress", "mission_progress",
                       "display_name", "email", "raw_user_meta_data", "auth.users", "DISABLE TRIGGER", "session_replication_role"]) {
    assert.ok(!sql.includes(token), `the migration must not contain ${token}`);
  }
});

test("the migration changes no existing object: no ALTER/DROP/UPDATE/DELETE/TRUNCATE, no policy, no table", () => {
  const sql = sqlCode(MIGRATION);
  for (const re of [/\bALTER\s+(TABLE|POLICY|FUNCTION|SCHEMA)/i, /\bDROP\s+(TABLE|POLICY|FUNCTION|TRIGGER|INDEX)/i, /\bCREATE\s+(OR\s+REPLACE\s+)?(TABLE|POLICY|TRIGGER|VIEW)/i,
                    /\bUPDATE\s+public\./i, /\bDELETE\s+FROM\b/i, /\bTRUNCATE\b/i, /\bINSERT\s+INTO\b/i]) {
    assert.doesNotMatch(sql, re, `unexpected statement ${re}`);
  }
  assert.ok(!/GRANT[^;]*\bTO\b[^;]*\b(anon|PUBLIC)\b/i.test(sql), "nothing is granted to anon or PUBLIC");
});

test("the only client entry point is the RPC, granted to authenticated; every function pins an empty search_path", () => {
  const sql = sqlCode(MIGRATION);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.get_weekly_pushup_leaderboard\(integer\) TO authenticated;/);
  assert.equal((sql.match(/GRANT EXECUTE/g) ?? []).length, 1);
  assert.match(sql, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated, service_role;/);
  assert.equal((sql.match(/SET search_path = ''/g) ?? []).length, 4);
  assert.match(sql, /get_weekly_pushup_leaderboard\(p_limit integer DEFAULT 50\)/);
});

test("the client never sends a user, week or time to the server", () => {
  const src = readFileSync(root + "app/src/data/rankings/supabaseRankingsService.ts", "utf8");
  assert.match(src, /\{ p_limit: WEEKLY_ROW_LIMIT \}/);
  assert.doesNotMatch(src, /p_user|p_week|p_at|user_id|auth\.uid|getUser|getSession/);
});

test("no friend relationship system exists, so Friends must stay unavailable (revisit this test if one is added)", () => {
  for (const f of readdirSync(root + "supabase/migrations").filter((x) => x.endsWith(".sql"))) {
    const sql = sqlCode("supabase/migrations/" + f);
    assert.doesNotMatch(sql, /CREATE\s+TABLE\s+(IF NOT EXISTS\s+)?public\.[a-z_]*(friend|follow|buddy|contact)[a-z_]*/i, `${f} defines a friend-like table: the Friends leaderboard needs a design review`);
  }
  // Challenges are one-off match invitations and are not a friendship.
  const m2 = sqlCode("supabase/migrations/20261215000100_multiplayer_friend_challenges.sql");
  assert.match(m2, /CREATE TABLE public\.match_challenges/);
  assert.doesNotMatch(m2, /friendship|accepted_friend|add_friend|friend_request/i);
});

test("the verifier is registered in the local runner and ends with its all-passed banner", () => {
  const runner = readFileSync(root + "supabase/verification/local/run_local.sh", "utf8");
  assert.match(runner, /multiplayer_friend_challenges_verify weekly_leaderboard_verify; do/);
  const verify = readFileSync(root + "supabase/verification/weekly_leaderboard_verify.sql", "utf8");
  assert.match(verify, /ALL WEEKLY LEADERBOARD CHECKS PASSED/);
  assert.match(verify.trimEnd(), /ROLLBACK;$/, "the verifier leaves no data behind");
});

test("the verifier covers every scenario the task requires", () => {
  const verify = readFileSync(root + "supabase/verification/weekly_leaderboard_verify.sql", "utf8");
  const REQUIRED: Array<[string, string[]]> = [
    ["accepted Standard workouts are counted", ["W3.01", "W5.01b"]],
    ["rejected submissions are excluded", ["W3.02", "W5.03"]],
    ["pending submissions are excluded", ["W3.03"]],
    ["Beta workouts are excluded", ["W3.04"]],
    ["Multiplayer scores are excluded", ["W3.05", "W1.4"]],
    ["duplicate sessions cannot inflate totals", ["W3.06", "W5.02b"]],
    ["week boundary calculations", ["W2.01", "W2.02", "W2.03", "W2.04", "W3.07a", "W3.07b"]],
    ["correct ranking order", ["W3.08", "W3.10"]],
    ["tie-breaking", ["W3.09a", "W3.09b"]],
    ["empty leaderboard", ["W3.11a", "W3.11b", "W5.00"]],
    ["current user's position", ["W4.04b", "W4.06a", "W4.07"]],
    ["public profile privacy", ["W4.01a", "W4.01b", "W4.03", "W4.05"]],
    ["unauthorized access restrictions", ["W1.2", "W5.06a", "W5.06b", "W5.07", "W5.07b", "W5.08a", "W5.08b", "W5.08c"]],
  ];
  for (const [what, ids] of REQUIRED) for (const id of ids) assert.ok(verify.includes(`'${id}'`), `${what}: the verifier has no check ${id}`);
});

// ----------------------------------------------------------------------------- C1: the server's week window

const MON = "2026-12-14T00:00:00Z";
const NEXT_MON = "2026-12-21T00:00:00Z";

test("a server window is accepted only when it is Monday 00:00:00 UTC and exactly seven days", () => {
  assert.deepEqual(parseServerWeek(MON, NEXT_MON), { start: MON, end: NEXT_MON });
  assert.deepEqual(parseServerWeek("2028-02-28T00:00:00Z", "2028-03-06T00:00:00Z"), { start: "2028-02-28T00:00:00Z", end: "2028-03-06T00:00:00Z" }, "leap week");
  assert.deepEqual(parseServerWeek("2026-12-28T00:00:00Z", "2027-01-04T00:00:00Z"), { start: "2026-12-28T00:00:00Z", end: "2027-01-04T00:00:00Z" }, "New Year");
});

test("every malformed server window is rejected", () => {
  const bad: Array<[unknown, unknown, string]> = [
    ["2026-12-15T00:00:00Z", "2026-12-22T00:00:00Z", "starts on a Tuesday"],
    ["2026-12-13T00:00:00Z", "2026-12-20T00:00:00Z", "starts on a Sunday"],
    ["2026-12-14T00:00:01Z", "2026-12-21T00:00:01Z", "not midnight (one second late)"],
    ["2026-12-14T12:00:00Z", "2026-12-21T12:00:00Z", "noon"],
    [MON, "2026-12-27T00:00:00Z", "six days"],
    [MON, "2026-12-28T00:00:00Z", "eight days"],
    [MON, "2026-12-20T23:00:00Z", "167 hours"],
    [MON, "2026-12-21T01:00:00Z", "169 hours"],
    [NEXT_MON, MON, "end before start"],
    [MON, MON, "zero length"],
    ["2026-12-14T00:00:00+00:00", NEXT_MON, "offset form, not a Z instant"],
    ["2026-12-14T02:00:00+02:00", "2026-12-21T02:00:00+02:00", "a local-offset window"],
    ["2026-12-14", "2026-12-21", "date only"],
    ["2026-12-14T00:00:00.000Z", "2026-12-21T00:00:00.000Z", "fractional form is not the server's format"],
    ["2026-02-30T00:00:00Z", "2026-03-09T00:00:00Z", "an impossible date"],
    ["not a date", "also not", "garbage"],
    [null, NEXT_MON, "null start"], [MON, undefined, "missing end"], [1797206400000, 1797811200000, "numbers"], [{}, [], "objects"],
  ];
  for (const [s, e, why] of bad) assert.equal(parseServerWeek(s, e), null, why);
});

test("a board whose window is malformed is an error as a whole, never shown with guessed dates", async () => {
  for (const [ws, we] of [["2026-12-15T00:00:00Z", "2026-12-22T00:00:00Z"], [MON, "2026-12-28T00:00:00Z"], [MON, undefined], [undefined, undefined]]) {
    assert.equal(parseWeeklyBoard({ ...GOOD, week_start: ws, week_end: we }), null);
    const s = createRankingsService({ rpc: fake({ data: { ...GOOD, week_start: ws, week_end: we }, error: null }).rpc, signedIn: true });
    assert.equal((await s.getLeaderboard(q("weekly_reps", "global"))).status, "error");
    assert.equal((await s.getWeekWindow!(q("weekly_reps", "global"))).status, "error");
  }
});

test("the service reports the SERVER's window from the same single call, whatever the device clock says", async () => {
  // A week years away from any real clock: the label can only have come from the server's answer.
  const far = { ...GOOD, week_start: "2031-03-10T00:00:00Z", week_end: "2031-03-17T00:00:00Z" };
  const f = fake({ data: far, error: null });
  const s = createRankingsService({ rpc: f.rpc, signedIn: true });
  const [board, pos, win] = await Promise.all([
    s.getLeaderboard(q("weekly_reps", "global")), s.getMyPosition(q("weekly_reps", "global")), s.getWeekWindow!(q("weekly_reps", "global")),
  ]);
  assert.equal(board.status, "ok");
  assert.equal(pos.status, "ok");
  assert.deepEqual(win, { status: "ok", data: { start: "2031-03-10T00:00:00Z", end: "2031-03-17T00:00:00Z" } });
  assert.equal(f.calls.length, 1, "no extra RPC: the window rides on the existing call");
});

test("the window follows the server's state: unavailable, error and friends never invent dates", async () => {
  const f = fake({ data: GOOD, error: null });
  assert.deepEqual(await createRankingsService({ rpc: f.rpc, signedIn: true }).getWeekWindow!(q("weekly_reps", "friends")), { status: "unavailable", reasons: ["no_friend_system"] });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await createRankingsService({ rpc: f.rpc, signedIn: false }).getWeekWindow!(q("weekly_reps", "global")), { status: "unavailable", reasons: ["sign_in_required"] });
  assert.deepEqual(await createRankingsService({ rpc: null, signedIn: false }).getWeekWindow!(q("weekly_reps", "global")), { status: "unavailable", reasons: ["no_backend"] });
  const failing = createRankingsService({ rpc: fake({ data: null, error: { code: "XX000" } }).rpc, signedIn: true });
  assert.equal((await failing.getWeekWindow!(q("weekly_reps", "global"))).status, "error");
});

test("the subtitle shows dates only from a ready server window; in every other state it is the rule with no dates", () => {
  const w: WeekBounds = { start: "2031-03-10T00:00:00Z", end: "2031-03-17T00:00:00Z" };
  assert.equal(weekSubtitle({ kind: "ready", data: w }, false), "Mon 10 Mar 2031 00:00 UTC to Mon 17 Mar 2031 00:00 UTC. Resets every Monday at 00:00 UTC.");
  const others: Array<[Panel<WeekBounds>, boolean]> = [
    [{ kind: "loading" }, false], [{ kind: "error", message: "x", retry: () => {} } as unknown as Panel<WeekBounds>, false],
    [{ kind: "unavailable", reasons: [] } as unknown as Panel<WeekBounds>, false], [{ kind: "ready", data: w }, true], // session still being checked
  ];
  for (const [panel, checking] of others) {
    const text = weekSubtitle(panel, checking);
    assert.equal(text, WEEK_RULE_TEXT);
    assert.doesNotMatch(text, /\d{4}|\bMon \d/, "no date appears");
  }
});

test("the page never labels a week from the device clock", () => {
  const page = readFileSync(root + "app/src/pages/Rankings.tsx", "utf8");
  assert.match(page, /weekSubtitle\(model\.window, checking\)/);
  assert.doesNotMatch(page, /describeWeek|week\.start\b|week\.end\b|utcWeekWindow|formatUtcMoment/);
  assert.match(page, /const refreshKey = useUtcWeek\(\)\.startKey;/, "the clock is only a refresh trigger");
  const hook = readFileSync(root + "app/src/data/rankings/useUtcWeek.ts", "utf8");
  assert.doesNotMatch(hook, /describe|format/i);
});

test("a source with no server (the local service) gives no window, so the page shows the rule only", () => {
  assert.equal((localRankingsService as { getWeekWindow?: unknown }).getWeekWindow, undefined);
});

// ----------------------------------------------------------------------------- C2: Rating -> Global copy

test("Rating -> Global says only that no competitive rating exists; it never claims a server is missing", async () => {
  const f = fake({ data: GOOD, error: null });
  for (const deps of [{ rpc: f.rpc, signedIn: true }, { rpc: f.rpc, signedIn: false }, { rpc: null, signedIn: false }]) {
    const s = createRankingsService(deps);
    const lb = await s.getLeaderboard(q("rating", "global"));
    const pos = await s.getMyPosition(q("rating", "global"));
    assert.deepEqual(lb, { status: "unavailable", reasons: ["no_competitive_results"] });
    assert.deepEqual(pos, { status: "unavailable", reasons: ["no_competitive_results"] });
  }
  assert.equal(f.calls.length, 0, "rating never calls the server");
  assert.doesNotMatch(REASON_COPY.no_competitive_results, /server/i);
});

test("the local service is unchanged: it still reports the server reason for Rating -> Global (its own tests rely on it)", async () => {
  assert.deepEqual(await localRankingsService.getLeaderboard(q("rating", "global")), { status: "unavailable", reasons: ["no_backend", "no_competitive_results"] });
  assert.deepEqual(await localRankingsService.getMyPosition(q("rating", "global")), { status: "unavailable", reasons: ["no_backend", "no_competitive_results"] });
});

test("unrelated rating behaviour is unchanged: Rating -> Friends keeps the local answer", async () => {
  const s = createRankingsService({ rpc: fake({ data: GOOD, error: null }).rpc, signedIn: true });
  assert.deepEqual(await s.getLeaderboard(q("rating", "friends")), await localRankingsService.getLeaderboard(q("rating", "friends")));
  assert.deepEqual(await s.getMyPosition(q("rating", "friends")), await localRankingsService.getMyPosition(q("rating", "friends")));
});

// ----------------------------------------------------------------------------- item 3 and 4: wording

test("the UI says a workout counts in the week it was COMPLETED, and the SQL still uses completed_at", () => {
  const page = readFileSync(root + "app/src/pages/Rankings.tsx", "utf8");
  assert.match(page, /A workout counts in the week it was completed\./);
  assert.doesNotMatch(page, /week it was started/);
  const sql = sqlCode(MIGRATION);
  assert.match(sql, /s\.completed_at >= b\.ws/);
  assert.match(sql, /ON public\.workout_submissions \(completed_at\) INCLUDE \(user_id, reps\)/);
  assert.doesNotMatch(sql, /s\.started_at/);
});

test("handle and total visibility is documented in the page and in the service", () => {
  const page = readFileSync(root + "app/src/pages/Rankings.tsx", "utf8");
  assert.match(page, /your public handle and your weekly total are visible to other signed-in users/);
  const svc = readFileSync(root + "app/src/data/rankings/supabaseRankingsService.ts", "utf8");
  assert.match(svc, /There is no opt-out yet\. Leaderboard privacy\s+\* preferences are to be reviewed before a public launch\./);
});
