/// <reference types="vite/client" />
// The app code under test reads import.meta.env (Vite). This reference lets the root typecheck understand it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext, type AuthContextValue, type AuthStatus } from "../app/src/auth/AuthProvider.tsx";
import { AppShell } from "../app/src/components/AppShell.tsx";
import { ConfirmationPending, SignInForm, SignUpForm } from "../app/src/components/account/AuthForms.tsx";
import { Account } from "../app/src/pages/Account.tsx";

const html = (el: unknown) => renderToStaticMarkup(el as never);

const USER = {
  id: "user-1",
  email: "sabir@example.com",
  created_at: new Date(2026, 11, 7, 12).toISOString(),
  email_confirmed_at: new Date(2026, 11, 7, 12).toISOString(),
  user_metadata: { display_name: "Sabir Ali" },
};

function authValue(status: AuthStatus, user: unknown = null): AuthContextValue {
  const never = async () => ({ kind: "error", message: "unused" }) as const;
  return { status, user: user as never, session: null, signUp: never, signIn: never, signOut: never };
}
const withAuth = (value: AuthContextValue, child: unknown) => h(AuthContext.Provider, { value }, child as never);
const account = (status: AuthStatus, user?: unknown) => html(withAuth(authValue(status, user), h(Account)));
const shell = (status: AuthStatus, user?: unknown) =>
  html(withAuth(authValue(status, user), h(MemoryRouter, null, h(AppShell))));

test("loading: a busy placeholder, no form, no sign-in prompt", () => {
  const out = account("loading");
  assert.match(out, /aria-busy="true"/);
  assert.match(out, /Checking your session/);
  assert.doesNotMatch(out, /<form|<input/);
});

test("not configured: says accounts are unavailable and shows no form", () => {
  const out = account("not-configured");
  assert.match(out, /Accounts are not available here/);
  assert.match(out, /work as normal on this device/);
  assert.doesNotMatch(out, /<form|<input/);
});

test("signed out: shows the sign-in form with the right autofill hints, and a way to create an account", () => {
  const out = account("signed-out");
  assert.match(out, /<form/);
  assert.match(out, /type="email"[^>]*autoComplete="email"|autoComplete="email"[^>]*type="email"|autocomplete="email"/i);
  assert.match(out, /autocomplete="current-password"/i);
  assert.match(out, /type="password"/);
  assert.match(out, />Sign in<\/button>/);
  assert.match(out, />Create account</);
  assert.doesNotMatch(out, /signup-name/, "the sign-up fields are not shown until chosen");
  assert.match(out, /camera video never leaves it/);
  assert.match(out, /An account is optional/);
});

test("signed in: shows the account details and a sign-out button, with no password field", () => {
  const out = account("signed-in", USER);
  assert.match(out, /Sabir Ali/);
  assert.match(out, /sabir@example\.com/);
  assert.match(out, /Email confirmed/);
  assert.match(out, /7 Dec 2026/);
  assert.match(out, />Sign out<\/button>/);
  assert.match(out, /saved on this device only/);
  assert.doesNotMatch(out, /type="password"/);
});

test("signed in: text from the account is escaped, never injected as markup", () => {
  const out = account("signed-in", { ...USER, email: "<img src=x onerror=alert(1)>@x.co", user_metadata: { display_name: "<script>alert(1)</script>" } });
  assert.doesNotMatch(out, /<img src=x|<script>alert/);
  assert.match(out, /&lt;/);
});

test("sign-up form: display name, email and a new-password field with the length hint", () => {
  const out = html(h(SignUpForm, { onSubmit: async () => ({ kind: "signed-out" }) as never, onDone: () => {} }));
  assert.match(out, /Display name/);
  assert.match(out, /autocomplete="nickname"/i);
  assert.match(out, /maxLength="40"|maxlength="40"/i);
  assert.match(out, /autocomplete="new-password"/i);
  assert.match(out, /At least 12 characters\./);
  assert.match(out, />Create account<\/button>/);
});

test("sign-in form: starts with the given email filled in", () => {
  const out = html(h(SignInForm, { initialEmail: "a@b.co", onSubmit: async () => ({ kind: "signed-out" }) as never, onDone: () => {} }));
  assert.match(out, /value="a@b\.co"/);
});

test("confirmation pending: conditional wording, the email is escaped, and both exits are offered", () => {
  const out = html(h(ConfirmationPending, { email: "<b>x</b>@y.co", onSignIn: () => {}, onUseDifferentEmail: () => {} }));
  assert.match(out, /Check your email/);
  assert.match(out, /can be used for a new account/, "must not confirm whether the address already has an account");
  assert.doesNotMatch(out, /We sent|we have sent|has been sent/i);
  assert.doesNotMatch(out, /<b>x<\/b>/);
  assert.match(out, /I have confirmed, sign in/);
  assert.match(out, /Use a different email/);
});

test("shell, signed out: an Account entry in the sidebar and the mobile top bar, and still exactly five tabs", () => {
  const out = shell("signed-out");
  assert.equal((out.match(/href="\/account"/g) ?? []).length, 2, "sidebar entry + mobile top-bar entry");
  assert.match(out, />Sign in</);
  assert.match(out, /aria-label="Sign in"/);
  assert.equal((out.match(/grid-cols-5/g) ?? []).length, 1);
  const bottomNav = out.slice(out.lastIndexOf("<nav"));
  assert.equal((bottomNav.match(/<a /g) ?? []).length, 5, "the bottom bar keeps its five tabs");
  assert.doesNotMatch(bottomNav, /\/account/);
});

test("shell, signed in: shows the name and its initials", () => {
  const out = shell("signed-in", USER);
  assert.match(out, />Sabir Ali</);
  assert.match(out, />SA</);
  assert.match(out, /aria-label="Account: Sabir Ali"/);
});

test("shell still shows the existing stage note and developer links", () => {
  const out = shell("signed-out");
  assert.match(out, /M2 · Stage 0 skeleton/);
  assert.match(out, /System status/);
});
