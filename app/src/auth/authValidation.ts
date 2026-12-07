/**
 * Email, password and display-name rules. PURE and testable in Node. The rules here are the only client-side
 * checks; the database and Supabase Auth enforce their own rules too.
 */
export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound in BYTES: bcrypt, used by Supabase Auth, ignores bytes past 72. */
export const PASSWORD_MAX_BYTES = 72;
export const DISPLAY_NAME_MAX_LENGTH = 40;

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trims and lowercases. Email addresses are compared case-insensitively in practice. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): Validation<string> {
  const email = normalizeEmail(raw);
  if (email === "") return { ok: false, error: "Enter your email address." };
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  return { ok: true, value: email };
}

/** The password is NOT trimmed or altered: whitespace is part of the secret the user chose. */
export function validatePassword(password: string): Validation<string> {
  if (password.trim() === "") return { ok: false, error: "Enter a password." };
  if (Array.from(password).length < PASSWORD_MIN_LENGTH) {
    return { ok: false, error: `Use at least ${PASSWORD_MIN_LENGTH} characters.` };
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return { ok: false, error: "This password is too long. Use a shorter password." };
  }
  return { ok: true, value: password };
}

/** Trims, then keeps at most 40 characters (code points, so emoji are not split). */
export function normalizeDisplayName(raw: string): string {
  return Array.from(raw.trim()).slice(0, DISPLAY_NAME_MAX_LENGTH).join("");
}

export function validateDisplayName(raw: string): Validation<string> {
  const name = normalizeDisplayName(raw);
  if (name === "") return { ok: false, error: "Enter a display name." };
  return { ok: true, value: name };
}
