import type { MatchView } from "./protocol.ts";
import type { MultiplayerService, ServiceError, SubmitValue } from "./service.ts";
import { TALLY_MAX } from "./match-logic.ts";

/**
 * The only path that sends a score. A score is sent when the player presses Submit and never otherwise: not on mount,
 * not after a reload, not on a re-render, not on a reconnect. There is no retry budget and no timer here. One request
 * at a time: a second press while one is in flight is ignored. Server idempotency handles the rest (the same score again
 * is "recorded"; a different score after one is stored is "already_submitted").
 *
 * Framework-free, so it is unit-tested without React.
 */

export const SUBMIT_TIMEOUT_MS = 12_000;

export type RefusedStatus = Exclude<SubmitValue["status"], "recorded">;

export type SubmitOutcome =
  | { kind: "recorded"; match: MatchView }
  /** The server answered but did not record this score. `match` is the refreshed authoritative view when it could be read. */
  | { kind: "refused"; status: RefusedStatus; match: MatchView | null }
  /** The request failed or timed out. The outcome on the server is UNKNOWN; resending the same score is safe. */
  | { kind: "failed"; error: ServiceError }
  /** A request was already running: this press was ignored. */
  | { kind: "in_flight" }
  /** Not inside the grace period, or already submitted: nothing was sent. */
  | { kind: "not_allowed" };

export interface ConfirmInput {
  matchId: string;
  /** The score the player is confirming: exactly the count on screen at the press. */
  reps: number;
  /** Whether the screen is in the grace period with no recorded score. */
  allowed: boolean;
}

export interface SubmitController {
  readonly inFlight: boolean;
  confirm(input: ConfirmInput): Promise<SubmitOutcome>;
}

export interface SubmitControllerOptions {
  timeoutMs?: number;
  onChange?: (inFlight: boolean) => void;
}

type Timed<T> = { timedOut: false; value: T } | { timedOut: true };

function withTimeout<T>(work: Promise<T>, ms: number): Promise<Timed<T>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

const REFRESH_AFTER: ReadonlySet<RefusedStatus> = new Set(["already_submitted", "too_early", "too_late", "forfeited"]);

export function createSubmitController(
  service: Pick<MultiplayerService, "submitResult" | "getMatch">,
  options: SubmitControllerOptions = {},
): SubmitController {
  const timeoutMs = options.timeoutMs ?? SUBMIT_TIMEOUT_MS;
  let busy = false;

  async function run(matchId: string, reps: number): Promise<SubmitOutcome> {
    const r = await service.submitResult(matchId, reps);
    if (!r.ok) return { kind: "failed", error: r.error };
    if (r.value.status === "recorded") return { kind: "recorded", match: r.value.match };
    const status: RefusedStatus = r.value.status;
    let match: MatchView | null = null;
    if (REFRESH_AFTER.has(status)) {
      const v = await service.getMatch(matchId);
      if (v.ok && v.value.status === "ok") match = v.value.match;
    }
    return { kind: "refused", status, match };
  }

  return {
    get inFlight() {
      return busy;
    },
    async confirm({ matchId, reps, allowed }) {
      if (!allowed) return { kind: "not_allowed" };
      if (!Number.isInteger(reps) || reps < 0 || reps > TALLY_MAX) {
        return { kind: "refused", status: "invalid_reps", match: null };
      }
      if (busy) return { kind: "in_flight" };
      busy = true;
      options.onChange?.(true);
      try {
        const timed = await withTimeout(run(matchId, reps), timeoutMs);
        if (timed.timedOut) return { kind: "failed", error: { kind: "network", message: "The request timed out." } };
        return timed.value;
      } catch (e) {
        return { kind: "failed", error: { kind: "network", message: e instanceof Error ? e.message : "request failed" } };
      } finally {
        busy = false;
        options.onChange?.(false);
      }
    },
  };
}

// ----------------------------------------------------------------------------- what the player is told

export interface SubmitNotice {
  tone: "info" | "warn" | "error";
  text: string;
}

/** The message for a server answer to a submission. Nothing for a recorded score: the screen moves on by itself. */
export function submissionNotice(outcome: SubmitOutcome): SubmitNotice | null {
  switch (outcome.kind) {
    case "recorded":
    case "in_flight":
    case "not_allowed":
      return null;
    case "failed": {
      const e = outcome.error;
      if (e.kind === "rate_limited") {
        return { tone: "warn", text: `Too many requests. Wait ${e.retryAfterSeconds} s, then press Submit again. Your score was not changed.` };
      }
      return {
        tone: "warn",
        text: "We could not confirm your submission. Check your connection, then press Submit again. Sending the same score twice is safe.",
      };
    }
    case "refused":
      switch (outcome.status) {
        case "already_submitted": {
          const kept = outcome.match?.me.reps;
          return {
            tone: "warn",
            text: kept != null
              ? `A score of ${kept} was already recorded for you. The server accepts one score per match, so it stands.`
              : "A different score was already recorded for you. The server accepts one score per match, so it stands.",
          };
        }
        case "too_early":
          return { tone: "info", text: "The server says the race has not ended yet. Wait a moment, then press Submit again." };
        case "too_late":
          return { tone: "error", text: "The submission window closed before your score arrived, so no score was recorded for you." };
        case "forfeited":
          return { tone: "error", text: "You left this match, so no score can be submitted." };
        case "not_participant":
          return { tone: "error", text: "You are not a player in this match." };
        case "invalid_reps":
          return { tone: "error", text: `A score must be a whole number from 0 to ${TALLY_MAX}.` };
      }
  }
}
