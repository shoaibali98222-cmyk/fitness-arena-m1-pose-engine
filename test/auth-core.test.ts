import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTH_ERROR_MESSAGES, classifyAuthError, sessionStatus, signInOutcome, signUpOutcome } from "../app/src/auth/authCore.ts";
import { jwtRole, parseSupabaseConfig } from "../app/src/auth/authConfig.ts";

/** Builds an unsigned JWT-shaped string with the given payload. It is never a real credential. */
const fakeJwt = (payload: object) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature-not-real`;

const PUBLISHABLE = "sb_publishable_TESTONLY0000000000";

test("configuration: missing or blank values are reported as missing, not guessed", () => {
  assert.deepEqual(parseSupabaseConfig(undefined, undefined), { ok: false, reason: "missing" });
  assert.deepEqual(parseSupabaseConfig("", PUBLISHABLE), { ok: false, reason: "missing" });
  assert.deepEqual(parseSupabaseConfig("https://x.supabase.co", "   "), { ok: false, reason: "missing" });
});

test("configuration: a publishable key and an https project URL are accepted and the URL is normalised to its origin", () => {
  const r = parseSupabaseConfig("https://abcd.supabase.co/", `  ${PUBLISHABLE}  `);
  assert.deepEqual(r, { ok: true, config: { url: "https://abcd.supabase.co", publishableKey: PUBLISHABLE } });
});

test("configuration: plain http is accepted only for localhost", () => {
  assert.equal(parseSupabaseConfig("http://127.0.0.1:54321", PUBLISHABLE).ok, true);
  assert.deepEqual(parseSupabaseConfig("http://example.com", PUBLISHABLE), { ok: false, reason: "invalid_url" });
});

test("configuration: URLs with credentials, query or fragment are refused", () => {
  assert.equal(parseSupabaseConfig("https://user:pass@abcd.supabase.co", PUBLISHABLE).ok, false);
  assert.equal(parseSupabaseConfig("https://abcd.supabase.co/?x=1", PUBLISHABLE).ok, false);
  assert.equal(parseSupabaseConfig("not a url", PUBLISHABLE).ok, false);
});

test("SECURITY: a secret key is refused in the current format", () => {
  assert.deepEqual(parseSupabaseConfig("https://abcd.supabase.co", "sb_secret_TESTONLY000000000000"), { ok: false, reason: "secret_key_refused" });
});

test("SECURITY: a legacy service-role JWT is refused, while an anon JWT is accepted", () => {
  const service = fakeJwt({ role: "service_role", iss: "supabase" });
  const anon = fakeJwt({ role: "anon", iss: "supabase" });
  assert.deepEqual(parseSupabaseConfig("https://abcd.supabase.co", service), { ok: false, reason: "secret_key_refused" });
  assert.equal(parseSupabaseConfig("https://abcd.supabase.co", anon).ok, true);
});

test("jwtRole reads the role claim and returns null for anything that is not a JWT", () => {
  assert.equal(jwtRole(fakeJwt({ role: "anon" })), "anon");
  assert.equal(jwtRole(PUBLISHABLE), null);
  assert.equal(jwtRole("a.b.c"), null, "a malformed payload is not a role");
});

test("classification: each known error maps to its generic category", () => {
  assert.equal(classifyAuthError({ message: "Invalid login credentials", status: 400 }), "invalid_credentials");
  assert.equal(classifyAuthError({ message: "Email not confirmed", status: 400 }), "email_not_confirmed");
  assert.equal(classifyAuthError({ message: "Password should be at least 12 characters", status: 422 }), "weak_password");
  assert.equal(classifyAuthError({ message: "anything", status: 429 }), "rate_limited");
  assert.equal(classifyAuthError({ message: "Failed to fetch" }), "network");
  assert.equal(classifyAuthError({ message: "something unexpected" }), "generic");
  assert.equal(classifyAuthError(null), "generic");
});

test("no classified message reveals whether an account exists", () => {
  for (const text of Object.values(AUTH_ERROR_MESSAGES)) {
    assert.doesNotMatch(text, /already|registered|exists|not found|no account/i, text);
  }
});

test("sign-up with a session is signed in", () => {
  assert.deepEqual(signUpOutcome({ user: { id: "u" }, session: { access_token: "x" } }, null), { kind: "signed-in" });
});

test("sign-up with a user but no session is a pending confirmation, NOT an error (email confirmation on)", () => {
  assert.deepEqual(signUpOutcome({ user: { id: "u" }, session: null }, null), { kind: "confirmation-pending" });
});

test("sign-up with an error or with nothing returned is an error with a generic message", () => {
  assert.deepEqual(signUpOutcome(null, { message: "Password should be at least 12 characters" }), { kind: "error", message: AUTH_ERROR_MESSAGES.weak_password });
  assert.deepEqual(signUpOutcome({ user: null, session: null }, null), { kind: "error", message: AUTH_ERROR_MESSAGES.generic });
});

test("sign-in: a session signs in, and an error is shown as a generic message", () => {
  assert.deepEqual(signInOutcome({ session: { access_token: "x" } }, null), { kind: "signed-in" });
  assert.deepEqual(signInOutcome(null, { message: "Invalid login credentials" }), { kind: "error", message: AUTH_ERROR_MESSAGES.invalid_credentials });
});

test("session status follows the presence of a session", () => {
  assert.equal(sessionStatus({ access_token: "x" }), "signed-in");
  assert.equal(sessionStatus(null), "signed-out");
});
