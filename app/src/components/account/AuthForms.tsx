import { useRef, useState, type FormEvent } from "react";
import type { AuthOutcome } from "../../auth/authCore.ts";
import { DISPLAY_NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../auth/authValidation.ts";
import { validateSignInForm, validateSignUpForm } from "../../auth/accountView.ts";
import { Card } from "../ui/Card.tsx";
import { Banner, PasswordField, TextField, focusField, primaryButton, secondaryButton } from "./AccountParts.tsx";

/**
 * Sign-in and sign-up forms. Each checks the fields first (the provider checks them again), blocks double
 * submits, and shows the server's outcome as a short fixed message from authCore. Nothing here reads or logs
 * the password beyond passing it to the provider.
 */

export function SignInForm({
  initialEmail, onSubmit, onDone,
}: {
  initialEmail: string;
  onSubmit: (email: string, password: string) => Promise<AuthOutcome>;
  onDone: (outcome: AuthOutcome) => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    const check = validateSignInForm({ email, password });
    if (!check.ok) {
      setErrors(check.errors);
      focusField(check.errors.email ? "signin-email" : "signin-password");
      return;
    }
    setErrors({});
    inFlight.current = true;
    setBusy(true);
    const outcome = await onSubmit(check.value.email, check.value.password);
    inFlight.current = false;
    setBusy(false);
    if (outcome.kind === "error") {
      setFormError(outcome.message);
      return;
    }
    setPassword("");
    onDone(outcome);
  }

  return (
    <form onSubmit={submit} noValidate aria-busy={busy}>
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        <legend className="sr-only">Sign in</legend>
        <TextField id="signin-email" label="Email" type="email" inputMode="email" autoComplete="email" value={email} onChange={setEmail} error={errors.email} />
        <PasswordField id="signin-password" label="Password" autoComplete="current-password" value={password} onChange={setPassword} error={errors.password} />
        {formError && <Banner tone="error">{formError}</Banner>}
        <button type="submit" className={primaryButton}>{busy ? "Signing in…" : "Sign in"}</button>
      </fieldset>
    </form>
  );
}

export function SignUpForm({
  onSubmit, onDone,
}: {
  onSubmit: (email: string, password: string, displayName: string) => Promise<AuthOutcome>;
  /** Receives the outcome and the (normalised) email that was submitted. */
  onDone: (outcome: AuthOutcome, email: string) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ name?: string; email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    const check = validateSignUpForm({ name, email, password });
    if (!check.ok) {
      setErrors(check.errors);
      focusField(check.errors.name ? "signup-name" : check.errors.email ? "signup-email" : "signup-password");
      return;
    }
    setErrors({});
    inFlight.current = true;
    setBusy(true);
    const outcome = await onSubmit(check.value.email, check.value.password, check.value.name);
    inFlight.current = false;
    setBusy(false);
    if (outcome.kind === "error") {
      setFormError(outcome.message);
      return;
    }
    setPassword("");
    onDone(outcome, check.value.email);
  }

  return (
    <form onSubmit={submit} noValidate aria-busy={busy}>
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        <legend className="sr-only">Create account</legend>
        <TextField
          id="signup-name" label="Display name" autoComplete="nickname" value={name} onChange={setName}
          maxLength={DISPLAY_NAME_MAX_LENGTH} hint={`Up to ${DISPLAY_NAME_MAX_LENGTH} characters.`} error={errors.name}
        />
        <TextField id="signup-email" label="Email" type="email" inputMode="email" autoComplete="email" value={email} onChange={setEmail} error={errors.email} />
        <PasswordField
          id="signup-password" label="Password" autoComplete="new-password" value={password} onChange={setPassword}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`} error={errors.password}
        />
        {formError && <Banner tone="error">{formError}</Banner>}
        <button type="submit" className={primaryButton}>{busy ? "Creating account…" : "Create account"}</button>
      </fieldset>
    </form>
  );
}

/**
 * Shown when sign-up returns no session (email confirmation is on). The wording is deliberately conditional:
 * Supabase answers the same way for an address that already has an account, so this screen must not confirm
 * whether the address is new.
 */
export function ConfirmationPending({
  email, onSignIn, onUseDifferentEmail,
}: {
  email: string;
  onSignIn: () => void;
  onUseDifferentEmail: () => void;
}) {
  return (
    <Card title="Check your email">
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          If <strong className="break-all font-semibold">{email}</strong> can be used for a new account, a confirmation link is on its way.
          Open the link to confirm your account.
        </p>
        <p className="text-sm text-muted">
          If this page does not sign you in automatically, sign in with your email and password. Nothing after a few minutes? Check your spam folder,
          then sign up again with the same address.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" onClick={onSignIn} className={`${primaryButton} sm:w-auto`}>I have confirmed, sign in</button>
          <button type="button" onClick={onUseDifferentEmail} className={secondaryButton}>Use a different email</button>
        </div>
      </div>
    </Card>
  );
}
