import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISPLAY_NAME_MAX_LENGTH, PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH, normalizeDisplayName, normalizeEmail,
  validateDisplayName, validateEmail, validatePassword,
} from "../app/src/auth/authValidation.ts";

test("email is trimmed and lowercased, and must look like an address", () => {
  assert.deepEqual(validateEmail("  Ana.Smith@Example.COM "), { ok: true, value: "ana.smith@example.com" });
  assert.equal(normalizeEmail(" A@B.CO "), "a@b.co");
  assert.equal(validateEmail("").ok, false);
  assert.equal(validateEmail("no-at-sign.example.com").ok, false);
  assert.equal(validateEmail("two@@example.com").ok, false);
  assert.equal(validateEmail("space in@example.com").ok, false);
  assert.equal(validateEmail(`${"a".repeat(250)}@b.co`).ok, false, "longer than 254 characters is refused");
});

test("password minimum is 12 characters and it is never trimmed or altered", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 12);
  assert.equal(validatePassword("a".repeat(11)).ok, false);
  assert.deepEqual(validatePassword("a".repeat(12)), { ok: true, value: "a".repeat(12) });
  const withSpaces = "  leading and trailing  ";
  const result = validatePassword(withSpaces);
  assert.deepEqual(result, { ok: true, value: withSpaces }, "whitespace is part of the password and is returned unchanged");
});

test("a whitespace-only password is refused even if it is long", () => {
  assert.equal(validatePassword(" ".repeat(20)).ok, false);
});

test("password length is also capped in bytes, since bcrypt ignores bytes past 72", () => {
  assert.equal(validatePassword("a".repeat(PASSWORD_MAX_BYTES)).ok, true);
  assert.equal(validatePassword("a".repeat(PASSWORD_MAX_BYTES + 1)).ok, false);
  // 25 emoji are 25 characters but 100 bytes: refused by the byte limit
  assert.equal(validatePassword("\u{1F600}".repeat(25)).ok, false);
});

test("display name is trimmed and capped at 40 characters, not split mid-emoji", () => {
  assert.equal(DISPLAY_NAME_MAX_LENGTH, 40);
  assert.equal(normalizeDisplayName("  Sabir  "), "Sabir");
  assert.equal(normalizeDisplayName("x".repeat(60)).length, 40);
  const emoji = "\u{1F600}".repeat(45);
  assert.equal(Array.from(normalizeDisplayName(emoji)).length, 40, "counts code points, so emoji are kept whole");
});

test("display name must not be empty after trimming", () => {
  assert.deepEqual(validateDisplayName("   "), { ok: false, error: "Enter a display name." });
  assert.deepEqual(validateDisplayName(" Ana "), { ok: true, value: "Ana" });
});
