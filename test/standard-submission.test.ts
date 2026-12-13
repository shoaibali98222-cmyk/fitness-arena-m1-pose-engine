import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WorkoutRun } from "../app/src/workout/workoutRun.ts";
import { wallTimesFor } from "../app/src/workout/wallTimes.ts";
import { isUuid, newSessionUuid } from "../app/src/data/outbox/ids.ts";
import { describeStandard, rejectionText, standardRewardsText } from "../app/src/data/outbox/standardView.ts";
import { toOutboxEntry } from "../app/src/data/outbox/standardSubmit.ts";
import { createSupabaseSubmissionApi } from "../app/src/data/outbox/supabaseSubmissionApi.ts";
import { classifySubmissionError } from "../app/src/data/outbox/submissionErrors.ts";
import { EMPTY_SYNC, OutboxSync, syncFor } from "../app/src/data/outbox/outboxSync.ts";
import { OutboxStore } from "../app/src/data/outbox/outboxStore.ts";
import { OutboxFlusher } from "../app/src/data/outbox/outboxFlush.ts";
import { FakeServer, FakeStorage, USER_A, USER_B, sid, workout } from "./outbox-harness.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ------------------------------------------------------------------ session ids and timestamps

test("session ids are real v4 UUIDs and are unique", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newSessionUuid()));
  assert.equal(ids.size, 500);
  for (const id of ids) {
    assert.ok(isUuid(id));
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
  assert.equal(isUuid("beta-1"), false);
});

test("without randomUUID the fallback still produces a valid v4 UUID; with no random source it throws, never weakens", () => {
  const c = globalThis.crypto;
  const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  try {
    Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: c.getRandomValues.bind(c) }, configurable: true });
    assert.ok(isUuid(newSessionUuid()));
    Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
    assert.throws(() => newSessionUuid());
  } finally {
    if (real) Object.defineProperty(globalThis, "crypto", real);
  }
});

test("wall-clock times: completion is read once, start is derived from the monotonic clock difference", () => {
  const end = Date.parse("2026-12-10T10:00:45.000Z");
  assert.deepEqual(wallTimesFor(1_000, 46_000, end), { startedAt: "2026-12-10T10:00:00.000Z", completedAt: "2026-12-10T10:00:45.000Z" });
  assert.equal(wallTimesFor(null, 5, end), null, "never started");
  assert.equal(wallTimesFor(10, Number.NaN, end), null);
  const t = wallTimesFor(5_000, 4_000, end); // a clock that went backwards cannot put the start after the end
  assert.ok(t && t.startedAt === t.completedAt);
});

test("a finished Standard attempt carries the session UUID and a real start", () => {
  const id = newSessionUuid();
  const run = new WorkoutRun(id, "standard");
  assert.equal(run.mode, "standard");
  assert.equal(run.startedAtMs, null);
  run.begin();
  run.onFrame({ tMs: 1000, repCount: 0, events: [{ type: "calibration_complete" } as never] });
  assert.equal(run.startedAtMs, 1000);
  run.onFrame({ tMs: 4000, repCount: 3, events: [] });
  assert.equal(run.finish(11_000), true);
  assert.equal(run.finalSummary?.reps, 3);
  assert.equal(run.finalSummary?.activeMs, 10_000);
});

test("Beta stays the default mode: existing callers are unchanged", () => {
  assert.equal(new WorkoutRun("w").mode, "beta");
});

// ------------------------------------------------------------------ what is submitted

test("the outbox entry is built from the workout and nothing else; the client never supplies a status", () => {
  const e = toOutboxEntry(workout(USER_A, 4, { activeMs: 41_600 }));
  assert.ok(e);
  assert.equal(e.durationSeconds, 42);
  assert.equal(e.ownerId, USER_A);
  assert.equal(e.clientSessionId, sid(4));
  assert.equal("status" in e, false);
  assert.equal(toOutboxEntry(workout(USER_A, 5, { activeMs: 100 }))?.durationSeconds, 1, "sub-second rounds up to the database minimum; the server then judges it");
});

test("the Supabase adapter sends only the F5 insert columns and reads status by user and session", async () => {
  const calls: unknown[] = [];
  const builder = (result: unknown) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
    b.maybeSingle = async () => result;
    return b;
  };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: USER_A } } }, error: null }) },
    from: (t: string) => ({
      insert: async (row: unknown) => { calls.push(["insert", t, row]); return { error: null, status: 201 }; },
      ...builder({ data: { status: "accepted", rejection_reason: null }, error: null }),
    }),
  };
  const api = createSupabaseSubmissionApi(client as never);
  assert.equal(await api.currentUserId(), USER_A);
  const row = { user_id: USER_A, client_session_id: sid(1), exercise: "push_up" as const, reps: 5, duration_seconds: 20, started_at: "2026-12-10T10:00:00.000Z", completed_at: "2026-12-10T10:00:20.000Z" };
  assert.deepEqual(await api.insert(row), { error: null });
  assert.deepEqual(await api.readStatus(USER_A, sid(1)), { row: { status: "accepted", rejection_reason: null }, error: null });
  assert.deepEqual(calls[0], ["insert", "workout_submissions", row]);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === "eq" && c[1] === "user_id" && c[2] === USER_A));
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === "eq" && c[1] === "client_session_id" && c[2] === sid(1)));
});

test("the Supabase adapter turns errors and exceptions into classified errors, never into success", async () => {
  const failing = (error: unknown, status: number) => ({
    auth: { getSession: async () => { throw new Error("boom"); } },
    from: () => ({ insert: async () => ({ error, status }), select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error, status }) }) }) }) }),
  });
  const a1 = createSupabaseSubmissionApi(failing({ code: "23505", message: "dup" }, 409) as never);
  assert.equal(await a1.currentUserId(), null, "a failing session lookup reads as signed out, so nothing is sent");
  const ins = await a1.insert({} as never);
  assert.equal(classifySubmissionError(ins.error), "duplicate");
  const rd = await a1.readStatus(USER_A, sid(1));
  assert.ok(rd.error && rd.row === null);
  const throwing = createSupabaseSubmissionApi({ auth: {}, from: () => { throw new Error("Failed to fetch"); } } as never);
  assert.equal(classifySubmissionError((await throwing.insert({} as never)).error), "transient");
});

// ------------------------------------------------------------------ UI wording: nothing is "counted" unless accepted

test("only an accepted outcome is described as counted; pending, queued, rejected and unsaved never are", () => {
  assert.equal(describeStandard({ kind: "accepted", persisted: true })?.counted, true);
  for (const o of [
    "submitting" as const,
    { kind: "rejected" as const, reason: "rep_rate_too_high", persisted: true },
    { kind: "queued" as const, why: "retry_later" as const },
    { kind: "queued" as const, why: "signed_out" as const },
    { kind: "queued" as const, why: "other_account" as const },
    { kind: "queued" as const, why: "blocked" as const },
    { kind: "not_saved" as const, reason: "write_failed" as const },
  ]) assert.equal(describeStandard(o)?.counted, false, JSON.stringify(o));
  assert.equal(describeStandard(null), null);
  assert.match(rejectionText("rep_rate_too_high"), /rep rate/);
  assert.match(rejectionText("something_new"), /server's checks/);
});

// ------------------------------------------------------------------ sync store: account scoping

test("the published outbox state belongs to one account; another account reads an empty state", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const store = new OutboxStore(storage);
  const flusher = new OutboxFlusher({ store, api: server.api, sleep: async () => {} });
  server.sessionUser = USER_A;
  server.offline = true;
  store.enqueue({ ownerId: USER_A, clientSessionId: sid(1), reps: 5, durationSeconds: 20, startedAt: "2026-12-10T10:00:00.000Z", completedAt: "2026-12-10T10:00:20.000Z", createdAt: "2026-12-10T10:00:20.000Z" });
  const sync = new OutboxSync(store, flusher);

  sync.start(USER_A);
  await sync.run(true);
  assert.equal(syncFor(sync.getSnapshot(), USER_A).queued, 1);
  assert.deepEqual(syncFor(sync.getSnapshot(), USER_B), EMPTY_SYNC, "B sees nothing about A");
  assert.deepEqual(syncFor(sync.getSnapshot(), null), EMPTY_SYNC);

  sync.stop(); // sign-out
  assert.deepEqual(sync.getSnapshot(), EMPTY_SYNC, "published state cleared at once");
  assert.equal(store.list(USER_A).length, 1, "the entry itself is untouched");

  server.sessionUser = USER_B;
  sync.start(USER_B);
  await sync.run(true);
  assert.equal(syncFor(sync.getSnapshot(), USER_B).queued, 0);
  assert.equal(server.attempts.filter((a) => a.row.user_id === USER_A && a.authUser === USER_B).length, 0);
});

test("a flush that finishes after the account changed publishes nothing for the old account", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const store = new OutboxStore(storage);
  const flusher = new OutboxFlusher({ store, api: server.api, sleep: async () => {} });
  server.sessionUser = USER_A;
  store.enqueue({ ownerId: USER_A, clientSessionId: sid(1), reps: 5, durationSeconds: 20, startedAt: "2026-12-10T10:00:00.000Z", completedAt: "2026-12-10T10:00:20.000Z", createdAt: "2026-12-10T10:00:20.000Z" });
  const sync = new OutboxSync(store, flusher);
  sync.start(USER_A);
  const running = sync.run(true);
  sync.stop();
  server.sessionUser = USER_B;
  sync.start(USER_B);
  await running;
  const snap = sync.getSnapshot();
  assert.equal(snap.ownerId, USER_B, "state reflects the current account only");
});

// ------------------------------------------------------------------ source guards for the wiring

test("the live page submits only from the Finish handler, only for a Standard attempt, using the owner captured at creation", () => {
  const live = code("app/src/pages/WorkoutLive.tsx");
  assert.equal([...live.matchAll(/submitStandardWorkout\(/g)].length, 1);
  const handler = live.slice(live.indexOf("const handleFinish"), live.indexOf("const readiness"));
  assert.match(handler, /submitStandardWorkout\(/);
  assert.match(handler, /info\.identity\.mode === "standard"/);
  assert.match(handler, /ownerId: info\.identity\.ownerId/);
  assert.match(handler, /clientSessionId: info\.identity\.sessionId/);
  assert.doesNotMatch(handler, /auth\.|authRef/, "the owner is never re-read from the current session at submit time");
  assert.doesNotMatch(live.replace(handler, ""), /submitStandardWorkout\(/, "discard, leave and cancel never submit");
  assert.match(live, /attemptIdentity: \(\) => \{[\s\S]*?signedIn[\s\S]*?mode: "standard"[\s\S]*?ownerId: a\.userId, sessionId: newSessionUuid\(\)/);
});

test("signed-out users and unknown auth states are Beta; the page never marks an attempt Standard on its own", () => {
  const live = code("app/src/pages/WorkoutLive.tsx");
  assert.match(live, /authRef\.current = \{ signedIn: auth\.status === "signed-in"/);
  assert.match(live, /if \(!a\.signedIn \|\| !a\.userId\) return \{ mode: "beta" \}/);
  const wiring = code("app/src/workout/liveWiring.ts");
  assert.match(wiring, /this\.opts\.attemptIdentity\?\.\(\) \?\? \{ mode: "beta" \}/);
});

test("outbox code stores no credentials, never reads tokens, never names privileged keys, never logs", () => {
  for (const f of ["outboxStore", "outboxFlush", "outboxSync", "outboxRuntime", "standardSubmit", "supabaseSubmissionApi", "submissionErrors", "ids"]) {
    const src = code(`app/src/data/outbox/${f}.ts`);
    assert.doesNotMatch(src, /access_token|refresh_token|\.token\b|password|service_role|SECRET|\bconsole\./i, f);
    assert.doesNotMatch(src, /sessionStorage|indexedDB/, f);
  }
  assert.doesNotMatch(code("app/src/data/outbox/outboxFlush.ts"), /localStorage/);
  assert.doesNotMatch(code("app/src/data/outbox/supabaseSubmissionApi.ts"), /createClient\s*\(|\.(update|upsert|delete)\(/, "insert and select only");
});

test("there are no UPDATE or DELETE calls on workout_submissions anywhere in the app", () => {
  for (const f of ["supabaseProgressRepository", "remoteProgress", "outbox/supabaseSubmissionApi"]) {
    assert.doesNotMatch(code(`app/src/data/${f}.ts`), /\.(update|upsert|delete)\(/, f);
  }
});

test("Beta saving and Standard submission are separate, and the Beta history never feeds the Dashboard", () => {
  assert.doesNotMatch(code("app/src/pages/Dashboard.tsx"), /betaHistory|betaPractice|readBetaHistory/);
  assert.doesNotMatch(code("app/src/data/useDashboard.ts"), /betaHistory|betaPractice/);
  assert.doesNotMatch(code("app/src/data/outbox/standardSubmit.ts"), /betaHistory/);
});

test("the shipped reward gate is closed and the dashboard code never opens it", () => {
  assert.match(read("game/eligibility.ts"), /REWARD_GATE: RewardGate = \{ acceptedRulesets: \[\] \}/);
  for (const f of ["game/accountDashboard.ts", "app/src/pages/Dashboard.tsx", "app/src/data/supabaseProgressRepository.ts", "app/src/data/remoteProgress.ts", "app/src/data/useDashboard.ts"]) {
    assert.doesNotMatch(code(f), /acceptedRulesets\s*:\s*\[\s*["'`]/, `${f} must not open the gate`);
  }
  assert.match(code("app/src/pages/Dashboard.tsx"), /buildAccountDashboard/);
});

test("the app shell runs the outbox only for the signed-in user", () => {
  const shell = code("app/src/components/AppShell.tsx");
  assert.match(shell, /useOutboxSyncRunner\(auth\.status === "signed-in" \? auth\.user\?\.id \?\? null : null\)/);
  const hook = code("app/src/data/outbox/useOutboxSync.ts");
  assert.match(hook, /if \(!userId\) \{ sync\.stop\(\); return; \}/);
});

// ------------------------------------------------------------------ completion copy follows the server result

test("accepted Standard: says the server rules apply rewards, never that this screen granted them", () => {
  const t = standardRewardsText({ kind: "accepted", persisted: true });
  assert.match(t, /Accepted by the server/);
  assert.match(t, /applied by the server's reward rules/);
  assert.doesNotMatch(t, /\bawarded\b|you earned|granted you|\+\d/i);
  assert.equal(standardRewardsText({ kind: "accepted", persisted: false }), t, "persistence does not change the reward sentence");
});

test("rejected Standard: nothing granted for this workout, and no claim that Standard cannot earn rewards", () => {
  const t = standardRewardsText({ kind: "rejected", reason: "duration_too_short", persisted: true });
  assert.equal(t, "No XP, missions or achievements are granted for this workout.");
  assert.doesNotMatch(t, /Standard sessions|do not award|yet/i);
});

test("pending Standard (still checking): described as waiting for the server, granting nothing", () => {
  assert.equal(standardRewardsText("submitting"), "No XP, missions or achievements are granted until the server accepts this workout.");
});

test("queued, blocked and unsaved outcomes all grant nothing", () => {
  for (const o of [
    { kind: "queued", why: "signed_out" }, { kind: "queued", why: "retry_later" }, { kind: "queued", why: "blocked" },
    { kind: "not_saved", reason: "storage_full" },
  ] as const) {
    assert.equal(standardRewardsText(o), "No XP, missions or achievements are granted for this workout.", JSON.stringify(o));
  }
  assert.equal(standardRewardsText(null), "Nothing was sent to the server, so no XP, missions or achievements are granted for this workout.");
});

test("the summary reads the reward sentence from the server outcome, not a static constant", () => {
  const src = code("app/src/components/workout/WorkoutSummary.tsx");
  assert.match(src, /standardRewardsText\(standard\)/);
  assert.doesNotMatch(src, /STANDARD_NO_REWARDS/);
  assert.doesNotMatch(read("app/src/data/outbox/standardView.ts"), /do not award XP, missions or achievements yet/);
});
