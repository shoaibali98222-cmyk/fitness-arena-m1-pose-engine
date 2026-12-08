import { createContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { AUTH_ERROR_MESSAGES, sessionStatus, signInOutcome, signUpOutcome, type AuthOutcome } from "./authCore.ts";
import { confirmationRedirectUrl } from "./authRedirect.ts";
import { validateDisplayName, validateEmail, validatePassword } from "./authValidation.ts";
import { getSupabaseClient } from "./supabaseClient.ts";

export type AuthStatus = "loading" | "signed-out" | "signed-in" | "not-configured";

export interface AuthContextValue {
  status: AuthStatus;
  /** Identity comes ONLY from the Supabase session. Nothing here is taken from a form or a URL. */
  user: User | null;
  session: Session | null;
  signUp(email: string, password: string, displayName: string): Promise<AuthOutcome>;
  signIn(email: string, password: string): Promise<AuthOutcome>;
  signOut(): Promise<AuthOutcome>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

const NOT_CONFIGURED = "Accounts are not available in this build.";

/**
 * Owns the Supabase session for the whole app. It restores a saved session on load, follows auth changes until
 * unmount, and reports "not-configured" without touching the network when the environment is missing. It never
 * logs credentials, tokens or sessions.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const clientState = useMemo(() => getSupabaseClient(), []);
  const client = clientState.status === "ready" ? clientState.client : null;
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<AuthStatus>(client ? "loading" : "not-configured");

  useEffect(() => {
    if (!client) return;
    let active = true;
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      setSession(next);
      setStatus(sessionStatus(next));
    });
    client.auth
      .getSession()
      .then(({ data: restored, error }) => {
        if (!active) return;
        // A failed restore is treated as signed out. The detail is not shown or logged.
        const s = error ? null : restored.session;
        setSession(s);
        setStatus(sessionStatus(s));
      })
      .catch(() => {
        if (!active) return;
        setSession(null);
        setStatus("signed-out");
      });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client]);

  const value = useMemo<AuthContextValue>(() => {
    const unavailable: AuthOutcome = { kind: "error", message: NOT_CONFIGURED };
    return {
      status,
      user: session?.user ?? null,
      session,
      async signUp(email, password, displayName) {
        if (!client) return unavailable;
        const e = validateEmail(email);
        if (!e.ok) return { kind: "error", message: e.error };
        const p = validatePassword(password);
        if (!p.ok) return { kind: "error", message: p.error };
        const n = validateDisplayName(displayName);
        if (!n.ok) return { kind: "error", message: n.error };
        try {
          const { data, error } = await client.auth.signUp({
            email: e.value,
            password: p.value,
            // The confirmation link returns to /account on this site. Supabase only honours addresses on its
            // Redirect URLs allow-list; any other value falls back to the project Site URL.
            options: {
              data: { display_name: n.value },
              emailRedirectTo: confirmationRedirectUrl(window.location.origin) ?? undefined,
            },
          });
          return signUpOutcome(data, error);
        } catch {
          return { kind: "error", message: AUTH_ERROR_MESSAGES.network };
        }
      },
      async signIn(email, password) {
        if (!client) return unavailable;
        const e = validateEmail(email);
        if (!e.ok) return { kind: "error", message: e.error };
        if (password === "") return { kind: "error", message: "Enter your password." };
        try {
          const { data, error } = await client.auth.signInWithPassword({ email: e.value, password });
          return signInOutcome(data, error);
        } catch {
          return { kind: "error", message: AUTH_ERROR_MESSAGES.network };
        }
      },
      async signOut() {
        if (!client) return unavailable;
        try {
          const { error } = await client.auth.signOut();
          if (error) return { kind: "error", message: AUTH_ERROR_MESSAGES.generic };
          return { kind: "signed-out" };
        } catch {
          return { kind: "error", message: AUTH_ERROR_MESSAGES.network };
        }
      },
    };
  }, [client, session, status]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
