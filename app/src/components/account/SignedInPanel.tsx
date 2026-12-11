import { useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import type { AuthOutcome } from "../../auth/authCore.ts";
import { avatarName, memberSinceLabel, resolveDisplayName, type ProfileState } from "../../auth/accountView.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";
import { Banner, secondaryButton } from "./AccountParts.tsx";

const PROFILE_NOTE: Partial<Record<ProfileState["status"], string>> = {
  loading: "Loading profile…",
  missing: "No profile record was found for this account yet.",
  error: "Could not load your profile details. Your sign-in is not affected.",
};

/** Details come from the Supabase session (identity) and the user's own profile row (display name). */
export function SignedInPanel({
  user, profile, onSignOut,
}: {
  user: User;
  profile: ProfileState;
  onSignOut: () => Promise<AuthOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const displayName = resolveDisplayName(profile, user.user_metadata);
  const email = user.email ?? null;
  const since = memberSinceLabel(user.created_at);
  const profileNote = PROFILE_NOTE[profile.status];

  async function signOut() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const outcome = await onSignOut();
    inFlight.current = false;
    setBusy(false);
    if (outcome.kind === "error") setError(outcome.message);
  }

  return (
    <Card>
      <div className="flex items-center gap-4">
        <Avatar name={avatarName(displayName, email)} />
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight">{displayName ?? "Your account"}</h2>
          {email && <p className="truncate text-sm text-muted">{email}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Chip tone="success">Signed in</Chip>
            {user.email_confirmed_at && <Chip>Email confirmed</Chip>}
          </div>
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 border-t border-line pt-4 text-sm">
        <dt className="text-muted">Display name</dt>
        <dd className="truncate">{displayName ?? "Not set"}</dd>
        {email && (
          <>
            <dt className="text-muted">Email</dt>
            <dd className="truncate">{email}</dd>
          </>
        )}
        {since && (
          <>
            <dt className="text-muted">Member since</dt>
            <dd>{since}</dd>
          </>
        )}
      </dl>
      {profileNote && <p className="mt-3 text-xs text-muted">{profileNote}</p>}

      <p className="mt-5 rounded-xl bg-raised px-4 py-3 text-sm text-muted">
        Your accepted workouts load from your account. Push-ups you do while signed in are sent to it and count once the server accepts them. XP, missions and achievements are not connected to the workout screen yet, so they stay locked. Beta practice is saved on this device only.
      </p>

      {error && <div className="mt-4"><Banner tone="error">{error}</Banner></div>}
      <button type="button" onClick={signOut} disabled={busy} className={`${secondaryButton} mt-5 w-full sm:w-auto`}>
        {busy ? "Signing out…" : "Sign out"}
      </button>
    </Card>
  );
}
