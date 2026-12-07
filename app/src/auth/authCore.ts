/**
 * Auth result handling. PURE: it takes plain values, so the provider's decisions are testable in Node.
 * Messages are deliberately generic: they never reveal whether an email address already has an account.
 */
export type AuthErrorKind = "invalid_credentials" | "email_not_confirmed" | "rate_limited" | "network" | "weak_password" | "generic";

export const AUTH_ERROR_MESSAGES: Record<AuthErrorKind, string> = {
  invalid_credentials: "Email or password is incorrect.",
  email_not_confirmed: "Confirm your email address first. Check your inbox for the confirmation link.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
  network: "Could not reach the server. Check your connection and try again.",
  weak_password: "That password is not accepted. Choose a longer, less common password.",
  generic: "Something went wrong. Try again.",
};

/** The fields of an auth error the classifier reads. Only the message and status are used, never any token. */
export interface AuthErrorLike {
  message?: string;
  status?: number;
  code?: string;
}

export function classifyAuthError(err: AuthErrorLike | null | undefined): AuthErrorKind {
  if (!err) return "generic";
  const msg = (err.message ?? "").toLowerCase();
  const code = (err.code ?? "").toLowerCase();
  if (err.status === 429 || code === "over_request_rate_limit" || msg.includes("rate limit") || msg.includes("too many")) return "rate_limited";
  if (code === "email_not_confirmed" || msg.includes("email not confirmed")) return "email_not_confirmed";
  if (code === "invalid_credentials" || msg.includes("invalid login credentials")) return "invalid_credentials";
  if (code === "weak_password" || msg.includes("password should be at least")) return "weak_password";
  if (msg.includes("failed to fetch") || msg.includes("network") || msg.includes("networkerror")) return "network";
  return "generic";
}

export type AuthOutcome =
  | { kind: "signed-in" }
  | { kind: "confirmation-pending" }
  | { kind: "signed-out" }
  | { kind: "error"; message: string };

/** Sign-up result. With email confirmation on, a user with NO session is a pending confirmation, not a failure. */
export function signUpOutcome(data: { user: unknown; session: unknown } | null, error: AuthErrorLike | null): AuthOutcome {
  if (error) return { kind: "error", message: AUTH_ERROR_MESSAGES[classifyAuthError(error)] };
  if (data?.session) return { kind: "signed-in" };
  if (data?.user) return { kind: "confirmation-pending" };
  return { kind: "error", message: AUTH_ERROR_MESSAGES.generic };
}

export function signInOutcome(data: { session: unknown } | null, error: AuthErrorLike | null): AuthOutcome {
  if (error) return { kind: "error", message: AUTH_ERROR_MESSAGES[classifyAuthError(error)] };
  if (data?.session) return { kind: "signed-in" };
  return { kind: "error", message: AUTH_ERROR_MESSAGES.generic };
}

export type SessionStatus = "signed-in" | "signed-out";

export function sessionStatus(session: unknown | null): SessionStatus {
  return session ? "signed-in" : "signed-out";
}
