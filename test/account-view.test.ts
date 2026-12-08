import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accountEntry, avatarName, memberSinceLabel, metadataDisplayName, profileStateFromResult, resolveDisplayName,
  validateSignInForm, validateSignUpForm,
} from "../app/src/auth/accountView.ts";
import { PASSWORD_MIN_LENGTH } from "../app/src/auth/authValidation.ts";

const GOOD_PASSWORD = "correct horse battery";

test("sign-in: empty fields give one error per field, and a valid form is normalised", () => {
  const empty = validateSignInForm({ email: "  ", password: "" });
  assert.ok(!empty.ok);
  if (!empty.ok) assert.deepEqual(Object.keys(empty.errors).sort(), ["email", "password"]);

  const ok = validateSignInForm({ email: "  Sabir@Example.COM ", password: " keep spaces " });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value, { email: "sabir@example.com", password: " keep spaces " }, "the password is never trimmed");
});

test("sign-in does not apply the sign-up password length rule", () => {
  const ok = validateSignInForm({ email: "a@b.co", password: "short" });
  assert.ok(ok.ok, "an existing account may have been made under an older rule");
});

test("sign-up: every rule from authValidation applies, per field", () => {
  const bad = validateSignUpForm({ name: "   ", email: "nope", password: "x".repeat(PASSWORD_MIN_LENGTH - 1) });
  assert.ok(!bad.ok);
  if (!bad.ok) {
    assert.equal(bad.errors.name, "Enter a display name.");
    assert.equal(bad.errors.email, "Enter a valid email address.");
    assert.match(bad.errors.password ?? "", /at least 12 characters/i);
  }
});

test("sign-up: a valid form returns the cleaned values, with the name cut to 40 characters", () => {
  const ok = validateSignUpForm({ name: `  ${"A".repeat(60)}  `, email: " X@Y.io ", password: GOOD_PASSWORD });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.name, "A".repeat(40));
    assert.equal(ok.value.email, "x@y.io");
    assert.equal(ok.value.password, GOOD_PASSWORD);
  }
});

test("sign-up: only the failing fields carry an error", () => {
  const bad = validateSignUpForm({ name: "Sabir", email: "a@b.co", password: "short" });
  assert.ok(!bad.ok);
  if (!bad.ok) assert.deepEqual(Object.keys(bad.errors), ["password"]);
});

test("profile result mapping: error, missing row, empty name and real name are different states", () => {
  assert.deepEqual(profileStateFromResult(null, { message: "boom" }), { status: "error" });
  assert.deepEqual(profileStateFromResult(null, null), { status: "missing" });
  assert.deepEqual(profileStateFromResult(undefined, null), { status: "missing" });
  assert.deepEqual(profileStateFromResult({ display_name: null }, null), { status: "ready", displayName: null });
  assert.deepEqual(profileStateFromResult({ display_name: "   " }, null), { status: "ready", displayName: null });
  assert.deepEqual(profileStateFromResult({ display_name: "Sabir" }, null), { status: "ready", displayName: "Sabir" });
  assert.deepEqual(profileStateFromResult("garbage", null), { status: "error" });
});

test("display name: the profile row wins, the sign-up metadata is only a fallback", () => {
  const meta = { display_name: "From Metadata" };
  assert.equal(resolveDisplayName({ status: "ready", displayName: "From Profile" }, meta), "From Profile");
  assert.equal(resolveDisplayName({ status: "loading" }, meta), "From Metadata");
  assert.equal(resolveDisplayName({ status: "missing" }, meta), "From Metadata");
  assert.equal(resolveDisplayName({ status: "error" }, undefined), null);
  assert.equal(resolveDisplayName({ status: "ready", displayName: null }, {}), null);
});

test("metadata display name is cleaned and tolerates bad shapes", () => {
  assert.equal(metadataDisplayName({ display_name: `  ${"B".repeat(50)} ` }), "B".repeat(40));
  assert.equal(metadataDisplayName({ display_name: 42 }), null);
  assert.equal(metadataDisplayName(null), null);
  assert.equal(metadataDisplayName("text"), null);
  assert.equal(metadataDisplayName({ display_name: "   " }), null);
});

test("avatar text falls back from name to the email name to a placeholder", () => {
  assert.equal(avatarName("Sabir Ali", "x@y.co"), "Sabir Ali");
  assert.equal(avatarName(null, "sabir@y.co"), "sabir");
  assert.equal(avatarName(null, null), "?");
  assert.equal(avatarName(null, "@y.co"), "?");
});

test("shell entry: signed-out invites a sign-in, signed-in shows the name, other states stay neutral", () => {
  assert.deepEqual(accountEntry("signed-out", null), { title: "Sign in", hint: "Optional", ariaLabel: "Sign in", initialsFrom: null });
  assert.deepEqual(accountEntry("signed-in", "Sabir"), { title: "Sabir", hint: "Signed in", ariaLabel: "Account: Sabir", initialsFrom: "Sabir" });
  assert.equal(accountEntry("signed-in", null).title, "Account");
  assert.equal(accountEntry("loading", null).title, "Account");
  assert.equal(accountEntry("not-configured", null).hint, null);
});

test("member-since formats a valid timestamp and rejects the rest", () => {
  const noonLocal = new Date(2026, 11, 7, 12, 0, 0).toISOString();
  assert.equal(memberSinceLabel(noonLocal), "7 Dec 2026");
  assert.equal(memberSinceLabel("not a date"), null);
  assert.equal(memberSinceLabel(undefined), null);
  assert.equal(memberSinceLabel(""), null);
});
