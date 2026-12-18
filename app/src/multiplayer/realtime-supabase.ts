import type { Seat } from "./protocol.ts";
import {
  classifyChannelStatus, createEventGate, parsePoke,
  type MatchRealtimeHandlers, type MatchRealtimeSession, type RealtimeAdapter, type RealtimeStatus,
} from "./realtime-core.ts";

/**
 * The Supabase implementation of the Realtime adapter. It reuses the existing Supabase client and opens ONE private
 * channel per open match, `match:<matchId>`, used for two things only:
 *  - presence, whose payload is exactly `{ seat }`: no user id, name or handle, and the presence key stays the SDK's random one;
 *  - a content-free `poke`, which only asks the opponent to re-read the authoritative match.
 * The channel is always private. If the server refuses it (no authorization policy), the status becomes "off" and the
 * app keeps polling exactly as before. Nothing here reads or writes a table or calls an RPC.
 */

/** The part of a Supabase channel this adapter uses. The real channel satisfies it structurally. */
export interface RealtimeChannelLike {
  on(type: string, filter: Record<string, unknown>, callback: (payload: any) => void): RealtimeChannelLike;
  subscribe(callback: (status: string, error?: Error) => void): unknown;
  track(payload: Record<string, unknown>): PromiseLike<unknown>;
  send(args: { type: "broadcast"; event: string; payload: unknown }): PromiseLike<unknown>;
  presenceState(): Record<string, unknown>;
}

/** The part of the Supabase client this adapter uses. */
export interface RealtimeClientLike {
  channel(
    topic: string,
    options: { config: { private: boolean; broadcast: { self: boolean; ack: boolean }; presence: { enabled: boolean } } },
  ): RealtimeChannelLike;
  removeChannel(channel: RealtimeChannelLike): PromiseLike<unknown>;
}

export interface AdapterEnvironment {
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timerId: unknown): void;
  randomId(): string;
}

const REAL_ENVIRONMENT: AdapterEnvironment = {
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timerId) => clearTimeout(timerId as ReturnType<typeof setTimeout>),
  randomId: () => globalThis.crypto.randomUUID(),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The opponent is only shown as gone after this long, so a quick reconnect does not flicker. The leave still nudges a read at once. */
export const PRESENCE_ABSENT_DELAY_MS = 750;
export const POKE_EVENT = "poke";

export const matchTopic = (matchId: string): string => `match:${matchId}`;

const NO_SESSION: MatchRealtimeSession = { poke() {}, close() {} };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** True when any presence entry says it is the given seat. Reads only `seat`; every other field is ignored. */
function seatPresent(state: Record<string, unknown>, seat: Seat): boolean {
  for (const entries of Object.values(state)) {
    if (!Array.isArray(entries)) continue;
    if (entries.some((e) => isRecord(e) && e["seat"] === seat)) return true;
  }
  return false;
}

export function createSupabaseRealtimeAdapter(client: RealtimeClientLike, environment: Partial<AdapterEnvironment> = {}): RealtimeAdapter {
  const env: AdapterEnvironment = { ...REAL_ENVIRONMENT, ...environment };

  return {
    open({ matchId, seat }, handlers: MatchRealtimeHandlers): MatchRealtimeSession {
      if (!UUID.test(matchId)) {
        handlers.onStatus("off");
        return NO_SESSION;
      }
      const other: Seat = seat === 1 ? 2 : 1;
      const sid = env.randomId();
      const gate = createEventGate();
      let closed = false;
      let status: RealtimeStatus = "connecting";
      let seq = 0;
      let present: boolean | null = null;
      let absentTimer: unknown = null;
      let channel: RealtimeChannelLike;

      handlers.onStatus("connecting");
      try {
        channel = client.channel(matchTopic(matchId), {
          config: { private: true, broadcast: { self: false, ack: false }, presence: { enabled: true } },
        });
      } catch {
        handlers.onStatus("off");
        return NO_SESSION;
      }

      const setStatus = (next: RealtimeStatus) => {
        if (status === next) return;
        status = next;
        handlers.onStatus(next);
      };
      const emitPresence = (next: boolean | null) => {
        if (present === next) return;
        present = next;
        handlers.onPresence(next);
      };
      const clearAbsent = () => {
        if (absentTimer !== null) env.clearTimer(absentTimer);
        absentTimer = null;
      };
      const release = () => {
        try {
          void Promise.resolve(client.removeChannel(channel)).catch(() => undefined);
        } catch {
          /* the channel is already gone */
        }
      };

      /** Presence is shown only while our own connection is confirmed, and an absence is confirmed after a short delay. */
      const syncPresence = () => {
        if (closed || status !== "healthy") return;
        if (seatPresent(channel.presenceState(), other)) {
          clearAbsent();
          emitPresence(true);
        } else if (present !== true) {
          emitPresence(false);
        } else if (absentTimer === null) {
          absentTimer = env.setTimer(() => {
            absentTimer = null;
            if (closed || status !== "healthy") return;
            if (!seatPresent(channel.presenceState(), other)) emitPresence(false);
          }, PRESENCE_ABSENT_DELAY_MS);
        }
      };

      channel
        .on("broadcast", { event: POKE_EVENT }, (message) => {
          if (closed) return;
          const event = parsePoke(isRecord(message) ? message["payload"] : undefined);
          if (gate.accept(event, matchId, seat)) handlers.onNudge();
        })
        .on("presence", { event: "sync" }, () => syncPresence())
        .on("presence", { event: "leave" }, (message) => {
          if (closed) return;
          const left = isRecord(message) ? message["leftPresences"] : undefined;
          if (Array.isArray(left) && left.some((e) => isRecord(e) && e["seat"] === other)) handlers.onNudge();
          syncPresence();
        })
        .subscribe((raw, error) => {
          if (closed) return;
          const next = classifyChannelStatus(raw, error?.message);
          if (next === "healthy") {
            // A repeated SUBSCRIBED on a connection that is already confirmed is not a reconnect: no second catch-up read.
            if (status === "healthy") return;
            setStatus("healthy");
            try {
              void Promise.resolve(channel.track({ seat })).catch(() => undefined);
            } catch {
              /* presence is informational; the match does not depend on it */
            }
            handlers.onSubscribed();
            return;
          }
          clearAbsent();
          emitPresence(null);
          setStatus(next);
          // The server refused the channel: stop the SDK retrying it. Polling carries on exactly as before.
          if (next === "off") {
            closed = true;
            release();
          }
        });

      return {
        poke() {
          if (closed || status !== "healthy") return;
          seq += 1;
          try {
            void Promise.resolve(channel.send({ type: "broadcast", event: POKE_EVENT, payload: { v: 1, m: matchId, s: seat, sid, n: seq } })).catch(() => undefined);
          } catch {
            /* a lost poke only means the opponent's polling finds the change instead */
          }
        },
        close() {
          if (closed) return;
          closed = true;
          clearAbsent();
          release();
        },
      };
    },
  };
}
