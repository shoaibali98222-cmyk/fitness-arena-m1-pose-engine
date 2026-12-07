/**
 * Supabase configuration parsing. PURE: no environment access, no SDK import, so it is testable in Node.
 * Only the project URL and the PUBLISHABLE key are accepted. A secret or service-role key is refused outright,
 * because it must never reach browser code.
 */
export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

export type ConfigResult =
  | { ok: true; config: SupabaseConfig }
  | { ok: false; reason: "missing" | "invalid_url" | "invalid_key" | "secret_key_refused" };

/** Decodes the `role` claim of a legacy JWT-style key, without verifying it. Returns null if not a JWT. */
export function jwtRole(key: string): string | null {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

export function parseSupabaseConfig(url: unknown, key: unknown): ConfigResult {
  if (typeof url !== "string" || url.trim() === "" || typeof key !== "string" || key.trim() === "") {
    return { ok: false, reason: "missing" };
  }
  const trimmedKey = key.trim();
  // Secret keys in the current format start with "sb_secret_"; legacy service-role keys are JWTs with role "service_role".
  if (trimmedKey.startsWith("sb_secret_") || jwtRole(trimmedKey) === "service_role") {
    return { ok: false, reason: "secret_key_refused" };
  }
  if (trimmedKey.length < 20) return { ok: false, reason: "invalid_key" };

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  const localDev = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && localDev)) {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: "invalid_url" };
  }
  return { ok: true, config: { url: parsed.origin, publishableKey: trimmedKey } };
}
