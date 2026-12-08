/**
 * View-model helpers for the Account screen and the shell's account entry. PURE and testable in Node (no React,
 * no Supabase). Form checks reuse the existing rules in authValidation.ts; the provider re-checks them again.
 */
import { normalizeDisplayName, validateDisplayName, validateEmail, validatePassword } from "./authValidation.ts";

// ---- Form validation (per-field, so errors can sit next to the right input) ----

export interface SignInInput { email: string; password: string }
export interface SignUpInput { name: string; email: string; password: string }

export type SignInCheck =
  | { ok: true; value: { email: string; password: string } }
  | { ok: false; errors: Partial<Record<keyof SignInInput, string>> };

export type SignUpCheck =
  | { ok: true; value: { name: string; email: string; password: string } }
  | { ok: false; errors: Partial<Record<keyof SignUpInput, string>> };

export function validateSignInForm(input: SignInInput): SignInCheck {
  const e = validateEmail(input.email);
  const passwordMissing = input.password === "";
  if (!e.ok || passwordMissing) {
    const errors: Partial<Record<keyof SignInInput, string>> = {};
    if (!e.ok) errors.email = e.error;
    if (passwordMissing) errors.password = "Enter your password.";
    return { ok: false, errors };
  }
  return { ok: true, value: { email: e.value, password: input.password } };
}

export function validateSignUpForm(input: SignUpInput): SignUpCheck {
  const n = validateDisplayName(input.name);
  const e = validateEmail(input.email);
  const p = validatePassword(input.password);
  if (!n.ok || !e.ok || !p.ok) {
    const errors: Partial<Record<keyof SignUpInput, string>> = {};
    if (!n.ok) errors.name = n.error;
    if (!e.ok) errors.email = e.error;
    if (!p.ok) errors.password = p.error;
    return { ok: false, errors };
  }
  return { ok: true, value: { name: n.value, email: e.value, password: p.value } };
}

// ---- Profile row (public.profiles, read-only here) ----

export type ProfileState =
  | { status: "loading" }
  | { status: "ready"; displayName: string | null }
  | { status: "missing" }
  | { status: "error" };

/** Maps a `select display_name ... maybeSingle()` result. No row is "missing", which is not the same as an error. */
export function profileStateFromResult(data: unknown, error: unknown): ProfileState {
  if (error) return { status: "error" };
  if (data === null || data === undefined) return { status: "missing" };
  if (typeof data !== "object") return { status: "error" };
  const name = (data as { display_name?: unknown }).display_name;
  return { status: "ready", displayName: typeof name === "string" && name.trim() !== "" ? name : null };
}

/** The name given at sign-up, as stored in the session's user metadata. Cleaned the same way the form cleans it. */
export function metadataDisplayName(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = (metadata as { display_name?: unknown }).display_name;
  if (typeof raw !== "string") return null;
  return normalizeDisplayName(raw) || null;
}

/** The profile row is the source of truth. The sign-up metadata is only a fallback while it loads or is missing. */
export function resolveDisplayName(profile: ProfileState, metadata: unknown): string | null {
  if (profile.status === "ready" && profile.displayName) return profile.displayName;
  return metadataDisplayName(metadata);
}

/** Text for the avatar: the display name, else the part of the email before the "@", else a placeholder. */
export function avatarName(displayName: string | null, email: string | null | undefined): string {
  if (displayName) return displayName;
  const local = (email ?? "").split("@")[0]?.trim();
  return local || "?";
}

// ---- Shell entry (sidebar footer and mobile top bar) ----

/** Same values as AuthStatus in AuthProvider.tsx. Declared here so this module stays free of React and Supabase. */
export type AccountAuthStatus = "loading" | "signed-out" | "signed-in" | "not-configured";

export interface AccountEntry {
  title: string;
  hint: string | null;
  /** Accessible name for the icon-only mobile link. */
  ariaLabel: string;
  /** When set, the shell shows initials of this name instead of the generic user icon. */
  initialsFrom: string | null;
}

export function accountEntry(status: AccountAuthStatus, displayName: string | null): AccountEntry {
  switch (status) {
    case "signed-in":
      return {
        title: displayName ?? "Account",
        hint: "Signed in",
        ariaLabel: displayName ? `Account: ${displayName}` : "Account",
        initialsFrom: displayName,
      };
    case "signed-out":
      return { title: "Sign in", hint: "Optional", ariaLabel: "Sign in", initialsFrom: null };
    default:
      return { title: "Account", hint: null, ariaLabel: "Account", initialsFrom: null };
  }
}

// ---- Dates ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "7 Dec 2026" in the device's time zone, or null for a missing or invalid timestamp. */
export function memberSinceLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
