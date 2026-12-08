import { test } from "node:test";
import assert from "node:assert/strict";
import { REDIRECT_PROBLEM_MESSAGES, confirmationRedirectUrl, parseAuthRedirect } from "../app/src/auth/authRedirect.ts";

test("the confirmation link returns to /account on the current web origin", () => {
  assert.equal(confirmationRedirectUrl("http://localhost:5173"), "http://localhost:5173/account");
  assert.equal(confirmationRedirectUrl("https://app.example.com"), "https://app.example.com/account");
  assert.equal(confirmationRedirectUrl("https://app.example.com/"), "https://app.example.com/account");
});

test("a non-web or malformed origin gives no redirect, so Supabase uses its Site URL", () => {
  assert.equal(confirmationRedirectUrl("file://"), null);
  assert.equal(confirmationRedirectUrl("null"), null);
  assert.equal(confirmationRedirectUrl(""), null);
  assert.equal(confirmationRedirectUrl("javascript:alert(1)"), null);
});

test("a successful signup link is recognised from the hash", () => {
  assert.deepEqual(parseAuthRedirect("#access_token=abc&refresh_token=def&type=signup", ""), { kind: "confirmed" });
});

test("an expired link is recognised from the hash or the query string", () => {
  const hash = "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired";
  assert.deepEqual(parseAuthRedirect(hash, ""), { kind: "problem", problem: "expired" });
  assert.deepEqual(parseAuthRedirect("", "?error=access_denied&error_code=otp_expired"), { kind: "problem", problem: "expired" });
});

test("any other error becomes the generic invalid-link problem", () => {
  assert.deepEqual(parseAuthRedirect("#error=access_denied&error_code=unexpected_failure", ""), { kind: "problem", problem: "invalid" });
  assert.deepEqual(parseAuthRedirect("", "?error_description=whatever"), { kind: "problem", problem: "invalid" });
});

test("ordinary URLs and unrelated tokens are ignored", () => {
  assert.equal(parseAuthRedirect("", ""), null);
  assert.equal(parseAuthRedirect("#section", "?tab=2"), null);
  assert.equal(parseAuthRedirect("#access_token=abc&type=recovery", ""), null);
  assert.equal(parseAuthRedirect("", "?access_token=abc&type=signup"), null, "a token in the query string is not a signup confirmation");
});

test("text from the URL is never returned, only a fixed message is shown", () => {
  const hostile = "#error=x&error_code=<script>alert(1)</script>&error_description=<img src=x onerror=alert(1)>";
  const result = parseAuthRedirect(hostile, "");
  assert.deepEqual(result, { kind: "problem", problem: "invalid" });
  assert.ok(!JSON.stringify(result).includes("script"));
  for (const message of Object.values(REDIRECT_PROBLEM_MESSAGES)) assert.ok(!/[<>]/.test(message));
});
