/**
 * Email-confirmation redirect helpers. PURE and testable in Node.
 *
 * The Supabase SDK (implicit flow) returns the user to the page named in `emailRedirectTo`. On success the session
 * arrives in the URL hash and the SDK signs the user in. On failure the SDK leaves error parameters in the URL.
 * Text from the URL is NEVER shown to the user: it can be written by anyone who crafts a link. Only a fixed set of
 * messages below is displayed, chosen from a short list of recognised outcomes.
 */
import { ACCOUNT_PATH } from "../nav.ts";

/** Where the confirmation link should return to, or null when the origin is not a normal web origin. */
export function confirmationRedirectUrl(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${ACCOUNT_PATH}`;
  } catch {
    return null;
  }
}

export type RedirectProblem = "expired" | "invalid";
export type AuthRedirectInfo = { kind: "confirmed" } | { kind: "problem"; problem: RedirectProblem } | null;

export const REDIRECT_PROBLEM_MESSAGES: Record<RedirectProblem, string> = {
  expired: "That confirmation link has expired or was already used. If you have confirmed, sign in. Otherwise sign up again with the same email to get a new link.",
  invalid: "That link could not be used. Sign in, or sign up again to get a new confirmation email.",
};

const paramsOf = (raw: string, prefix: string) => new URLSearchParams(raw.startsWith(prefix) ? raw.slice(prefix.length) : raw);

/** Reads the URL hash and query string once, on arrival. Returns only a recognised outcome, never URL text. */
export function parseAuthRedirect(hash: string, search: string): AuthRedirectInfo {
  const fromHash = paramsOf(hash, "#");
  const fromSearch = paramsOf(search, "?");
  const get = (key: string) => fromHash.get(key) ?? fromSearch.get(key);

  if (get("error") || get("error_code") || get("error_description")) {
    return { kind: "problem", problem: get("error_code") === "otp_expired" ? "expired" : "invalid" };
  }
  if (fromHash.get("access_token") && fromHash.get("type") === "signup") return { kind: "confirmed" };
  return null;
}
