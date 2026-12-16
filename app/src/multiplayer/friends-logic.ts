import type { ChallengeItem, ChallengeStatus } from "./friends-protocol.ts";
import type { ServiceError } from "./service.ts";

/**
 * Pure friend-challenge rules: effective status, expiry countdown, grouping, and the wording of every server answer.
 * No React and no network, so every rule here is unit-tested.
 */

export type NoticeTone = "success" | "info" | "warn" | "error";
export interface Notice {
  tone: NoticeTone;
  text: string;
}

const notice = (tone: NoticeTone, text: string): Notice => ({ tone, text });

// ----------------------------------------------------------------------------- expiry and grouping

/** Whole seconds until expiry on the server clock, never negative. */
export function secondsUntil(expiresAtIso: string, serverNowMs: number): number {
  const t = Date.parse(expiresAtIso);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.ceil((t - serverNowMs) / 1000));
}

/** "4:32". */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * What the screen treats a challenge as. A pending challenge whose expiry has passed on the server clock is expired:
 * it can no longer be accepted or cancelled. The server still decides on every action; this only stops offering
 * buttons that would be refused. Terminal statuses are never changed.
 */
export function effectiveStatus(item: Pick<ChallengeItem, "status" | "expiresAt">, serverNowMs: number): ChallengeStatus {
  if (item.status === "pending" && secondsUntil(item.expiresAt, serverNowMs) === 0) return "expired";
  return item.status;
}

export interface ChallengeGroups {
  incoming: ChallengeItem[];
  outgoing: ChallengeItem[];
  /** Everything no longer pending, newest first, capped so the list stays short. */
  recent: ChallengeItem[];
}

export const RECENT_LIMIT = 5;

export function groupChallenges(items: readonly ChallengeItem[], serverNowMs: number): ChallengeGroups {
  const incoming: ChallengeItem[] = [];
  const outgoing: ChallengeItem[] = [];
  const recent: ChallengeItem[] = [];
  for (const item of items) {
    if (effectiveStatus(item, serverNowMs) === "pending") (item.direction === "received" ? incoming : outgoing).push(item);
    else recent.push(item);
  }
  return { incoming, outgoing, recent: recent.slice(0, RECENT_LIMIT) };
}

/**
 * Outgoing challenges that were pending in the previous list and are accepted now. The challenger learns about the
 * match this way and then asks the server for it. Challenges that were already accepted are not reported again.
 */
export function newlyAcceptedOutgoing(previous: readonly ChallengeItem[] | null, next: readonly ChallengeItem[]): ChallengeItem[] {
  if (!previous) return [];
  const wasPending = new Set(previous.filter((p) => p.direction === "sent" && p.status === "pending").map((p) => p.challengeId));
  return next.filter((n) => n.direction === "sent" && n.status === "accepted" && wasPending.has(n.challengeId));
}

/** Seconds until the next list refresh: quick while an outgoing challenge waits for an answer, relaxed otherwise. */
export function listPollDelayMs(hasOutgoingPending: boolean, failures: number, retryAfterSeconds: number): number {
  const base = hasOutgoingPending ? 3_000 : 8_000;
  const backoff = failures > 0 ? Math.min(30_000, base * 2 ** Math.min(failures, 4)) : base;
  return Math.max(backoff, retryAfterSeconds * 1000);
}

export function otherName(item: Pick<ChallengeItem, "otherDisplayName">): string {
  const n = item.otherDisplayName?.trim();
  return n ? n : "Unknown player";
}

export const STATUS_LABEL: Record<ChallengeStatus, string> = {
  pending: "Pending",
  accepted: "Accepted",
  declined: "Declined",
  expired: "Expired",
  cancelled: "Cancelled",
};

// ----------------------------------------------------------------------------- wording for every server answer

/** A failed request. Internal messages are never shown. */
export function errorNotice(error: ServiceError): Notice {
  if (error.kind === "rate_limited") return notice("warn", `Too many requests. Try again in ${error.retryAfterSeconds} s.`);
  if (error.kind === "network") return notice("warn", "Could not reach the server. Check your connection and try again.");
  return notice("error", "Something unexpected happened. Please try again.");
}

export const HANDLE_NOTICE = {
  ok: (handle: string) => notice("success", `Your username is now @${handle}.`),
  invalid_handle: notice("error", "That username is not valid. Use 3 to 20 lowercase letters, numbers or underscores."),
  reserved_handle: notice("error", "That username is reserved. Choose another one."),
  handle_taken: notice("error", "That username is already taken. Choose another one."),
  not_found: notice("error", "Your profile could not be found. Try signing out and in again."),
} as const;

export const FIND_NOTICE = {
  not_found: notice("info", "No player has that username."),
  invalid_handle: notice("error", "That is not a valid username. Use 3 to 20 lowercase letters, numbers or underscores."),
} as const;

export const SEND_NOTICE = {
  sent: notice("success", "Challenge sent. It stays open until it expires or is answered."),
  already_pending_from_caller: notice("info", "You already have a pending challenge with this player."),
  already_pending_from_target: notice("info", "This player already challenged you. Accept or decline it below."),
  busy: notice("warn", "You are in a match or searching in Quick Play. Finish or leave it before challenging someone."),
  unavailable: notice("warn", "That player is in a match right now. Try again later."),
  not_found: notice("error", "That player could not be found."),
  invalid_target: notice("error", "You cannot challenge yourself."),
} as const;

export const RESPOND_NOTICE = {
  declined: notice("info", "Challenge declined."),
  expired: notice("warn", "That challenge has expired."),
  cancelled: notice("info", "That challenge was cancelled."),
  busy: notice("warn", "You or the challenger is in a match already, so the challenge could not start. It stays open until it expires."),
  not_found: notice("error", "That challenge no longer exists."),
} as const;

export const CANCEL_NOTICE = {
  cancelled: notice("info", "Challenge cancelled."),
  expired: notice("warn", "That challenge had already expired."),
  already_responded: notice("info", "That challenge was already answered."),
  not_found: notice("error", "That challenge no longer exists."),
} as const;
