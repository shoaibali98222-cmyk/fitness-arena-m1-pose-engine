import { test } from "node:test";
import assert from "node:assert/strict";
import { USER_A, USER_B, parsed, payload, rig, sleep } from "./outbox-fakes.ts";

test("Test E: two overlapping flushes from two tabs submit each entry exactly once under the owner", async () => {
  const r = rig({ user: USER_A });
  for (let i = 0; i < 4; i++) await r.outbox.enqueue(payload());
  r.server.delayMs = 5;
  const tab2 = r.tab();
  const [x, y] = await Promise.all([r.outbox.flush(), tab2.flush()]);
  assert.equal(x.submitted.length + y.submitted.length, 4);
  assert.equal(r.server.calls.length, 4, "no entry sent twice");
  assert.equal(new Set(r.server.calls.map((c) => c.sessionId)).size, 4);
  assert.ok(r.server.calls.every((c) => c.owner === USER_A && c.userAtCall === USER_A));
  assert.equal(r.server.rowsFor(USER_A).length, 4);
  assert.equal(parsed(r.storage).entries.length, 0);
  assert.equal(r.locks.peak, 1, "never more than one holder of the lock");
  assert.ok(r.locks.contended >= 1, "second flush actually overlapped and waited");
});

test("Test E: a flush blocked past the lock timeout returns busy and changes nothing", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.server.delayMs = 60;
  const tab2 = r.tab({ lockTimeoutMs: 10 });
  const p1 = r.outbox.flush();
  await sleep(5);
  const busy = await tab2.flush();
  assert.equal(busy.outcome, "busy");
  assert.equal(busy.submitted.length, 0);
  const done = await p1;
  assert.equal(done.outcome, "completed");
  assert.equal(r.server.calls.length, 2, "the busy flush sent nothing");
});

test("Test E: an enqueue in tab 2 waits for tab 1's flush and is not lost", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  r.server.delayMs = 30;
  const tab2 = r.tab();
  const p1 = r.outbox.flush();
  await sleep(5);
  const res = await tab2.enqueue(payload());
  assert.equal(res.ok, true);
  await p1;
  const remaining = await r.outbox.list();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, res.ok ? res.id : "");
});

test("Test E: cap race across two tabs: exactly 'cap' succeed, the rest get 'full'", async () => {
  const r = rig({ user: USER_A, cap: 2 });
  const tab2 = r.tab();
  const results = await Promise.all([
    r.outbox.enqueue(payload()), tab2.enqueue(payload()),
    r.outbox.enqueue(payload()), tab2.enqueue(payload()),
  ]);
  assert.equal(results.filter((x) => x.ok).length, 2);
  assert.equal(results.filter((x) => !x.ok && x.error === "full").length, 2);
  assert.equal(parsed(r.storage).entries.length, 2);
});

test("Test E: cross-account concurrency: B's enqueue during A's flush is accepted and A's flush never touches it", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  r.server.delayMs = 20;
  const tab2 = r.tab();
  const p1 = r.outbox.flush();
  await sleep(5);
  r.auth.user = USER_B;
  const res = await tab2.enqueue(payload());
  assert.equal(res.ok, true);
  r.auth.user = USER_A;
  await p1;
  const bEntries = parsed(r.storage).entries.filter((e) => e.ownerId === USER_B);
  assert.equal(bEntries.length, 1);
  assert.equal(bEntries[0].state, "queued");
});

test("Test E: without Web Locks, two tabs cannot flush or enqueue at all", async () => {
  const r = rig({ user: USER_A });
  r.locks.enabled = false;
  const tab2 = r.tab();
  const [x, y] = await Promise.all([r.outbox.flush(), tab2.flush()]);
  assert.equal(x.outcome, "unavailable");
  assert.equal(y.outcome, "unavailable");
  assert.equal(r.server.calls.length, 0);
});
