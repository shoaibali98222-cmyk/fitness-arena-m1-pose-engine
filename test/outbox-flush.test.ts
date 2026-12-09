import { test } from "node:test";
import assert from "node:assert/strict";
import { USER_A, USER_B, parsed, payload, raw, rig } from "./outbox-fakes.ts";

test("Test A: account switching: A's entry never submits under B; B cannot see or delete it; A retries", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  const idA = (await r.outbox.list())[0].id;
  r.server.steps.push({ kind: "network" });
  const f1 = await r.outbox.flush();
  assert.equal(f1.outcome, "stopped");
  assert.equal(f1.stopReason, "network");
  assert.equal(f1.remaining, 1);

  r.auth.user = null;
  assert.equal((await r.outbox.flush()).outcome, "signed-out");

  r.auth.user = USER_B;
  const fb = await r.outbox.flush();
  assert.equal(fb.outcome, "completed");
  assert.equal(fb.remaining, 0);
  assert.equal(r.server.calls.length, 1, "only A's original attempt reached the server");
  assert.deepEqual(await r.outbox.list(), []);
  assert.deepEqual(await r.outbox.remove(idA), { ok: false, error: "not-owner" }, "B cannot delete A's entry");

  r.auth.user = USER_A;
  const again = await r.outbox.flush();
  assert.equal(again.outcome, "completed");
  assert.equal(again.submitted.length, 1);
  assert.equal(r.server.calls.at(-1)!.owner, USER_A);
  assert.equal(r.server.rowsFor(USER_B).length, 0);
});

test("Test B: browser refresh keeps the entry with A and B cannot submit it", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "http-temp" });
  await r.outbox.flush();
  const afterRefresh = r.tab();
  assert.equal((await afterRefresh.list()).length, 1);
  r.auth.user = USER_B;
  const callsBefore = r.server.calls.length;
  assert.equal((await afterRefresh.flush()).remaining, 0);
  assert.equal(r.server.calls.length, callsBefore);
});

test("Test C: multiple accounts: each flush leaves the other account's entries untouched", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.auth.user = USER_B;
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.auth.user = USER_A;
  const bBefore = JSON.stringify(parsed(r.storage).entries.filter((e) => e.ownerId === USER_B));

  r.server.steps.push({ kind: "rate-limited" });
  const fa = await r.outbox.flush();
  assert.equal(fa.stopReason, "rate-limited");
  assert.equal(fa.remaining, 2);
  assert.equal(JSON.stringify(parsed(r.storage).entries.filter((e) => e.ownerId === USER_B)), bBefore);

  const aBefore = JSON.stringify(parsed(r.storage).entries.filter((e) => e.ownerId === USER_A));
  r.auth.user = USER_B;
  const fb = await r.outbox.flush();
  assert.equal(fb.submitted.length, 2);
  assert.equal(JSON.stringify(parsed(r.storage).entries.filter((e) => e.ownerId === USER_A)), aBefore);

  r.auth.user = USER_A;
  assert.equal((await r.outbox.flush()).submitted.length, 2);
  assert.equal(r.server.rowsFor(USER_A).length, 2);
  assert.equal(r.server.rowsFor(USER_B).length, 2);
});

const haltCases = [
  { name: "network", step: { kind: "network" } as const, reason: "network" },
  { name: "HTTP temporary", step: { kind: "http-temp" } as const, reason: "http-temp" },
  { name: "P0001 rate limit", step: { kind: "rate-limited" } as const, reason: "rate-limited" },
  { name: "session missing mid-flush", step: { kind: "auth-missing" } as const, reason: "auth-missing" },
  { name: "owner mismatch at transport", step: { kind: "owner-mismatch" } as const, reason: "owner-mismatch" },
];
for (const c of haltCases) {
  test(`Test D: ${c.name} keeps every entry queued and stops the flush`, async () => {
    const r = rig();
    await r.outbox.enqueue(payload());
    await r.outbox.enqueue(payload());
    r.server.steps.push(c.step);
    const f = await r.outbox.flush();
    assert.equal(f.outcome, "stopped");
    assert.equal(f.stopReason, c.reason);
    assert.equal(f.remaining, 2);
    assert.equal(r.server.calls.length, 1);
    const [first, second] = parsed(r.storage).entries;
    assert.equal(first.state, "queued");
    assert.equal(first.attempts, 1);
    assert.equal(second.attempts, 0);
  });
}

test("Test D: 40001 retries three attempts then stays queued; the flush continues to the next entry", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "serialization" }, { kind: "serialization" }, { kind: "serialization" });
  const f = await r.outbox.flush();
  assert.equal(r.server.calls.length, 4, "3 attempts for the first entry, 1 for the second");
  assert.equal(f.submitted.length, 1);
  assert.equal(f.remaining, 1);
  assert.equal(parsed(r.storage).entries[0].attempts, 1);
});

test("Test D: 40001 that succeeds on a later attempt is submitted", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "serialization" });
  const f = await r.outbox.flush();
  assert.equal(r.server.calls.length, 2);
  assert.equal(f.submitted.length, 1);
  assert.equal(f.remaining, 0);
});

for (const status of ["pending", "accepted", "rejected"] as const) {
  test(`Test D: 23505 read-back of an existing '${status}' row removes the entry with the server's status`, async () => {
    const r = rig();
    await r.outbox.enqueue(payload());
    const s = (await r.outbox.list())[0].clientSessionId;
    r.server.seed(USER_A, s, status, status === "rejected" ? "bad reps" : null);
    const f = await r.outbox.flush();
    assert.equal(f.outcome, "completed");
    assert.equal(f.submitted[0].serverStatus, status);
    assert.equal(r.server.rowsFor(USER_A).length, 1, "no second insert");
    assert.equal(f.remaining, 0);
  });
}

test("Test D: 23505 with read-back not-found keeps the entry queued", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  const s = (await r.outbox.list())[0].clientSessionId;
  r.server.seed(USER_A, s, "pending");
  r.server.readBackSteps.push({ kind: "not-found" });
  const f = await r.outbox.flush();
  assert.equal(f.submitted.length, 0);
  assert.equal(f.remaining, 1);
  assert.equal(parsed(r.storage).entries[0].attempts, 1);
});

test("Test D: 23505 with read-back failed keeps the entry queued", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  const s = (await r.outbox.list())[0].clientSessionId;
  r.server.seed(USER_A, s, "pending");
  r.server.readBackSteps.push({ kind: "failed" });
  const f = await r.outbox.flush();
  assert.equal(f.remaining, 1);
});

test("Test D: missing session sends nothing and keeps entries", async () => {
  const r = rig({ user: USER_A });
  r.auth.user = USER_A;
  await r.outbox.enqueue(payload());
  r.auth.user = null;
  const f = await r.outbox.flush();
  assert.equal(f.outcome, "signed-out");
  assert.equal(r.server.calls.length, 0);
  assert.equal(parsed(r.storage).entries.length, 1);
});

test("status fidelity: 'stored' with pending is removed and reported as pending", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "stored", serverId: "srv-x", serverStatus: "pending", rejectionReason: null });
  const f = await r.outbox.flush();
  assert.equal(f.submitted[0].serverStatus, "pending");
  assert.equal(f.remaining, 0);
});

test("status fidelity: 'stored' with rejected is removed, keeps the reason, and is never retried", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "stored", serverId: "srv-x", serverStatus: "rejected", rejectionReason: "too fast" });
  const f = await r.outbox.flush();
  assert.equal(f.submitted[0].serverStatus, "rejected");
  assert.equal(f.submitted[0].rejectionReason, "too fast");
  assert.equal(r.server.calls.length, 1);
});

test("status fidelity: 'stored' without a usable status stays queued and the flush stops", async () => {
  const r = rig();
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.server.steps.push({ kind: "stored", serverId: "srv-x", serverStatus: null, rejectionReason: null });
  const f = await r.outbox.flush();
  assert.equal(f.stopReason, "unconfirmed-status");
  assert.equal(f.remaining, 2);
  assert.equal(parsed(r.storage).entries[0].serverStatus, null);
  assert.equal(r.server.calls.length, 1);
});

test("Test F: account change between entries stops the flush; remaining entries stay queued", async () => {
  const r = rig({ user: USER_A });
  for (let i = 0; i < 3; i++) await r.outbox.enqueue(payload());
  let fired = false;
  r.server.afterInsert = () => {
    if (!fired) {
      fired = true;
      r.auth.user = USER_B;
    }
  };
  const f = await r.outbox.flush();
  assert.equal(f.outcome, "stopped");
  assert.equal(f.stopReason, "account-changed");
  assert.equal(f.submitted.length, 1);
  assert.equal(f.remaining, 2);
  assert.equal(r.server.calls.length, 1);
  assert.ok(r.server.calls.every((c) => c.owner === USER_A));
  assert.ok(parsed(r.storage).entries.every((e) => e.state === "queued"));
});

test("Test F: account change before the request is refused by the transport; nothing is written under B", async () => {
  const r = rig({ user: USER_A });
  await r.outbox.enqueue(payload());
  await r.outbox.enqueue(payload());
  r.server.beforeInsert = () => {
    r.auth.user = USER_B;
  };
  const f = await r.outbox.flush();
  assert.equal(f.stopReason, "owner-mismatch");
  assert.equal(f.remaining, 2);
  assert.equal(r.server.rows.length, 0);
  assert.equal(r.server.calls[0].owner, USER_A);
  assert.ok(raw(r.storage)!.includes(USER_A));
});
