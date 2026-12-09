import { test } from "node:test";
import assert from "node:assert/strict";
import { OUTBOX_PER_ACCOUNT_CAP, type WorkoutPayload } from "../app/src/outbox/outboxTypes.ts";
import { USER_A, USER_B, parsed, payload, raw, rig } from "./outbox-fakes.ts";

test("signed-out enqueue is refused and writes nothing", async () => {
  const r = rig({ user: null });
  assert.deepEqual(await r.outbox.enqueue(payload()), { ok: false, error: "signed-out" });
  assert.equal(raw(r.storage), null);
});

test("enqueue stamps the active owner; a caller-supplied ownerId is ignored", async () => {
  const r = rig({ user: USER_A });
  const res = await r.outbox.enqueue({ ...payload(), ownerId: USER_B } as WorkoutPayload);
  assert.equal(res.ok, true);
  assert.equal(parsed(r.storage).entries[0].ownerId, USER_A);
});

test("invalid payloads are rejected and nothing is written", async () => {
  const r = rig();
  const base = payload();
  const bad: Partial<WorkoutPayload>[] = [
    { reps: 0 }, { reps: 100001 }, { durationSeconds: 0 }, { clientSessionId: "nope" },
    { startedAt: "yesterday" }, { completedAt: "2026-11-30T00:00:00.000Z" },
  ];
  for (const b of bad) assert.deepEqual(await r.outbox.enqueue({ ...base, ...b }), { ok: false, error: "invalid" });
  assert.equal(raw(r.storage), null);
});

test("ownerId is immutable: switching accounts never rewrites an existing entry", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  const before = raw(r.storage);
  r.auth.user = USER_B;
  await r.outbox.list();
  assert.equal(raw(r.storage), before);
});

test("list returns only the active owner's entries, without ownerId, and nothing when signed out", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  r.auth.user = USER_B;
  await r.outbox.enqueue(payload());
  const bView = await r.outbox.list();
  assert.equal(bView.length, 1);
  assert.equal("ownerId" in bView[0], false);
  r.auth.user = USER_A;
  assert.equal((await r.outbox.list()).length, 1);
  r.auth.user = null;
  assert.deepEqual(await r.outbox.list(), []);
});

test("remove refuses another account's entry and leaves storage byte-identical", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  const id = (await r.outbox.list())[0].id;
  const before = raw(r.storage);
  r.auth.user = USER_B;
  assert.deepEqual(await r.outbox.remove(id), { ok: false, error: "not-owner" });
  assert.equal(raw(r.storage), before);
  r.auth.user = null;
  assert.deepEqual(await r.outbox.remove(id), { ok: false, error: "signed-out" });
  r.auth.user = USER_A;
  assert.deepEqual(await r.outbox.remove(id), { ok: true });
  assert.deepEqual(await r.outbox.list(), []);
});

test("cap is per account: A at 50 gets 'full' with nothing discarded, and B can still enqueue", async () => {
  assert.equal(OUTBOX_PER_ACCOUNT_CAP, 50);
  const r = rig({ user: USER_A });
  for (let i = 0; i < 50; i++) assert.equal((await r.outbox.enqueue(payload())).ok, true);
  assert.deepEqual(await r.outbox.enqueue(payload()), { ok: false, error: "full" });
  assert.equal(parsed(r.storage).entries.length, 50, "no older entries discarded");
  r.auth.user = USER_B;
  assert.equal((await r.outbox.enqueue(payload())).ok, true);
  assert.equal(parsed(r.storage).entries.length, 51);
});

test("a duplicate clientSessionId for the same owner is rejected locally", async () => {
  const r = rig();
  const p = payload();
  assert.equal((await r.outbox.enqueue(p)).ok, true);
  assert.deepEqual(await r.outbox.enqueue(p), { ok: false, error: "invalid" });
});

test("corrupt stored data blocks mutations, is preserved, and list returns empty", async () => {
  const r = rig();
  r.storage.data.set("fitness-arena:standard-outbox:v1", "{not json");
  assert.deepEqual(await r.outbox.enqueue(payload()), { ok: false, error: "storage-error" });
  assert.deepEqual(await r.outbox.remove("x"), { ok: false, error: "storage-error" });
  assert.equal(raw(r.storage), "{not json");
  assert.deepEqual(await r.outbox.list(), []);
});

test("malformed entries are quarantined on write while valid entries are kept", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  const store = parsed(r.storage);
  store.entries.push({ id: "bad", ownerId: "not-a-uuid" });
  r.storage.data.set("fitness-arena:standard-outbox:v1", JSON.stringify(store));
  assert.equal((await r.outbox.enqueue(payload())).ok, true);
  const after = parsed(r.storage);
  assert.equal(after.entries.length, 2);
  assert.deepEqual(after.quarantine, [{ id: "bad", ownerId: "not-a-uuid" }]);
});

test("a failed storage write returns storage-error and leaves the previous value intact", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  const before = raw(r.storage);
  r.storage.failSet = true;
  assert.deepEqual(await r.outbox.enqueue(payload()), { ok: false, error: "storage-error" });
  assert.equal(raw(r.storage), before);
});

test("without Web Locks, enqueue, remove and flush are disabled; list still works and nothing is sent", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  const id = (await r.outbox.list())[0].id;
  const before = raw(r.storage);
  r.locks.enabled = false;
  assert.deepEqual(await r.outbox.enqueue(payload()), { ok: false, error: "unavailable" });
  assert.deepEqual(await r.outbox.remove(id), { ok: false, error: "unavailable" });
  assert.equal((await r.outbox.flush()).outcome, "unavailable");
  assert.equal(raw(r.storage), before);
  assert.equal(r.server.calls.length, 0);
  assert.equal((await r.outbox.list()).length, 1);
});

test("entries survive a browser refresh and stay bound to their owner", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  const reloaded = r.tab();
  assert.equal((await reloaded.list()).length, 1);
  r.auth.user = USER_B;
  assert.deepEqual(await reloaded.list(), []);
  assert.equal((await reloaded.flush()).remaining, 0);
  assert.equal(r.server.calls.length, 0);
});
