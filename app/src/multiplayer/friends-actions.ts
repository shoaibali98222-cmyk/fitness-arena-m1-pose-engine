import { HANDLE_CHECK_MESSAGE, checkHandleInput, type FoundPlayer } from "./friends-protocol.ts";
import {
  CANCEL_NOTICE, FIND_NOTICE, HANDLE_NOTICE, RESPOND_NOTICE, SEND_NOTICE, errorNotice, type Notice,
} from "./friends-logic.ts";
import type { FriendsService } from "./friends-service.ts";
import type { MatchView } from "./protocol.ts";

/**
 * One function per player action. Each returns what the screen should do next; none holds state. The server's answer
 * is the only thing that changes the screen: nothing is assumed to have worked before the server says so.
 */

const err = (text: string): Notice => ({ tone: "error", text });

export interface HandleOutcome { notice: Notice; handle: string | null }
export interface SearchOutcome { notice: Notice | null; player: FoundPlayer | null; query: string | null }
export interface SendOutcome { notice: Notice; refresh: boolean; sent: boolean }
export interface RespondOutcome { notice: Notice | null; refresh: boolean; match: MatchView | null }
export interface CancelOutcome { notice: Notice; refresh: boolean }

export function createFriendsActions(service: FriendsService) {
  return {
    /** Format problems are caught here for instant feedback and never reach the server. Everything else is the server's call. */
    async saveHandle(input: string): Promise<HandleOutcome> {
      const check = checkHandleInput(input);
      if (!check.ok) return { notice: err(HANDLE_CHECK_MESSAGE[check.reason]), handle: null };
      const r = await service.setMyHandle(check.handle);
      if (!r.ok) return { notice: errorNotice(r.error), handle: null };
      if (r.value.status === "ok") return { notice: HANDLE_NOTICE.ok(r.value.handle), handle: r.value.handle };
      return { notice: HANDLE_NOTICE[r.value.status], handle: null };
    },

    async search(input: string): Promise<SearchOutcome> {
      const check = checkHandleInput(input);
      if (!check.ok) return { notice: err(HANDLE_CHECK_MESSAGE[check.reason]), player: null, query: null };
      const r = await service.findPlayerByHandle(check.handle);
      if (!r.ok) return { notice: errorNotice(r.error), player: null, query: null };
      if (r.value.status === "found") return { notice: null, player: r.value.player, query: check.handle };
      return { notice: FIND_NOTICE[r.value.status], player: null, query: check.handle };
    },

    async challenge(userId: string): Promise<SendOutcome> {
      const r = await service.sendChallenge(userId);
      if (!r.ok) return { notice: errorNotice(r.error), refresh: false, sent: false };
      const v = r.value;
      if (v.status === "sent") return { notice: SEND_NOTICE.sent, refresh: true, sent: true };
      if (v.status === "already_pending") {
        return { notice: v.direction === "from_caller" ? SEND_NOTICE.already_pending_from_caller : SEND_NOTICE.already_pending_from_target, refresh: true, sent: false };
      }
      return { notice: SEND_NOTICE[v.status], refresh: v.status === "busy" || v.status === "unavailable", sent: false };
    },

    async respond(challengeId: string, accept: boolean): Promise<RespondOutcome> {
      const r = await service.respondToChallenge(challengeId, accept);
      if (!r.ok) return { notice: errorNotice(r.error), refresh: false, match: null };
      const v = r.value;
      if (v.status === "accepted") return { notice: null, refresh: true, match: v.match };
      // busy leaves the challenge pending, so the list is still refreshed to show what the server holds.
      return { notice: RESPOND_NOTICE[v.status], refresh: true, match: null };
    },

    async cancel(challengeId: string): Promise<CancelOutcome> {
      const r = await service.cancelChallenge(challengeId);
      if (!r.ok) return { notice: errorNotice(r.error), refresh: false };
      return { notice: CANCEL_NOTICE[r.value.status], refresh: true };
    },
  };
}

export type FriendsActions = ReturnType<typeof createFriendsActions>;
