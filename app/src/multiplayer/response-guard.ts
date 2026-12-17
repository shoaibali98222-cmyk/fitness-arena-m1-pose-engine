/**
 * Orders the answers of the read requests (restore, queue poll, match poll, check for a match) against each other and
 * against the player's own authoritative actions (join, leave, submit). Answers can arrive in any order and the
 * network cannot be cancelled, so an answer is only shown when nothing newer has been shown since its request was sent.
 *
 *  - Reads are numbered when they are sent. When a read is applied, every read sent before it is older and is dropped.
 *  - An action's answer is applied by the caller, then calls `supersede()`: every read sent so far (including any
 *    still on the way) predates that answer and is dropped. Action answers are never dropped here. They are the
 *    authoritative result of something the server already did, so the reducer decides them by what the match view says.
 *
 * Framework-free, so it is unit-tested without React.
 */

export interface ResponseGuard {
  /**
   * Sends a read and hands its answer to `apply` only if it is still the newest thing known. Returns whether it was
   * applied. `apply` runs synchronously right after the check, so nothing can slip in between.
   */
  read<T>(run: () => Promise<T>, apply: (answer: T) => void): Promise<boolean>;
  /** An authoritative answer has just been applied: every read sent before this moment is now older than the screen. */
  supersede(): void;
}

export function createResponseGuard(): ResponseGuard {
  /** The number given to the most recently sent read. */
  let sent = 0;
  /** Reads numbered at or below this are older than what is already shown. */
  let floor = 0;
  return {
    async read(run, apply) {
      const ticket = ++sent;
      const answer = await run();
      if (ticket <= floor) return false;
      floor = ticket;
      apply(answer);
      return true;
    },
    supersede() {
      floor = sent;
    },
  };
}
