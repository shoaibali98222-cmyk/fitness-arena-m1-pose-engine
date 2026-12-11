/**
 * Classifies a failed submission call. PURE. Only the SQLSTATE / PostgREST code, the HTTP status and a lowercase
 * message are looked at, and the result is a category, never the server's text.
 *
 *  duplicate      23505  (user_id, client_session_id) already exists: the workout was already submitted. Read its status.
 *  serialization  40001, 40P01: retry the same insert, it has not been decided.
 *  rate_limited   P0001 (the F5 limiter), HTTP 429: stop and back off. Every further insert would be refused too.
 *  auth           42501 (RLS or privilege), 401/403, expired or missing JWT: the session is not allowed to write this
 *                 row right now. Keep the entry; it is retried when the right user is signed in.
 *  permanent      constraint or data errors that a retry cannot fix (22xxx, 23xxx other than 23505, PGRST 400-class).
 *                 The entry is kept and marked blocked; it is never deleted by the client.
 *  transient      network failures, timeouts, 5xx, connection and resource errors. Retry later.
 *  unknown        anything else. Handled like transient: never discarded.
 */
export interface SubmissionError {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

export type ErrorCategory = "duplicate" | "serialization" | "rate_limited" | "auth" | "permanent" | "transient" | "unknown";

export function classifySubmissionError(err: SubmissionError | null | undefined): ErrorCategory {
  if (!err) return "unknown";
  const code = (err.code ?? "").toString().toUpperCase();
  const msg = (err.message ?? "").toString().toLowerCase();
  const status = typeof err.status === "number" ? err.status : null;

  if (code === "23505") return "duplicate";
  if (code === "40001" || code === "40P01") return "serialization";
  if (code === "P0001" || status === 429) return "rate_limited";
  if (code === "42501" || status === 401 || status === 403 || code === "PGRST301" || code === "PGRST302" || code === "PGRST303" || msg.includes("jwt")) return "auth";
  if (code.startsWith("08") || code.startsWith("53") || code.startsWith("57") || code === "PGRST000" || code === "PGRST001" || code === "PGRST002" || code === "PGRST003") return "transient";
  if (status !== null && (status >= 500 || status === 0 || status === 408)) return "transient";
  if (code.startsWith("22") || code.startsWith("23") || code === "PGRST102" || code === "PGRST100" || code === "PGRST204") return "permanent";
  if (code === "" && (msg.includes("failed to fetch") || msg.includes("network") || msg.includes("timeout") || msg.includes("load failed") || msg.includes("fetch"))) return "transient";
  return "unknown";
}

/** A short code stored on the entry for diagnostics. Never contains server text. */
export function errorCodeFor(err: SubmissionError | null | undefined, category: ErrorCategory): string {
  const code = (err?.code ?? "").toString().toUpperCase();
  return /^[0-9A-Z]{5}$/.test(code) || /^PGRST\d{3}$/.test(code) ? code : category;
}
