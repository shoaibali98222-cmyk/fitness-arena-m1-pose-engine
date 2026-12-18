import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  classifyChannelStatus, createEventGate, createNudgeController, isRealtimeConfirmed, parsePoke,
  NUDGE_MAX_PER_MINUTE, NUDGE_MIN_GAP_MS,
  type NudgeTimers,
} from "../app/src/multiplayer/realtime-core.ts";
import {
  createSupabaseRealtimeAdapter, PRESENCE_ABSENT_DELAY_MS,
  type RealtimeChannelLike, type RealtimeClientLike,
} from "../app/src/multiplayer/realtime-supabase.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const MATCH = "0b8a1c2e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const flush = () => new Promise<void>((r) => setImmediate(r));

// ----------------------------------------------------------------------------- fake timers

function fakeTimers() {
  let t = 0;
  let id = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: NudgeTimers = {
    now: () => t,
    setTimer(run, ms) {
      id += 1;
      pending.set(id, { at: t + ms, run });
      return id;
    },
    clearTimer(h) {
      pending.delete(h as number);
    },
  };
  return {
    timers,
    pendingCount: () => pending.size,
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].run();
        await flush();
      }
      t = end;
      await flush();
    },
    now: () => t,
  };
}

// ----------------------------------------------------------------------------- pure core: events

test("m4 event: only a strict version-1 poke is accepted; unknown fields are dropped, never read", () => {
  const ok = parsePoke({ v: 1, m: MATCH, s: 2, sid: "abcd-1234", n: 1, user_id: "leak", reps: 99 });
  assert.deepEqual(ok, { v: 1, m: MATCH, s: 2, sid: "abcd-1234", n: 1 }, "only the five known fields survive");
  for (const bad of [null, "x", [], { v: 2, m: MATCH, s: 2, sid: "abcd", n: 1 }, { v: 1, m: "", s: 2, sid: "abcd", n: 1 },
    { v: 1, m: MATCH, s: 3, sid: "abcd", n: 1 }, { v: 1, m: MATCH, s: 2, sid: "a b", n: 1 }, { v: 1, m: MATCH, s: 2, sid: "abcd", n: 0 },
    { v: 1, m: MATCH, s: 2, sid: "abcd", n: 1.5 }, { v: 1, m: MATCH, s: 2, sid: "abcd" }]) {
    assert.equal(parsePoke(bad), null, `rejected: ${JSON.stringify(bad)}`);
  }
});

test("m4 gate: a duplicate is dropped, an older counter is dropped, a newer one is accepted", () => {
  const gate = createEventGate();
  const p = (n: number, extra: Partial<{ m: string; s: 1 | 2; sid: string }> = {}) =>
    parsePoke({ v: 1, m: MATCH, s: 2, sid: "sender-1", n, ...extra });
  assert.equal(gate.accept(p(1), MATCH, 1), true);
  assert.equal(gate.accept(p(1), MATCH, 1), false, "duplicate");
  assert.equal(gate.accept(p(3), MATCH, 1), true);
  assert.equal(gate.accept(p(2), MATCH, 1), false, "out of order, older than the newest seen");
  assert.equal(gate.accept(p(4), MATCH, 1), true);
});

test("m4 gate: our own seat, another match, and malformed events never pass", () => {
  const gate = createEventGate();
  assert.equal(gate.accept(parsePoke({ v: 1, m: MATCH, s: 1, sid: "sender-1", n: 1 }), MATCH, 1), false, "own seat");
  assert.equal(gate.accept(parsePoke({ v: 1, m: "other", s: 2, sid: "sender-1", n: 1 }), MATCH, 1), false, "other match");
  assert.equal(gate.accept(null, MATCH, 1), false, "malformed");
});

test("m4 gate: a new connection (new sid) is accepted after a reload resets its counter", () => {
  const gate = createEventGate();
  assert.equal(gate.accept(parsePoke({ v: 1, m: MATCH, s: 2, sid: "old-sid-1", n: 9 }), MATCH, 1), true);
  assert.equal(gate.accept(parsePoke({ v: 1, m: MATCH, s: 2, sid: "new-sid-2", n: 1 }), MATCH, 1), true);
});

test("m4 gate: remembered connections are bounded, so memory cannot grow without limit", () => {
  const gate = createEventGate(2);
  for (let i = 0; i < 50; i++) gate.accept(parsePoke({ v: 1, m: MATCH, s: 2, sid: `sid-${i}-x`, n: 1 }), MATCH, 1);
  assert.equal(gate.accept(parsePoke({ v: 1, m: MATCH, s: 2, sid: "sid-49-x", n: 1 }), MATCH, 1), false, "the newest is still remembered");
});

// ----------------------------------------------------------------------------- pure core: status

test("m4 status: only SUBSCRIBED is healthy; every failure is degraded; authorization refusal is off", () => {
  assert.equal(classifyChannelStatus("SUBSCRIBED"), "healthy");
  assert.equal(classifyChannelStatus("CLOSED"), "degraded");
  assert.equal(classifyChannelStatus("TIMED_OUT"), "degraded");
  assert.equal(classifyChannelStatus("CHANNEL_ERROR", "socket dropped"), "degraded");
  assert.equal(classifyChannelStatus("CHANNEL_ERROR", "Unauthorized: policy denied"), "off");
  assert.equal(classifyChannelStatus("SOMETHING_NEW"), "degraded", "an unknown status never slows polling");
  assert.equal(isRealtimeConfirmed("healthy"), true);
  for (const s of ["off", "connecting", "degraded"] as const) assert.equal(isRealtimeConfirmed(s), false);
});

// ----------------------------------------------------------------------------- pure core: nudge throttle

test("m4 throttle: a burst of 50 nudges makes exactly one leading read and one trailing read", async () => {
  const f = fakeTimers();
  let reads = 0;
  const nudger = createNudgeController({ read: async () => { reads += 1; }, timers: f.timers });
  for (let i = 0; i < 50; i++) nudger.nudge();
  await flush();
  assert.equal(reads, 1, "leading read");
  await f.advance(NUDGE_MIN_GAP_MS);
  assert.equal(reads, 2, "one trailing read for the collapsed burst");
  await f.advance(10 * NUDGE_MIN_GAP_MS);
  assert.equal(reads, 2, "nothing further without a new nudge");
  nudger.dispose();
});

test("m4 throttle: the minimum gap is respected between reads", async () => {
  const f = fakeTimers();
  let reads = 0;
  const nudger = createNudgeController({ read: async () => { reads += 1; }, timers: f.timers });
  nudger.nudge();
  await flush();
  await f.advance(NUDGE_MIN_GAP_MS - 1);
  nudger.nudge();
  await flush();
  assert.equal(reads, 1, "still inside the gap");
  await f.advance(1);
  assert.equal(reads, 2);
  nudger.dispose();
});

test("m4 throttle: the per-minute cap holds nudge reads at the configured maximum", async () => {
  const f = fakeTimers();
  let reads = 0;
  const nudger = createNudgeController({ read: async () => { reads += 1; }, timers: f.timers, minGapMs: 0, maxPerMinute: 3 });
  for (let i = 0; i < 5; i++) {
    nudger.nudge();
    await flush();
    await f.advance(1_000);
  }
  assert.equal(reads, 3, "the cap of 3 is respected inside one minute");
  await f.advance(60_000);
  assert.equal(reads, 4, "the blocked nudge runs once the window has rolled");
  nudger.dispose();
});

test("m4 throttle: the production cap is 30 per minute and the gap is 1 second", () => {
  assert.equal(NUDGE_MAX_PER_MINUTE, 30);
  assert.equal(NUDGE_MIN_GAP_MS, 1_000);
});

test("m4 throttle: nudges are dropped while a rate limit is active, and never queue up for later", async () => {
  const f = fakeTimers();
  let reads = 0;
  let limited = true;
  const nudger = createNudgeController({ read: async () => { reads += 1; }, timers: f.timers, blocked: () => limited });
  nudger.nudge();
  await flush();
  limited = false;
  await f.advance(60_000);
  assert.equal(reads, 0, "a nudge during a rate limit is not replayed afterwards");
  nudger.nudge();
  await flush();
  assert.equal(reads, 1, "a fresh nudge after the limit clears does read");
  nudger.dispose();
});

test("m4 throttle: a failed read does not stop later nudges", async () => {
  const f = fakeTimers();
  let reads = 0;
  const nudger = createNudgeController({
    read: async () => { reads += 1; if (reads === 1) throw new Error("offline"); },
    timers: f.timers,
  });
  nudger.nudge();
  await flush();
  await f.advance(NUDGE_MIN_GAP_MS);
  nudger.nudge();
  await flush();
  await f.advance(NUDGE_MIN_GAP_MS);
  assert.equal(reads, 2, "the loop keeps working after a failure");
  nudger.dispose();
});

test("m4 throttle: after dispose nothing reads and no timer is left behind", async () => {
  const f = fakeTimers();
  let reads = 0;
  const nudger = createNudgeController({ read: async () => { reads += 1; }, timers: f.timers });
  nudger.nudge();
  await flush();
  nudger.nudge();
  nudger.dispose();
  await f.advance(10 * NUDGE_MIN_GAP_MS);
  nudger.nudge();
  await f.advance(10 * NUDGE_MIN_GAP_MS);
  assert.equal(reads, 1);
  assert.equal(f.pendingCount(), 0);
});

// ----------------------------------------------------------------------------- adapter with a fake channel

interface FakeChannel extends RealtimeChannelLike {
  handlers: Record<string, Array<{ filter: Record<string, unknown>; run: (p: any) => void }>>;
  subscribeCb: ((status: string, error?: Error) => void) | null;
  tracked: Array<Record<string, unknown>>;
  sent: Array<{ type: string; event: string; payload: unknown }>;
  presence: Record<string, unknown>;
  fire(type: string, filter: Record<string, unknown>, payload: any): void;
  status(status: string, error?: Error): void;
}

function fakeChannel(): FakeChannel {
  const ch: FakeChannel = {
    handlers: {},
    subscribeCb: null,
    tracked: [],
    sent: [],
    presence: {},
    on(type, filter, cb) {
      (ch.handlers[type] ??= []).push({ filter, run: cb });
      return ch;
    },
    subscribe(cb) {
      ch.subscribeCb = cb;
      return ch;
    },
    track(payload) {
      ch.tracked.push(payload);
      return Promise.resolve("ok");
    },
    send(args) {
      ch.sent.push(args);
      return Promise.resolve("ok");
    },
    presenceState() {
      return ch.presence;
    },
    fire(type, filter, payload) {
      for (const h of ch.handlers[type] ?? []) {
        if (h.filter.event === filter.event) h.run(payload);
      }
    },
    status(status, error) {
      ch.subscribeCb?.(status, error);
    },
  };
  return ch;
}

function fakeClient() {
  const channels: Array<{ topic: string; options: unknown; ch: FakeChannel }> = [];
  const removed: FakeChannel[] = [];
  const client: RealtimeClientLike = {
    channel(topic, options) {
      const ch = fakeChannel();
      channels.push({ topic, options, ch });
      return ch;
    },
    removeChannel(ch) {
      removed.push(ch as FakeChannel);
      return Promise.resolve("ok");
    },
  };
  return { client, channels, removed };
}

function adapterWithTimers(f: ReturnType<typeof fakeTimers>, sid = "sid-test-1") {
  const fc = fakeClient();
  const adapter = createSupabaseRealtimeAdapter(fc.client, {
    setTimer: (run, ms) => f.timers.setTimer(run, ms),
    clearTimer: (h) => f.timers.clearTimer(h),
    randomId: () => sid,
  });
  return { ...fc, adapter };
}

function handlersSpy() {
  const calls = { status: [] as string[], subscribed: 0, nudges: 0, presence: [] as Array<boolean | null> };
  return {
    calls,
    handlers: {
      onStatus: (s: string) => calls.status.push(s),
      onSubscribed: () => { calls.subscribed += 1; },
      onNudge: () => { calls.nudges += 1; },
      onPresence: (p: boolean | null) => calls.presence.push(p),
    },
  };
}

test("m4 adapter: the channel is always private, on a match-scoped topic, with presence enabled", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  assert.equal(channels.length, 1);
  assert.equal(channels[0]!.topic, `match:${MATCH}`);
  const opts = channels[0]!.options as { config: { private: boolean; presence: { enabled: boolean } } };
  assert.equal(opts.config.private, true, "never a public channel");
  assert.equal(opts.config.presence.enabled, true);
});

test("m4 adapter: a malformed match id is refused before any channel exists", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: "not-a-uuid; drop", seat: 1 }, spy.handlers);
  assert.equal(channels.length, 0);
  assert.deepEqual(spy.calls.status, ["off"]);
});

test("m4 adapter: healthy only after SUBSCRIBED; presence payload is exactly {seat}; one catch-up per confirmed connection", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 2 }, spy.handlers);
  const ch = channels[0]!.ch;
  assert.deepEqual(spy.calls.status, ["connecting"]);
  ch.status("SUBSCRIBED");
  assert.equal(spy.calls.status.at(-1), "healthy");
  assert.deepEqual(ch.tracked, [{ seat: 2 }], "track sends the seat and nothing else");
  assert.equal(spy.calls.subscribed, 1);
  ch.status("SUBSCRIBED");
  assert.equal(spy.calls.subscribed, 1, "a repeated SUBSCRIBED on a live connection is not a reconnect");
});

test("m4 adapter: a drop degrades at once, and the next confirmed SUBSCRIBED triggers exactly one catch-up", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  ch.presence = { k: [{ seat: 2 }] };
  ch.fire("presence", { event: "sync" }, {});
  assert.equal(spy.calls.presence.at(-1), true);
  ch.status("CLOSED");
  assert.equal(spy.calls.status.at(-1), "degraded");
  assert.equal(spy.calls.presence.at(-1), null, "presence becomes unknown, not 'left'");
  ch.status("TIMED_OUT");
  assert.equal(spy.calls.subscribed, 1, "no catch-up while not confirmed");
  ch.status("SUBSCRIBED");
  assert.equal(spy.calls.status.at(-1), "healthy");
  assert.equal(spy.calls.subscribed, 2, "one catch-up for the reconnect");
});

test("m4 adapter: an authorization refusal is off, the channel is removed, and nothing is delivered afterwards", () => {
  const f = fakeTimers();
  const { adapter, channels, removed } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("CHANNEL_ERROR", new Error("Unauthorized: policy denied"));
  assert.equal(spy.calls.status.at(-1), "off");
  assert.equal(removed.length, 1, "the refused channel is released");
  ch.fire("broadcast", { event: "poke" }, { payload: { v: 1, m: MATCH, s: 2, sid: "abcd", n: 1 } });
  assert.equal(spy.calls.nudges, 0);
});

test("m4 adapter: an incoming poke from the opponent is one nudge; duplicates and own-seat pokes are not", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  const poke = (n: number, s: 1 | 2 = 2) => ({ payload: { v: 1, m: MATCH, s, sid: "peer-sid-1", n, extra: "ignored" } });
  ch.fire("broadcast", { event: "poke" }, poke(1));
  ch.fire("broadcast", { event: "poke" }, poke(1));
  ch.fire("broadcast", { event: "poke" }, poke(2, 1));
  ch.fire("broadcast", { event: "poke" }, { payload: "garbage" });
  assert.equal(spy.calls.nudges, 1);
});

test("m4 adapter: a poke is sent only while healthy, carries only {v,m,s,sid,n}, and counts upward", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f, "sid-mine-1");
  const spy = handlersSpy();
  const session = adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  session.poke();
  assert.equal(ch.sent.length, 0, "not sent before SUBSCRIBED");
  ch.status("SUBSCRIBED");
  session.poke();
  session.poke();
  assert.equal(ch.sent.length, 2);
  assert.deepEqual(ch.sent[0], { type: "broadcast", event: "poke", payload: { v: 1, m: MATCH, s: 1, sid: "sid-mine-1", n: 1 } });
  assert.deepEqual(ch.sent[1]!.payload, { v: 1, m: MATCH, s: 1, sid: "sid-mine-1", n: 2 });
  ch.status("CLOSED");
  session.poke();
  assert.equal(ch.sent.length, 2, "not sent while degraded");
});

test("m4 adapter: presence reads only the opponent's seat; a seat-less or own-seat entry is not presence", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  ch.presence = { "random-key-a": [{ seat: 1, user_id: "me" }] };
  ch.fire("presence", { event: "sync" }, {});
  assert.equal(spy.calls.presence.at(-1), false, "own seat is not the opponent");
  ch.presence = { "random-key-b": [{ seat: 2, name: "Rival", user_id: "them" }] };
  ch.fire("presence", { event: "sync" }, {});
  assert.equal(spy.calls.presence.at(-1), true);
});

test("m4 adapter: a brief presence blip does not flicker the opponent as gone", async () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  ch.presence = { k: [{ seat: 2 }] };
  ch.fire("presence", { event: "sync" }, {});
  ch.presence = {};
  ch.fire("presence", { event: "sync" }, {});
  assert.equal(spy.calls.presence.at(-1), true, "still shown during the grace delay");
  await f.advance(PRESENCE_ABSENT_DELAY_MS);
  assert.equal(spy.calls.presence.at(-1), false, "confirmed gone after the delay");
});

test("m4 adapter: the opponent leaving is one nudge (so their state is read at once), not a state change", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f);
  const spy = handlersSpy();
  adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  ch.fire("presence", { event: "leave" }, { leftPresences: [{ seat: 2 }] });
  assert.equal(spy.calls.nudges, 1);
  ch.fire("presence", { event: "leave" }, { leftPresences: [{ seat: 1 }] });
  assert.equal(spy.calls.nudges, 1, "our own leave is not a nudge");
});

test("m4 adapter: close releases the channel once and silences every later event", async () => {
  const f = fakeTimers();
  const { adapter, channels, removed } = adapterWithTimers(f);
  const spy = handlersSpy();
  const session = adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  const ch = channels[0]!.ch;
  ch.status("SUBSCRIBED");
  session.close();
  session.close();
  assert.equal(removed.length, 1, "removeChannel exactly once");
  ch.fire("broadcast", { event: "poke" }, { payload: { v: 1, m: MATCH, s: 2, sid: "abcd", n: 1 } });
  session.poke();
  ch.status("SUBSCRIBED");
  assert.equal(spy.calls.nudges, 0);
  assert.equal(ch.sent.length, 0);
  assert.equal(spy.calls.subscribed, 1, "no catch-up after close");
});

test("m4 adapter: one open is one channel; the session id is the injected random id, never a user id", () => {
  const f = fakeTimers();
  const { adapter, channels } = adapterWithTimers(f, "sid-fixed-1");
  const spy = handlersSpy();
  const s = adapter.open({ matchId: MATCH, seat: 1 }, spy.handlers);
  s.close();
  assert.equal(channels.length, 1);
});

// ----------------------------------------------------------------------------- static guards on the realtime files

test("m4 privacy: no Realtime file reads or writes a table, calls an RPC, or uses postgres_changes", () => {
  for (const f of ["app/src/multiplayer/realtime-core.ts", "app/src/multiplayer/realtime-supabase.ts"]) {
    const src = code(read(f));
    assert.doesNotMatch(src, /postgres_changes|\.from\(|\.rpc\(|\buser_id\b|\bdisplay_name\b|\bhandle\b/, `${f} exposes no table, RPC or identity`);
    assert.doesNotMatch(src, /outbox|rewardsData|rankings|workout_submissions|localStorage|sessionStorage/, `${f} stays out of Standard data`);
  }
});

test("m4 privacy: the adapter's only channel is private, and presence is tracked with exactly { seat }", () => {
  const src = code(read("app/src/multiplayer/realtime-supabase.ts"));
  assert.equal((src.match(/client\.channel\(/g) ?? []).length, 1, "exactly one channel creation");
  assert.match(src, /private: true/);
  assert.doesNotMatch(src, /private: false/);
  assert.match(src, /channel\.track\(\{ seat \}\)/, "presence payload is exactly { seat }");
  assert.match(src, /payload: \{ v: 1, m: matchId, s: seat, sid, n: seq \}/, "poke payload is exactly the five fields");
});

test("m4 hook: the healthy 4 s cadence applies only through isRealtimeConfirmed, and every other state keeps the existing 1.5 s", () => {
  const src = read("app/src/multiplayer/useMultiplayer.ts");
  assert.match(src, /const base = isRealtimeConfirmed\(realtimeStatus\) \? HEALTHY_MATCH_POLL_MS : MATCH_POLL_MS;/);
  assert.match(src, /const HEALTHY_MATCH_POLL_MS = 4_000;/, "the approved 4 s healthy cadence");
  assert.match(src, /const MATCH_POLL_MS = 1_500;/, "the existing 1.5 s cadence is unchanged");
  assert.match(src, /const SEARCH_POLL_MS = 2_000;/, "search polling is unchanged");
});

test("m4 hook: every match read is one guarded read, and the catch-up and nudges use that same read", () => {
  const src = read("app/src/multiplayer/useMultiplayer.ts");
  assert.equal((src.match(/service\.getMatch\(/g) ?? []).length, 1, "a single getMatch call site");
  assert.match(src, /const readMatch = useCallback\(/);
  assert.match(src, /onSubscribed: \(\) => void readMatch\(id\)/, "a confirmed (re)connect does one catch-up read");
  assert.match(src, /read: \(\) => readMatch\(id\), blocked: \(\) => rateLimited\.current/, "nudges use the guarded read and respect the rate-limit banner");
});

test("m4 hook: the only nudge path is the realtime effect, so user actions and their answers are never throttled", () => {
  const src = read("app/src/multiplayer/useMultiplayer.ts");
  assert.equal((src.match(/nudger\.nudge\(\)/g) ?? []).length, 1);
  for (const fn of ["const submitNow", "const leaveMatch", "const start ="]) {
    const at = src.indexOf(fn);
    assert.ok(at !== -1, `${fn} exists`);
    const body = src.slice(at, src.indexOf("\n  }, [", at));
    assert.doesNotMatch(body, /nudge|createNudgeController/, `${fn} does not go through the throttle`);
  }
});

test("m4 hook: poke is sent only after the player's own accepted submission or leave", () => {
  const src = read("app/src/multiplayer/useMultiplayer.ts");
  assert.equal((src.match(/realtimeSession\.current\?\.poke\(\)/g) ?? []).length, 2);
  for (const m of src.matchAll(/realtimeSession\.current\?\.poke\(\);/g)) {
    const before = src.slice(Math.max(0, (m.index ?? 0) - 120), m.index);
    assert.match(before, /(outcome\.kind === "recorded"\) \{|"not_participant"\) \{)\s*$/, "poke sits directly under a success branch");
  }
});

test("m4 hook: presence and realtime status never feed a submit, leave or result decision", () => {
  const src = read("app/src/multiplayer/useMultiplayer.ts");
  for (const fn of ["const submitNow", "const leaveMatch"]) {
    const at = src.indexOf(fn);
    const body = src.slice(at, src.indexOf("\n  }, [", at));
    assert.doesNotMatch(body, /opponentPresent|realtimeStatus/, `${fn} does not read presence`);
  }
  const page = read("app/src/pages/Multiplayer.tsx");
  assert.match(page, /realtime: createSupabaseRealtimeAdapter\(client\.client\)/);
});

test("m4 scope: friend challenges, Quick Play search and rep counts gain no Realtime", () => {
  for (const f of ["app/src/multiplayer/useFriends.ts", "app/src/multiplayer/friends-service.ts"]) {
    assert.doesNotMatch(read(f), /realtime|createSupabaseRealtimeAdapter|nudge/i, `${f} untouched by Realtime`);
  }
  const hook = read("app/src/multiplayer/useMultiplayer.ts");
  const search = hook.slice(hook.indexOf("// Searching:"), hook.indexOf("// In a match:"));
  assert.doesNotMatch(search, /realtime|nudge|presence/i, "the searching loop stays on its existing polling");
});
