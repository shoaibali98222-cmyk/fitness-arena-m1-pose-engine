import { useState } from "react";
import { REDIRECT_PROBLEM_MESSAGES, parseAuthRedirect, type AuthRedirectInfo } from "../auth/authRedirect.ts";
import type { AuthOutcome } from "../auth/authCore.ts";
import { useAuth } from "../auth/useAuth.ts";
import { useProfile } from "../auth/useProfile.ts";
import { Banner } from "../components/account/AccountParts.tsx";
import { ConfirmationPending, SignInForm, SignUpForm } from "../components/account/AuthForms.tsx";
import { SignedInPanel } from "../components/account/SignedInPanel.tsx";
import { SegmentedControl } from "../components/rankings/SegmentedControl.tsx";
import { Card } from "../components/ui/Card.tsx";

type Mode = "sign-in" | "sign-up";

const MODES: readonly { value: Mode; label: string }[] = [
  { value: "sign-in", label: "Sign in" },
  { value: "sign-up", label: "Create account" },
];

/**
 * Account screen at /account. An account is optional: signed-out users keep the whole local app. Signing in
 * does not change missions, rankings or progression, which stay on this device and stay locked. Standard workouts done while signed in are sent to the account.
 */
export function Account() {
  const auth = useAuth();
  const profile = useProfile(auth.user?.id ?? null);
  // Read once on arrival from an email link. Only a recognised outcome is kept, never text from the URL.
  const [arrival] = useState<AuthRedirectInfo>(() =>
    typeof window === "undefined" ? null : parseAuthRedirect(window.location.hash, window.location.search));
  // A notice belongs to the state it describes, so it can never show on the wrong screen (for example after the
  // session ends in another tab).
  const [notice, setNotice] = useState<{ on: "signed-in" | "signed-out"; text: string } | null>(null);
  const [mode, setMode] = useState<Mode>("sign-in");
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [prefillEmail, setPrefillEmail] = useState("");

  const handleSignIn = (outcome: AuthOutcome) => {
    if (outcome.kind === "signed-in") setNotice({ on: "signed-in", text: "You are signed in." });
  };

  const handleSignUp = (outcome: AuthOutcome, email: string) => {
    if (outcome.kind === "signed-in") setNotice({ on: "signed-in", text: "Account created. You are signed in." });
    if (outcome.kind === "confirmation-pending") {
      setPendingEmail(email);
      setPrefillEmail(email);
    }
  };

  const handleSignOut = async () => {
    const outcome = await auth.signOut();
    if (outcome.kind === "signed-out") {
      setNotice({ on: "signed-out", text: "You are signed out. Workouts not yet sent stay on this device, and are sent when their account signs in again." });
      setPendingEmail(null);
      setMode("sign-in");
    }
    return outcome;
  };

  const changeMode = (next: Mode) => {
    setMode(next);
    setNotice(null);
  };

  return (
    <section className="mx-auto max-w-xl">
      <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
      <p className="mt-1 text-muted">An account is optional. Everything in the app keeps working without one.</p>

      <div className="mt-6 flex flex-col gap-4">
        {auth.status === "loading" && (
          <Card>
            <div aria-busy="true" role="status" className="flex flex-col gap-3">
              <span className="sr-only">Checking your session…</span>
              <div className="h-4 w-1/3 rounded bg-raised motion-safe:animate-pulse" />
              <div className="h-11 rounded-xl bg-raised motion-safe:animate-pulse" />
              <div className="h-11 rounded-xl bg-raised motion-safe:animate-pulse" />
            </div>
          </Card>
        )}

        {auth.status === "not-configured" && (
          <Card title="Accounts are not available here">
            <p className="text-sm text-muted">
              This build is not connected to the account service. Workouts, missions and the rest of the app work as normal on this device.
            </p>
          </Card>
        )}

        {auth.status === "signed-in" && auth.user && (
          <>
            {notice?.on === "signed-in" ? (
              <Banner tone="success">{notice.text}</Banner>
            ) : arrival?.kind === "confirmed" ? (
              <Banner tone="success">Email confirmed. You are signed in.</Banner>
            ) : null}
            <SignedInPanel user={auth.user} profile={profile} onSignOut={handleSignOut} />
          </>
        )}

        {auth.status === "signed-out" && (
          <>
            {arrival?.kind === "problem" && <Banner tone="error">{REDIRECT_PROBLEM_MESSAGES[arrival.problem]}</Banner>}
            {notice?.on === "signed-out" && <Banner tone="success">{notice.text}</Banner>}

            {pendingEmail ? (
              <ConfirmationPending
                email={pendingEmail}
                onSignIn={() => { setPendingEmail(null); setMode("sign-in"); }}
                onUseDifferentEmail={() => { setPendingEmail(null); setPrefillEmail(""); setMode("sign-up"); }}
              />
            ) : (
              <Card>
                <div className="mb-5">
                  <SegmentedControl label="Account action" options={MODES} value={mode} onChange={changeMode} fullWidth />
                </div>
                {mode === "sign-in" ? (
                  <SignInForm key="sign-in" initialEmail={prefillEmail} onSubmit={auth.signIn} onDone={handleSignIn} />
                ) : (
                  <SignUpForm key="sign-up" onSubmit={auth.signUp} onDone={handleSignUp} />
                )}
              </Card>
            )}

            <p className="text-xs text-muted">
              An account creates your profile. Signed in, your push-ups are counted as Standard workouts and sent to your account; signed out, they are Beta practice on this device, and camera video never leaves it.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
