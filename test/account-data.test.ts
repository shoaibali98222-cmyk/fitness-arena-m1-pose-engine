import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_PAGES, PAGE_SIZE, SupabaseProgressRepository, acceptedRowToRecord,
  type AcceptedRow, type AccountDataSource, type AccountIdentity, type ProfileRow,
} from "../app/src/data/accountData.ts";
import { ScopedResource } from "../app/src/data/scopedResource.ts";
import { buildAccountDashboard } from "../game/index.ts";
import { USER_A, USER_B, sid } from "./outbox-harness.ts";

/** A fake database for several users that applies the row-level rule: a caller only ever sees its own user's rows. */
class FakeDb {
  rows: AcceptedRow[] = [];
  profiles = new Map<string, ProfileRow>();
  signedInAs: string | null = null;
  calls: Array<{ kind: string; userId: string; from?: number }> = [];
  failProfile = false;
  failRows = false;
  /** Models a data source that wrongly ignores the user filter, to prove the repository still refuses foreign rows. */
  ignoreUserFilter = false;

  source: AccountDataSource = {
    fetchProfile: async (userId) => {
      this.calls.push({ kind: "profile", userId });
      if (this.failProfile) throw new Error("Could not load your profile.");
      return this.signedInAs === userId ? this.profiles.get(userId) ?? null : null;
    },
    fetchAcceptedPage: async (userId, from, to) => {
      this.calls.push({ kind: "rows", userId, from });
      if (this.failRows) throw new Error("Could not load your workout history.");
      const visible = this.rows
        .filter((r) => r.status === "accepted" && (this.ignoreUserFilter || r.user_id === userId))
        .filter((r) => this.ignoreUserFilter || this.signedInAs === r.user_id)
        .sort((a, b) => b.started_at.localeCompare(a.started_at) || a.client_session_id.localeCompare(b.client_session_id));
      return visible.slice(from, to + 1);
    },
  };

  add(user: string, n: number, reps: number, status = "accepted", day = "2026-12-09") {
    this.rows.push({ user_id: user, client_session_id: sid(n), started_at: `${day}T10:${String(n % 60).padStart(2, "0")}:00.000Z`, reps, duration_seconds: 60, status });
  }
}

const identity = (userId: string): AccountIdentity => ({ userId, metadataName: null, email: "someone@example.com", createdAt: "2026-12-01T09:00:00.000Z" });
const NOW = new Date(2026, 11, 10, 14, 0);

test("only server-accepted workouts become account records; pending and rejected never do", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  db.add(USER_A, 1, 20);
  db.add(USER_A, 2, 99, "rejected");
  db.add(USER_A, 3, 99, "pending");
  db.add(USER_A, 4, 15);
  const snap = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.deepEqual(snap.workouts.map((x) => x.reps).sort(), [15, 20]);
  const d = buildAccountDashboard(snap, NOW);
  assert.equal(d.stats.totalReps, 35);
  assert.equal(d.stats.bestSet, 20);
  assert.equal(d.level.totalXp, 0, "and the reward gate stays closed");
});

test("rows are never given XP by the client", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  db.add(USER_A, 1, 50);
  const snap = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.ok(snap.workouts.every((x) => x.xpEarned === 0));
  assert.equal(snap.bonusXp, 0);
  assert.equal(snap.weeklyRank, null);
});

test("account A never sees account B's history, even from a source that ignores the user filter", async () => {
  const db = new FakeDb();
  db.add(USER_A, 1, 10);
  db.add(USER_B, 2, 77);
  db.add(USER_B, 3, 33);
  db.signedInAs = USER_A;
  assert.deepEqual((await new SupabaseProgressRepository(db.source, identity(USER_A)).load()).workouts.map((x) => x.reps), [10]);
  db.signedInAs = USER_B;
  assert.deepEqual((await new SupabaseProgressRepository(db.source, identity(USER_B)).load()).workouts.map((x) => x.reps).sort(), [33, 77]);

  db.ignoreUserFilter = true; // a broken source returns everyone's rows: the repository's own ownership check holds
  const leaked = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.deepEqual(leaked.workouts.map((x) => x.reps), [10]);
});

test("the same history is returned for the same account on any device (it is only a function of the server rows)", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  for (let i = 1; i <= 5; i++) db.add(USER_A, i, 10 + i);
  const device1 = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  const device2 = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.deepEqual(device1, device2);
});

test("all pages are read: totals are not capped at the first 1000 rows", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  const total = PAGE_SIZE * 2 + 345;
  for (let i = 1; i <= total; i++) db.add(USER_A, i, 1, "accepted", `2026-11-${String((i % 28) + 1).padStart(2, "0")}`);
  const snap = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.equal(snap.workouts.length, total);
  assert.equal(buildAccountDashboard(snap, NOW).stats.totalReps, total);
  assert.equal(db.calls.filter((c) => c.kind === "rows").length, 3);
});

test("a history too large to load completely is an error, never a silently wrong total", async () => {
  const endless: AccountDataSource = {
    fetchProfile: async () => ({ displayName: "x", createdAt: "2026-12-01T00:00:00Z" }),
    fetchAcceptedPage: async (_u, from) => Array.from({ length: PAGE_SIZE }, (_, i) => ({ user_id: USER_A, client_session_id: sid(from + i + 1), started_at: "2026-12-01T10:00:00.000Z", reps: 1, duration_seconds: 5, status: "accepted" })),
  };
  await assert.rejects(new SupabaseProgressRepository(endless, identity(USER_A)).load(), /too large/);
  assert.ok(MAX_PAGES >= 1);
});

test("a failed profile or history read is an error (retryable), not an empty dashboard", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  db.failRows = true;
  await assert.rejects(new SupabaseProgressRepository(db.source, identity(USER_A)).load(), /history/);
  db.failRows = false;
  db.failProfile = true;
  await assert.rejects(new SupabaseProgressRepository(db.source, identity(USER_A)).load(), /profile/);
});

test("profile data is real: display name, member-since from the profile row, with honest fallbacks", async () => {
  const db = new FakeDb();
  db.signedInAs = USER_A;
  db.profiles.set(USER_A, { displayName: "Sabir Ali", createdAt: "2026-11-20T08:00:00.000Z" });
  const s1 = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.equal(s1.profile.id, USER_A);
  assert.equal(s1.profile.displayName, "Sabir Ali");
  assert.equal(s1.profile.memberSince, "2026-11-20");

  db.profiles.delete(USER_A); // no profile row: fall back to sign-up metadata, then the account's own creation time
  const s2 = await new SupabaseProgressRepository(db.source, { ...identity(USER_A), metadataName: "Sam" }).load();
  assert.equal(s2.profile.displayName, "Sam");
  assert.equal(s2.profile.memberSince, "2026-12-01");
  const s3 = await new SupabaseProgressRepository(db.source, identity(USER_A)).load();
  assert.equal(s3.profile.displayName, "someone");
  await assert.rejects(new SupabaseProgressRepository(db.source, { ...identity(USER_A), createdAt: null }).load(), /created/);
});

test("row mapping rejects anything that must not count", () => {
  const ok: AcceptedRow = { user_id: USER_A, client_session_id: sid(1), started_at: "2026-12-09T10:00:00.000Z", reps: 5, duration_seconds: 30, status: "accepted" };
  assert.ok(acceptedRowToRecord(ok, USER_A));
  assert.equal(acceptedRowToRecord(ok, USER_B), null, "another user's row");
  assert.equal(acceptedRowToRecord({ ...ok, status: "pending" }, USER_A), null);
  assert.equal(acceptedRowToRecord({ ...ok, status: "rejected" }, USER_A), null);
  assert.equal(acceptedRowToRecord({ ...ok, reps: 0 }, USER_A), null);
  assert.equal(acceptedRowToRecord({ ...ok, started_at: "nope" }, USER_A), null);
});

test("Beta history, the outbox and queued workouts are structurally unreachable from account statistics", () => {
  const src = readFileSync(new URL("../app/src/data/accountData.ts", import.meta.url), "utf8");
  const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  for (const spec of imports) assert.doesNotMatch(spec, /beta|outbox|workoutStorage|localRepository|betaPractice/i, spec);
  assert.doesNotMatch(src, /localStorage|sessionStorage/);
});

// ------------------------------------------------------------------ Stage D: account changes and stale data

const tick = () => new Promise((r) => setTimeout(r, 0));
class Deferred<T> { promise: Promise<T>; resolve!: (v: T) => void; reject!: (e: unknown) => void; constructor() { this.promise = new Promise((a, b) => { this.resolve = a; this.reject = b; }); } }

test("ScopedResource: another scope never reads the previous scope's data, not even for one render", async () => {
  const res = new ScopedResource<string>();
  await res.load("u:A", async () => "A's data");
  assert.deepEqual(res.read("u:A"), { status: "ready", data: "A's data" });
  assert.deepEqual(res.read("u:B"), { status: "loading" }, "B reading before any load starts");
  assert.deepEqual(res.read(null), { status: "loading" });
  void res.load("u:B", () => new Promise(() => {}));
  assert.deepEqual(res.read("u:A"), { status: "loading" }, "A's data was dropped the moment B's load began");
  assert.deepEqual(res.read("u:B"), { status: "loading" });
});

test("ScopedResource: a slow response for account A that arrives after B signed in is ignored", async () => {
  const res = new ScopedResource<string>();
  const slowA = new Deferred<string>(), fastB = new Deferred<string>();
  const loadA = res.load("u:A", () => slowA.promise);
  const loadB = res.load("u:B", () => fastB.promise);
  fastB.resolve("B's data");
  await loadB;
  slowA.resolve("A's data"); // arrives late
  await loadA;
  await tick();
  assert.deepEqual(res.read("u:B"), { status: "ready", data: "B's data" });
  assert.deepEqual(res.read("u:A"), { status: "loading" });
});

test("ScopedResource: sign-out clears the data and discards anything still in flight", async () => {
  const res = new ScopedResource<string>();
  await res.load("u:A", async () => "A's data");
  const late = new Deferred<string>();
  const p = res.load("u:A", () => late.promise, { quiet: true });
  res.clear();
  late.resolve("A's newer data");
  await p;
  assert.deepEqual(res.read("u:A"), { status: "loading" });
  assert.deepEqual(res.read(null), { status: "loading" });
});

test("ScopedResource: error, retry and quiet reload states", async () => {
  const res = new ScopedResource<string>();
  await res.load("u:A", async () => { throw new Error("Could not load your workout history."); });
  assert.deepEqual(res.read("u:A"), { status: "error", message: "Could not load your workout history." });
  const retry = new Deferred<string>();
  const p = res.load("u:A", () => retry.promise);
  assert.deepEqual(res.read("u:A"), { status: "loading" }, "a retry shows loading");
  retry.resolve("ok");
  await p;
  assert.deepEqual(res.read("u:A"), { status: "ready", data: "ok" });

  const again = new Deferred<string>();
  const q = res.load("u:A", () => again.promise, { quiet: true });
  assert.deepEqual(res.read("u:A"), { status: "ready", data: "ok" }, "a background refresh of the SAME account keeps its data");
  again.resolve("newer");
  await q;
  assert.deepEqual(res.read("u:A"), { status: "ready", data: "newer" });
});

test("ScopedResource: a stale response cannot overwrite a newer one for the same scope", async () => {
  const res = new ScopedResource<string>();
  const first = new Deferred<string>(), second = new Deferred<string>();
  const p1 = res.load("u:A", () => first.promise, { quiet: true });
  const p2 = res.load("u:A", () => second.promise, { quiet: true });
  second.resolve("new");
  await p2;
  first.resolve("old");
  await p1;
  assert.deepEqual(res.read("u:A"), { status: "ready", data: "new" });
});

test("the Dashboard picks its data source from the signed-in user and scopes the loaded data to that user", () => {
  const page = readFileSync(new URL("../app/src/pages/Dashboard.tsx", import.meta.url), "utf8");
  assert.match(page, /scope: source === "account" \? `u:\$\{userId\}` : source/);
  assert.match(page, /build: source === "demo" \? buildDashboard : buildAccountDashboard/);
  assert.match(page, /auth\.status === "loading"\) return <DashboardSkeleton/);
  const hook = readFileSync(new URL("../app/src/data/useDashboard.ts", import.meta.url), "utf8");
  assert.match(hook, /useSyncExternalStore\(resource\.subscribe/);
});
