import { test } from "node:test";
import assert from "node:assert/strict";
import { OutboxStore } from "../app/src/data/outbox/outboxStore.ts";
import type { LockRunner } from "../app/src/data/outbox/outboxFlush.ts";
import { FakeServer, FakeStorage, USER_A, USER_B, rig, sid, workout } from "./outbox-harness.ts";

// =====================================================================================================
// Mandatory isolation tests A-E (Stage B1). They run the REAL store, flusher and submitter against a
// fake server that enforces RLS, the unique key and server-side status decisions.
// =====================================================================================================

test("Test A: account switching never submits A's entry under B's session, and A's entry retries when A returns", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);

  // 1-2. Account A creates a Standard workout; the network fails.
  server.sessionUser = USER_A;
  server.offline = true;
  const first = await submitter.submit(workout(USER_A, 1));
  assert.deepEqual(first, { kind: "queued", why: "retry_later" });
  assert.equal(store.list(USER_A).length, 1);
  assert.equal(server.rows.length, 0);

  // 3. A signs out. Nothing may be sent while signed out.
  server.sessionUser = null;
  server.offline = false;
  server.attempts.length = 0;
  const signedOut = await flusher.flush(USER_A, { force: true });
  assert.equal(signedOut.status, "signed_out");
  assert.equal(server.attempts.length, 0, "signed out: no submission");
  assert.equal(await flusher.flushCurrent(), null, "flushCurrent does nothing when signed out");

  // 4-5. B signs in. A's entry must not be submitted with B's session, by any entry point.
  server.sessionUser = USER_B;
  const asB = await flusher.flush(USER_A, { force: true });
  assert.equal(asB.status, "owner_mismatch");
  assert.equal(server.attempts.length, 0, "B's session never carried A's entry");
  const current = await flusher.flushCurrent({ force: true }); // flushes B's own (empty) outbox only
  assert.equal(current?.ownerId, USER_B);
  assert.equal(server.attempts.length, 0);

  // 6. B cannot see or delete A's entry.
  assert.deepEqual(store.list(USER_B), []);
  assert.equal(store.remove(USER_B, sid(1)), false);
  assert.equal(store.get(USER_B, sid(1)), null);
  assert.equal(store.list(USER_A).length, 1, "A's entry is still there after B's attempts");
  assert.equal(store.list(USER_A)[0].ownerId, USER_A, "the original owner was never replaced");

  // 7-8. A signs in again: the ORIGINAL entry retries and is confirmed.
  server.sessionUser = USER_A;
  const back = await flusher.flush(USER_A, { force: true });
  assert.equal(back.status, "done");
  assert.deepEqual(back.resolved.map((r) => [r.clientSessionId, r.status]), [[sid(1), "accepted"]]);
  assert.equal(server.attempts.length, 1);
  assert.equal(server.attempts[0].authUser, USER_A);
  assert.equal(server.attempts[0].row.user_id, USER_A);
  assert.equal(server.rowsOf(USER_B).length, 0);
  assert.equal(store.list(USER_A).length, 0);
});

test("Test B: a browser refresh keeps the entry bound to A, and another account cannot submit it", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  server.sessionUser = USER_A;
  server.offline = true;
  await rig(server, storage).submitter.submit(workout(USER_A, 7));

  // "Refresh": every object is rebuilt; only browser storage survives.
  const after = rig(new FakeServer(), storage);
  const kept = after.store.list(USER_A);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].ownerId, USER_A);
  assert.equal(kept[0].clientSessionId, sid(7));

  const server2 = new FakeServer();
  server2.sessionUser = USER_B;
  const asB = rig(server2, storage);
  assert.equal((await asB.flusher.flush(USER_A, { force: true })).status, "owner_mismatch");
  assert.equal((await asB.flusher.flushCurrent({ force: true }))?.ownerId, USER_B);
  assert.equal(server2.attempts.length, 0, "B never submitted A's entry");
  assert.deepEqual(asB.store.list(USER_B), []);

  // Tampering: A's entry text copied into B's partition is ignored (its ownerId says A), and never submitted for B.
  const copied = storage.getItem(OutboxStore.keyFor(USER_A)) as string;
  storage.setItem(OutboxStore.keyFor(USER_B), copied);
  assert.deepEqual(asB.store.list(USER_B), []);
  await asB.flusher.flush(USER_B, { force: true });
  assert.equal(server2.attempts.length, 0);
  assert.equal(storage.getItem(OutboxStore.keyFor(USER_B)), copied, "the foreign entry was neither surfaced nor deleted");

  // A signs in after the refresh and the entry goes through exactly once.
  server2.sessionUser = USER_A;
  const done = await asB.flusher.flush(USER_A, { force: true });
  assert.equal(done.resolved.length, 1);
  assert.equal(server2.attempts.filter((a) => a.authUser === USER_A).length, 1);
});

test("Test C: flushing A's entries leaves B's entries untouched, byte for byte", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.offline = true;
  server.sessionUser = USER_A;
  for (const n of [1, 2, 3]) await submitter.submit(workout(USER_A, n));
  server.sessionUser = USER_B;
  for (const n of [11, 12]) await submitter.submit(workout(USER_B, n));
  const bBefore = storage.getItem(OutboxStore.keyFor(USER_B));
  assert.equal(store.list(USER_A).length, 3);
  assert.equal(store.list(USER_B).length, 2);

  server.offline = false;
  server.sessionUser = USER_A;
  server.attempts.length = 0; // only the flush under test
  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "done");
  assert.equal(r.resolved.length, 3);
  assert.equal(server.attempts.length, 3);
  assert.equal(store.list(USER_A).length, 0);
  assert.equal(storage.getItem(OutboxStore.keyFor(USER_B)), bBefore, "B's partition is unchanged");
  assert.equal(store.list(USER_B).length, 2);
  assert.equal(server.rowsOf(USER_B).length, 0, "nothing of B's reached the server under A's session");
  assert.ok(server.attempts.every((a) => a.authUser === USER_A && a.row.user_id === USER_A));
});

// ---------------------------------------------------------------- Test D

async function queuedOne(setup: (s: FakeServer) => void) {
  const server = new FakeServer(), storage = new FakeStorage();
  const t = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  await t.submitter.submit(workout(USER_A, 1));
  server.offline = false;
  setup(server);
  return { server, storage, ...t };
}

test("Test D: a lost response (committed, then network failure) is retried as 23505 and creates no duplicate workout", async () => {
  const { server, store, flusher } = await queuedOne((s) => s.fail({ message: "Failed to fetch" }, { commit: true }));
  const first = await flusher.flush(USER_A, { force: true });
  assert.equal(first.status, "stopped");
  assert.equal(first.stoppedBy, "transient");
  assert.equal(store.list(USER_A).length, 1, "kept after a network failure");
  assert.equal(server.rows.length, 1, "the server did commit it");

  const second = await flusher.flush(USER_A, { force: true });
  assert.equal(second.status, "done");
  assert.equal(second.resolved.length, 1);
  assert.equal(second.resolved[0].alreadySubmitted, true, "23505 led to reading the existing row");
  assert.equal(second.resolved[0].status, "accepted");
  assert.equal(server.rows.length, 1, "still exactly one workout");
  assert.equal(store.list(USER_A).length, 0);
});

test("Test D: 23505 on a REJECTED existing row resolves as rejected, never as accepted", async () => {
  const { server, store, flusher } = await queuedOne((s) => {
    s.rejectIf = () => "rep_rate_too_high";
    s.fail({ message: "Failed to fetch" }, { commit: true });
  });
  await flusher.flush(USER_A, { force: true });
  const r = await flusher.flush(USER_A, { force: true });
  assert.deepEqual(r.resolved.map((x) => [x.status, x.rejectionReason]), [["rejected", "rep_rate_too_high"]]);
  assert.equal(store.list(USER_A).length, 0, "a server-confirmed rejection is final and resolved");
});

test("Test D: 40001 is retried safely and then succeeds", async () => {
  const { server, store, flusher, sleeps } = await queuedOne((s) => s.fail({ code: "40001", message: "could not serialize access" }, { times: 2 }));
  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "done");
  assert.equal(r.resolved[0].status, "accepted");
  assert.equal(server.rows.length, 1);
  assert.deepEqual(sleeps, [100, 200], "bounded back-off between retries");
  assert.equal(store.list(USER_A).length, 0);
});

test("Test D: a persistent 40001 keeps the entry queued (bounded retries, nothing discarded)", async () => {
  const { server, store, flusher } = await queuedOne((s) => s.fail({ code: "40001" }, { times: 99 }));
  const before = server.attempts.length;
  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.stoppedBy, "serialization");
  assert.equal(server.attempts.length - before, 3, "exactly three tries");
  assert.equal(store.list(USER_A).length, 1);
  assert.equal(server.rows.length, 0);
});

test("Test D: P0001 (rate limit) stops the pass, keeps every entry, honours back-off, and works after the limit lifts", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  let clock = Date.parse("2026-12-10T12:00:00Z");
  const { store, flusher, submitter } = rig(server, storage, { now: () => clock });
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2, 3]) await submitter.submit(workout(USER_A, n));
  server.offline = false;
  server.fail({ code: "P0001", message: "submission rate limit exceeded" }, { times: 1 });
  server.attempts.length = 0;

  const limited = await flusher.flush(USER_A, { force: true });
  assert.equal(limited.status, "stopped");
  assert.equal(limited.stoppedBy, "rate_limited");
  assert.equal(server.attempts.length, 1, "no further inserts after the limiter answered");
  assert.equal(store.list(USER_A).length, 3);
  assert.equal(store.list(USER_A)[0].lastError, "P0001");

  const automatic = await flusher.flush(USER_A);
  assert.equal(automatic.stoppedBy, "backoff");
  assert.equal(server.attempts.length, 1, "an automatic flush respects the back-off");

  clock += 10 * 60_000;
  const later = await flusher.flush(USER_A);
  assert.equal(later.status, "done");
  assert.equal(later.resolved.length, 3);
  assert.equal(server.rows.length, 3);
});

test("Test D: network failure, 5xx, 429 and unknown errors never discard an entry", async () => {
  const cases: Array<[string, { code?: string; message?: string; status?: number }, string]> = [
    ["network", { message: "TypeError: Failed to fetch" }, "transient"],
    ["http 503", { status: 503, message: "Service Unavailable" }, "transient"],
    ["http 502", { status: 502 }, "transient"],
    ["http 429", { status: 429 }, "rate_limited"],
    ["connection class 08", { code: "08006" }, "transient"],
    ["expired jwt", { code: "PGRST303", message: "JWT expired", status: 401 }, "auth"],
    ["rls 42501", { code: "42501", message: "violates row-level security" }, "auth"],
    ["unknown", { code: "ZZ999", message: "???" }, "unknown"],
  ];
  for (const [name, error, category] of cases) {
    const { store, flusher, server } = await queuedOne((s) => s.fail(error, { times: 99 }));
    const r = await flusher.flush(USER_A, { force: true });
    assert.equal(r.status, "stopped", name);
    assert.equal(r.stoppedBy, category, name);
    assert.equal(store.list(USER_A).length, 1, `${name}: entry kept`);
    assert.equal(server.rows.length, 0, name);
  }
});

test("Test D: a permanent client error blocks that entry but never deletes it, and does not hold up the others", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2]) await submitter.submit(workout(USER_A, n));
  server.offline = false;
  server.fail({ code: "23514", message: "check constraint" }, { times: 99, when: (r) => r.client_session_id === sid(1) });
  server.attempts.length = 0;

  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "done");
  assert.deepEqual(r.resolved.map((x) => x.clientSessionId), [sid(2)]);
  assert.equal(r.blocked, 1);
  const left = store.list(USER_A);
  assert.equal(left.length, 1);
  assert.equal(left[0].state, "blocked");
  assert.equal(left[0].lastError, "23514");

  const auto = await flusher.flush(USER_A);
  assert.equal(server.attempts.filter((a) => a.row.client_session_id === sid(1)).length, 1, "a blocked entry is not retried automatically");
  assert.equal(auto.blocked, 1);
});

test("Test D: P0001-style failure after a successful insert whose status read fails keeps the entry, then resolves it", async () => {
  const { server, store, flusher } = await queuedOne((s) => { s.readFails = true; });
  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.stoppedBy, "read_failed");
  assert.equal(store.list(USER_A).length, 1, "not removed until the server status was read");
  assert.equal(server.rows.length, 1);
  server.readFails = false;
  const again = await flusher.flush(USER_A, { force: true });
  assert.equal(again.resolved[0].alreadySubmitted, true);
  assert.equal(server.rows.length, 1);
});

test("Test D: a row that is still 'pending' is not treated as accepted and is kept", async () => {
  const { server, store, flusher } = await queuedOne((s) => { s.forcePending = true; });
  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.resolved.length, 0);
  assert.equal(store.list(USER_A).length, 1);
  assert.equal(store.list(USER_A)[0].lastError, "pending");
  server.forcePending = false;
  assert.equal((await flusher.flush(USER_A, { force: true })).resolved[0].status, "accepted");
});

// ---------------------------------------------------------------- Test E

test("Test E: two simultaneous flushes in one tab share one pass: each entry is sent once", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2, 3]) await submitter.submit(workout(USER_A, n));
  server.offline = false;
  server.attempts.length = 0;

  const [r1, r2] = await Promise.all([flusher.flush(USER_A, { force: true }), flusher.flush(USER_A, { force: true })]);
  assert.equal(server.attempts.length, 3, "three entries, three inserts");
  assert.equal(server.rows.length, 3);
  assert.deepEqual(r1.resolved.map((x) => x.clientSessionId), r2.resolved.map((x) => x.clientSessionId));
  assert.equal([r1.joined, r2.joined].filter(Boolean).length, 1, "exactly one call joined the other");
  assert.equal(store.list(USER_A).length, 0);
  assert.ok(server.attempts.every((a) => a.authUser === USER_A));
});

test("Test E: two tabs (two flushers, no lock) cannot duplicate workouts: the unique key turns the loser into a 23505 read", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const tab1 = rig(server, storage), tab2 = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2]) await tab1.submitter.submit(workout(USER_A, n));
  server.offline = false;

  const [r1, r2] = await Promise.all([tab1.flusher.flush(USER_A, { force: true }), tab2.flusher.flush(USER_A, { force: true })]);
  assert.equal(server.rows.length, 2, "no duplicate workouts");
  assert.equal(new Set(server.rows.map((r) => r.client_session_id)).size, 2);
  assert.equal(r1.resolved.length + r2.resolved.length >= 2, true);
  assert.deepEqual(new OutboxStore(storage).list(USER_A), [], "entries removed once confirmed, none resurrected");
});

test("Test E: the cross-tab lock makes the second tab back off instead of sending", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  let held = false;
  const lock: LockRunner = async (_n, fn) => { if (held) return "locked"; held = true; try { return await fn(); } finally { held = false; } };
  const tab1 = rig(server, storage, { lock }), tab2 = rig(server, storage, { lock });
  server.sessionUser = USER_A;
  server.offline = true;
  await tab1.submitter.submit(workout(USER_A, 1));
  server.offline = false;
  server.attempts.length = 0;
  const [r1, r2] = await Promise.all([tab1.flusher.flush(USER_A, { force: true }), tab2.flusher.flush(USER_A, { force: true })]);
  assert.equal(server.attempts.length, 1);
  assert.equal(r1.resolved.length + r2.resolved.length, 1);
});

test("Test E: the account switches while an insert is in flight: it stays A's row, B can't read it, and nothing further is sent", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2, 3]) await submitter.submit(workout(USER_A, n));
  server.offline = false;
  server.attempts.length = 0;
  let started = 0;
  server.onInsertStart = () => { if (++started === 1) server.sessionUser = USER_B; }; // B signs in while the first insert is in flight

  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.stoppedBy, "read_failed", "the request had left with A's token; B's session cannot read A's row back");
  assert.equal(server.attempts.length, 1, "no entry was started after the switch");
  assert.equal(server.attempts[0].authUser, USER_A);
  assert.equal(server.attempts[0].row.user_id, USER_A, "the row carried A's id; it was never re-owned to B");
  assert.deepEqual(server.rows.map((x) => x.user_id), [USER_A], "the only row on the server belongs to A");
  assert.equal(server.rowsOf(USER_B).length, 0);
  assert.equal(store.list(USER_A).length, 3, "nothing was removed without a confirmed read; all of A's entries remain");
  assert.deepEqual(store.list(USER_B), []);
});

test("Test E: the account switches between two entries: the pass stops with owner_mismatch and A's remaining entries stay queued", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  for (const n of [1, 2, 3]) await submitter.submit(workout(USER_A, n));
  server.offline = false;
  server.attempts.length = 0;
  let reads = 0;
  server.onReadDone = () => { if (++reads === 1) server.sessionUser = USER_B; }; // switch right after entry 1 is confirmed

  const r = await flusher.flush(USER_A, { force: true });
  assert.equal(r.status, "owner_mismatch");
  assert.equal(r.stoppedBy, "identity");
  assert.deepEqual(r.resolved.map((x) => x.clientSessionId), [sid(1)]);
  assert.equal(server.attempts.length, 1, "entries 2 and 3 were never sent");
  assert.ok(server.attempts.every((a) => a.authUser === USER_A));
  assert.deepEqual(store.list(USER_A).map((e) => e.clientSessionId), [sid(2), sid(3)]);
  assert.equal(server.rowsOf(USER_B).length, 0);
});

test("Test E: even if the client's identity check were wrong, the database refuses A's row under B's session and the entry is kept", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store, flusher, submitter } = rig(server, storage);
  server.sessionUser = USER_A;
  server.offline = true;
  await submitter.submit(workout(USER_A, 1));
  server.offline = false;
  server.sessionUser = USER_B;
  // A buggy/raced identity source that still claims "A":
  const lying = { ...server.api, currentUserId: async () => USER_A };
  const liar = new (await import("../app/src/data/outbox/outboxFlush.ts")).OutboxFlusher({ store, api: lying, sleep: async () => {} });
  const r = await liar.flush(USER_A, { force: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.stoppedBy, "auth");
  assert.equal(server.rows.length, 0, "RLS refused it");
  assert.equal(store.list(USER_A).length, 1);
});

// ---------------------------------------------------------------- Further B1 requirements

test("the outbox never stores credentials, tokens or anything beyond the workout and delivery bookkeeping", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  server.sessionUser = USER_A;
  server.offline = true;
  server.fail({ message: "Bearer eyJhbGciOi.eyJzdWIi.sig token=secret", code: "XX000" }, { times: 1 });
  const { submitter, flusher } = rig(server, storage);
  await submitter.submit(workout(USER_A, 1));
  server.offline = false;
  await flusher.flush(USER_A, { force: true });
  const text = [...storage.map.values()].join("\n");
  assert.doesNotMatch(text, /token|bearer|eyJ|password|secret|apikey|session\b|email/i);
  const entry = JSON.parse(text).entries[0];
  assert.deepEqual(Object.keys(entry).sort(), ["attempts", "clientSessionId", "completedAt", "createdAt", "durationSeconds", "lastError", "nextAttemptAt", "ownerId", "reps", "startedAt", "state"]);
  assert.ok((entry.lastError as string).length <= 40);
});

test("only the F5-approved columns are ever sent", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  server.sessionUser = USER_A;
  await rig(server, storage).submitter.submit(workout(USER_A, 1));
  assert.deepEqual(Object.keys(server.attempts[0].row).sort(), ["client_session_id", "completed_at", "duration_seconds", "exercise", "reps", "started_at", "user_id"]);
  assert.equal(server.attempts[0].row.exercise, "push_up");
});

test("a happy-path submit reports accepted only after reading the server's decision", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  server.sessionUser = USER_A;
  const { submitter } = rig(server, storage);
  assert.deepEqual(await submitter.submit(workout(USER_A, 1)), { kind: "accepted", persisted: true });
  server.rejectIf = () => "duration_too_short";
  assert.deepEqual(await submitter.submit(workout(USER_A, 2)), { kind: "rejected", reason: "duration_too_short", persisted: true });
  server.forcePending = true;
  assert.equal((await submitter.submit(workout(USER_A, 3))).kind, "queued", "pending is never reported as accepted");
});

test("enqueue is idempotent per session id and never re-owns an entry", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  const { store } = rig(server, storage);
  const entry = { ownerId: USER_A, clientSessionId: sid(1), reps: 5, durationSeconds: 20, startedAt: "2026-12-10T10:00:00.000Z", completedAt: "2026-12-10T10:00:20.000Z", createdAt: "2026-12-10T10:00:20.000Z" };
  assert.deepEqual(store.enqueue(entry), { ok: true, added: true });
  assert.deepEqual(store.enqueue(entry), { ok: true, added: false });
  assert.deepEqual(store.enqueue({ ...entry, ownerId: USER_B }), { ok: true, added: true }, "same session id under another owner is a different partition");
  assert.equal(store.list(USER_A).length, 1);
  assert.equal(store.list(USER_B).length, 1);
  assert.equal(store.list(USER_A)[0].ownerId, USER_A);
});

test("unreadable or future-version storage is never overwritten", () => {
  const storage = new FakeStorage();
  const store = new OutboxStore(storage);
  const entry = { ownerId: USER_A, clientSessionId: sid(1), reps: 5, durationSeconds: 20, startedAt: "2026-12-10T10:00:00.000Z", completedAt: "2026-12-10T10:00:20.000Z", createdAt: "2026-12-10T10:00:20.000Z" };
  for (const bad of ["{not json", JSON.stringify({ version: 99, entries: [] }), JSON.stringify({ version: 1, entries: "x" })]) {
    storage.setItem(OutboxStore.keyFor(USER_A), bad);
    const r = store.enqueue(entry);
    assert.equal(r.ok, false);
    assert.equal(storage.getItem(OutboxStore.keyFor(USER_A)), bad, "left untouched");
  }
});

test("a workout is never lost silently when storage is unusable: sent once from memory, or reported as not saved", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  storage.failWrites = true;
  server.sessionUser = USER_A;
  const { submitter } = rig(server, storage);
  assert.deepEqual(await submitter.submit(workout(USER_A, 1)), { kind: "accepted", persisted: false });
  server.offline = true;
  assert.deepEqual(await submitter.submit(workout(USER_A, 2)), { kind: "not_saved", reason: "write_failed" });
});

test("invalid workouts are refused before they are queued", async () => {
  const server = new FakeServer(), storage = new FakeStorage();
  server.sessionUser = USER_A;
  const { submitter, store } = rig(server, storage);
  for (const bad of [workout(USER_A, 1, { reps: 0 }), workout(USER_A, 1, { clientSessionId: "beta-1" }), workout("local-athlete", 1), workout(USER_A, 1, { completedAt: "2026-12-10T09:00:00.000Z" })]) {
    assert.deepEqual(await submitter.submit(bad), { kind: "not_saved", reason: "invalid" });
  }
  assert.equal(store.list(USER_A).length, 0);
  assert.equal(server.attempts.length, 0);
});
