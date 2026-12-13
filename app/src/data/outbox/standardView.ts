/**
 * Wording for the result of a Standard submission. PURE. Nothing here grants anything: the text only reports what the
 * server confirmed. A pending, queued or rejected workout is always described as "not counted".
 */
import type { StandardOutcome } from "./standardSubmit.ts";

export type StandardUi = "submitting" | StandardOutcome;
export type Tone = "success" | "warning" | "error" | "info";

export interface StandardNote {
  chip: string;
  tone: Tone;
  text: string;
  /** True only when the server accepted the workout. Used to decide whether account statistics may change. */
  counted: boolean;
}

const REASONS: Record<string, string> = {
  duration_too_short: "it was too short",
  duration_too_long: "it ran too long",
  elapsed_too_long: "the session lasted too long",
  duration_exceeds_elapsed: "the active time was longer than the session",
  reps_over_limit: "the rep count was above the limit",
  rep_rate_too_high: "the rep rate was higher than is plausible",
  completed_in_future: "its end time was in the future",
  completed_too_old: "it was submitted too long after it finished",
  overlaps_accepted_workout: "it overlapped another accepted workout",
};

export function rejectionText(code: string | null): string {
  return code && REASONS[code] ? REASONS[code] : "it did not pass the server's checks";
}

export function describeStandard(ui: StandardUi | null): StandardNote | null {
  if (ui === null) return null;
  if (ui === "submitting") return { chip: "Awaiting server check", tone: "info", counted: false, text: "Sending to your account. It counts only after the server accepts it." };
  switch (ui.kind) {
    case "accepted":
      return { chip: "Accepted", tone: "success", counted: true, text: ui.persisted ? "Accepted by the server. It now counts in your account statistics." : "Accepted by the server. It now counts in your account statistics. It could not be stored on this device first." };
    case "rejected":
      return { chip: "Not accepted", tone: "warning", counted: false, text: `The server did not accept this workout because ${rejectionText(ui.reason)}. It does not count.` };
    case "queued":
      switch (ui.why) {
        case "signed_out": return { chip: "Waiting to send", tone: "warning", counted: false, text: "Saved on this device. It will be sent when you sign in to the account that did this workout." };
        case "other_account": return { chip: "Waiting to send", tone: "warning", counted: false, text: "Saved on this device for the account that did this workout. It is sent only when that account is signed in." };
        case "blocked": return { chip: "Not sent", tone: "error", counted: false, text: "Saved on this device but the server refused to take it. It does not count." };
        case "storage_error": return { chip: "Waiting to send", tone: "warning", counted: false, text: "Saved, but this browser's storage could not be read, so it was not sent yet." };
        default: return { chip: "Waiting to send", tone: "warning", counted: false, text: "Saved on this device. The server could not be reached, so it will retry automatically. It counts once the server accepts it." };
      }
    case "not_saved":
      return { chip: "Not saved", tone: "error", counted: false, text: "This workout could not be saved or sent, so it was not recorded. Check your connection and browser storage, then try again." };
  }
}

/**
 * The reward sentence for a Standard workout, derived only from the server outcome. PURE.
 * Accepted: the server's reward rules apply, so the text never says this screen granted anything.
 * Anything else: nothing is granted for this workout, and a workout still being checked is said to be pending.
 */
export function standardRewardsText(ui: StandardUi | null): string {
  if (ui === null) return "Nothing was sent to the server, so no XP, missions or achievements are granted for this workout.";
  if (ui === "submitting") return "No XP, missions or achievements are granted until the server accepts this workout.";
  if (ui.kind === "accepted") return "Accepted by the server. Any XP, missions or achievements from it are applied by the server's reward rules.";
  return "No XP, missions or achievements are granted for this workout.";
}
