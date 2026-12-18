import type { Seat } from "./protocol.ts";

/**
 * Multiplayer M4 Realtime core. Pure and framework-free, so every rule here is unit-tested without React or a network.
 *
 * The one rule behind all of it: a Realtime event is a NUDGE, never state. It carries no match data, and nothing it
 * says is ever applied to the screen. It can only make the client re-read the authoritative match through the same
 * guarded read that polling uses. The server's match view stays the only source of truth (Specification v3, section 13).
 */

/**
 *  - off: no Realtime for this match (not configured, refused, or not open). Polling runs exactly as before.
 *  - connecting: opened, not yet confirmed. Polling runs exactly as before.
 *  - healthy: the private channel is confirmed SUBSCRIBED. The only state that slows polling.
 *  - degraded: the channel dropped or errored. Polling is back at its existing cadence and backoff.
 */
export type RealtimeStatus = "off" | "connecting" | "healthy" | "degraded";

/** Whether the channel is confirmed SUBSCRIBED right now. */
export const isRealtimeConfirmed = (status: RealtimeStatus): boolean => status === "healthy";

export interface MatchRealtimeHandlers {
  /** Every change of status. */
  onStatus(status: RealtimeStatus): void;
  /** The channel was confirmed SUBSCRIBED (first connect and every reconnect). The caller does one catch-up read. */
  onSubscribed(): void;
  /** An accepted nudge: a de-duplicated poke from the opponent, or the opponent's presence leaving. Carries no data. */
  onNudge(): void;
  /** Whether the opponent is connected. Null means unknown (our own connection is not healthy). Display only. */
  onPresence(opponentPresent: boolean | null): void;
}

export interface MatchRealtimeSession {
  /** Tells the opponent to re-read. Sent only while healthy, only after this player's own action succeeded. */
  poke(): void;
  close(): void;
}

export interface RealtimeAdapter {
  open(args: { matchId: string; seat: Seat }, handlers: MatchRealtimeHandlers): MatchRealtimeSession;
}

// ----------------------------------------------------------------------------- events

export interface PokePayload {
  v: 1;
  /** The match this poke is about. */
  m: string;
  /** The sender's seat. */
  s: Seat;
  /** A random id for the sender's connection, so a counter reset after a reload is not mistaken for a replay. */
  sid: string;
  /** Per-connection counter, starting at 1. */
  n: number;
}

const SID = /^[A-Za-z0-9-]{4,64}$/;

/** Strict parse. Anything that is not exactly a version-1 poke is dropped. Extra fields are ignored, never read. */
export function parsePoke(raw: unknown): PokePayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r["v"] !== 1) return null;
  if (typeof r["m"] !== "string" || r["m"].length === 0 || r["m"].length > 64) return null;
  if (r["s"] !== 1 && r["s"] !== 2) return null;
  if (typeof r["sid"] !== "string" || !SID.test(r["sid"])) return null;
  const n = r["n"];
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return null;
  return { v: 1, m: r["m"], s: r["s"], sid: r["sid"], n };
}

export interface EventGate {
  /** True only for a well-formed poke from the opponent about this match that is newer than any seen from that connection. */
  accept(event: PokePayload | null, matchId: string, mySeat: Seat): boolean;
}

/** Duplicate and order protection. Remembers the highest counter per sender connection, for a bounded number of connections. */
export function createEventGate(maxSessions = 8): EventGate {
  const last = new Map<string, number>();
  return {
    accept(event, matchId, mySeat) {
      if (!event || event.m !== matchId || event.s === mySeat) return false;
      const seen = last.get(event.sid);
      if (seen !== undefined && event.n <= seen) return false;
      last.delete(event.sid);
      last.set(event.sid, event.n);
      while (last.size > maxSessions) {
        const oldest = last.keys().next();
        if (oldest.done) break;
        last.delete(oldest.value);
      }
      return true;
    },
  };
}

// ----------------------------------------------------------------------------- channel status

const AUTHORIZATION = /unauthori[sz]ed|permission|forbidden|not allowed|policy/i;

/**
 * Maps an SDK subscribe status to a RealtimeStatus. Only SUBSCRIBED is healthy. An authorization refusal is "off", so
 * the caller stops retrying a channel the server will not allow. Every other failure, and every unknown value, is
 * "degraded", which can never slow polling.
 */
export function classifyChannelStatus(status: string, errorMessage?: string): RealtimeStatus {
  if (status === "SUBSCRIBED") return "healthy";
  if (status === "CHANNEL_ERROR" && errorMessage !== undefined && AUTHORIZATION.test(errorMessage)) return "off";
  return "degraded";
}

// ----------------------------------------------------------------------------- nudge throttle

export const NUDGE_MIN_GAP_MS = 1_000;
/**
 * At most this many nudge-driven reads per minute. Reads share the server's match_status limit (120 per 60 s) with the
 * 4 s healthy poll (15 per minute) and the player's own refresh after a refused submit, so the worst case stays well inside it.
 */
export const NUDGE_MAX_PER_MINUTE = 30;
const WINDOW_MS = 60_000;

export interface NudgeTimers {
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timerId: unknown): void;
}

const REAL_TIMERS: NudgeTimers = {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timerId) => clearTimeout(timerId as ReturnType<typeof setTimeout>),
};

export interface NudgeController {
  /** Ask for one authoritative read. Bursts collapse; the read is throttled. */
  nudge(): void;
  dispose(): void;
}

/**
 * Turns nudges into reads: at most one read in flight, a minimum gap between starts, and a per-minute cap. A burst
 * leaves one leading read and one trailing read. While `blocked()` (a rate limit is active) a nudge is dropped.
 * Only nudge-driven reads go through here. The player's own actions and their authoritative answers never do.
 */
export function createNudgeController(options: {
  read: () => Promise<unknown>;
  blocked?: () => boolean;
  timers?: NudgeTimers;
  minGapMs?: number;
  maxPerMinute?: number;
}): NudgeController {
  const timers = options.timers ?? REAL_TIMERS;
  const gap = options.minGapMs ?? NUDGE_MIN_GAP_MS;
  const cap = options.maxPerMinute ?? NUDGE_MAX_PER_MINUTE;
  const blocked = options.blocked ?? (() => false);
  const starts: number[] = [];
  let lastStart = Number.NEGATIVE_INFINITY;
  let running = false;
  let pending = false;
  let timer: unknown = null;
  let disposed = false;

  function waitMs(t: number): number {
    while (starts.length > 0 && t - (starts[0] as number) >= WINDOW_MS) starts.shift();
    let wait = Math.max(0, lastStart + gap - t);
    if (starts.length >= cap) wait = Math.max(wait, (starts[0] as number) + WINDOW_MS - t);
    return wait;
  }

  function begin(t: number): void {
    pending = false;
    running = true;
    lastStart = t;
    starts.push(t);
    let work: Promise<unknown>;
    try {
      work = Promise.resolve(options.read());
    } catch {
      work = Promise.resolve();
    }
    void work.catch(() => undefined).finally(() => {
      running = false;
      schedule();
    });
  }

  function schedule(): void {
    if (disposed || running || !pending || timer !== null) return;
    if (blocked()) {
      pending = false;
      return;
    }
    const t = timers.now();
    const wait = waitMs(t);
    if (wait <= 0) {
      begin(t);
      return;
    }
    timer = timers.setTimer(() => {
      timer = null;
      schedule();
    }, wait);
  }

  return {
    nudge() {
      if (disposed) return;
      pending = true;
      schedule();
    },
    dispose() {
      disposed = true;
      pending = false;
      if (timer !== null) timers.clearTimer(timer);
      timer = null;
    },
  };
}
