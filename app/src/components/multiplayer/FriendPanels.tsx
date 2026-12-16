import { useState, type FormEvent } from "react";
import type { ChallengeItem } from "../../multiplayer/friends-protocol.ts";
import {
  STATUS_LABEL, effectiveStatus, formatCountdown, otherName, secondsUntil, type ChallengeGroups, type Notice, type NoticeTone,
} from "../../multiplayer/friends-logic.ts";
import type { HandleState, SearchState } from "../../multiplayer/useFriends.ts";

const button = "rounded-xl px-5 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${button} bg-[var(--mp-accent)] text-[var(--mp-accent-ink)] hover:opacity-90`;
const secondary = `${button} border border-[var(--mp-line)] bg-[var(--mp-surface)] text-[var(--mp-ink)] hover:bg-[var(--mp-raised)]`;
const card = "rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-5 sm:p-6";
const input = "w-full rounded-xl border border-[var(--mp-line)] bg-[var(--mp-canvas)] px-4 py-2.5 text-sm text-[var(--mp-ink)] placeholder:text-[var(--mp-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mp-accent)]";
const eyebrow = "text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]";

const TONE: Record<NoticeTone, string> = {
  success: "text-[var(--mp-accent)]",
  info: "text-[var(--mp-muted)]",
  warn: "text-[var(--mp-warning)]",
  error: "text-[var(--mp-danger)]",
};

/** A server answer in words. Errors are announced at once; the rest politely. */
export function NoticeLine({ notice, testId }: { notice: Notice | null; testId?: string }) {
  if (!notice) return null;
  return (
    <p data-testid={testId} role={notice.tone === "error" ? "alert" : "status"} className={`mt-3 text-sm ${TONE[notice.tone]}`}>
      {notice.text}
    </p>
  );
}

// ----------------------------------------------------------------------------- username

interface HandleCardProps {
  state: HandleState;
  notice: Notice | null;
  busy: boolean;
  onSave: (input: string) => void;
}

export function HandleCard({ state, notice, busy, onSave }: HandleCardProps) {
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const showForm = state.kind === "unset" || editing;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave(value);
  };

  return (
    <section aria-label="Your username" className={card}>
      <p className={eyebrow}>Your username</p>
      {state.kind === "loading" && <p aria-busy="true" className="mt-2 text-sm text-[var(--mp-muted)]">Loading…</p>}
      {state.kind === "error" && <p role="alert" className="mt-2 text-sm text-[var(--mp-danger)]">Your username could not be loaded.</p>}
      {state.kind === "set" && !editing && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <p data-testid="my-handle" className="text-lg font-semibold">@{state.handle}</p>
          <button type="button" className={secondary} onClick={() => { setValue(state.handle); setEditing(true); }}>Change</button>
        </div>
      )}
      {state.kind === "unset" && (
        <p className="mt-2 text-sm text-[var(--mp-muted)]">Choose a unique username so friends can find and challenge you.</p>
      )}
      {showForm && state.kind !== "loading" && state.kind !== "error" && (
        <form onSubmit={submit} className="mt-3 space-y-2" noValidate>
          <label htmlFor="mp-handle" className="block text-sm font-medium">Username</label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="mp-handle" name="handle" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false}
              maxLength={21} value={value} onChange={(e) => setValue(e.target.value)} disabled={busy}
              aria-describedby="mp-handle-help" placeholder="for example fast_fiona" className={input}
            />
            <button type="submit" className={`${primary} sm:w-auto`} disabled={busy} aria-busy={busy}>{busy ? "Saving…" : "Save username"}</button>
            {editing && <button type="button" className={secondary} onClick={() => setEditing(false)} disabled={busy}>Cancel</button>}
          </div>
          <p id="mp-handle-help" className="text-xs text-[var(--mp-muted)]">3 to 20 characters: lowercase letters, numbers and underscores.</p>
        </form>
      )}
      <NoticeLine notice={notice} testId="handle-notice" />
    </section>
  );
}

// ----------------------------------------------------------------------------- search

interface SearchCardProps {
  state: SearchState;
  notice: Notice | null;
  busy: boolean;
  /** The key of the request that is running, so only the matching button shows progress. */
  busyKey: string | null;
  onSearch: (input: string) => void;
  onChallenge: (userId: string) => void;
}

export function PlayerSearchCard({ state, notice, busy, busyKey, onSearch, onChallenge }: SearchCardProps) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSearch(value);
  };
  const searching = state.kind === "searching";

  return (
    <section aria-label="Find a player" className={card}>
      <p className={eyebrow}>Challenge a friend</p>
      <h2 className="mt-1 text-lg font-semibold">Find a player</h2>
      <form onSubmit={submit} className="mt-3 space-y-2" noValidate role="search">
        <label htmlFor="mp-search" className="block text-sm font-medium">Exact username</label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            id="mp-search" name="search" type="search" autoComplete="off" autoCapitalize="none" spellCheck={false}
            value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} placeholder="their username" className={input}
          />
          <button type="submit" className={primary} disabled={busy} aria-busy={searching}>{searching ? "Searching…" : "Search"}</button>
        </div>
      </form>
      <NoticeLine notice={notice} testId="search-notice" />
      {state.kind === "found" && (
        <div data-testid="search-result" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--mp-line)] bg-[var(--mp-raised)] p-4">
          <div className="min-w-0">
            <p className="truncate font-semibold">
              {state.player.displayName}
              {state.player.isSelf && <span data-testid="self-badge" className="ml-2 rounded-md border border-[var(--mp-line)] px-2 py-0.5 text-xs font-medium text-[var(--mp-muted)]">You</span>}
            </p>
            <p className="text-sm text-[var(--mp-muted)]">@{state.query}</p>
            {state.player.isSelf && <p className="mt-1 text-xs text-[var(--mp-muted)]">This is your own account. You cannot challenge yourself.</p>}
          </div>
          {!state.player.isSelf && (
            <button
              type="button" className={primary} disabled={busy}
              aria-label={`Challenge ${state.player.displayName}`} aria-busy={busyKey === `send:${state.player.userId}`}
              onClick={() => onChallenge(state.player.userId)}
            >
              {busyKey === `send:${state.player.userId}` ? "Sending…" : "Challenge"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

// ----------------------------------------------------------------------------- incoming and outgoing

interface ChallengesProps {
  groups: ChallengeGroups;
  serverNow: number;
  loaded: boolean;
  listNotice: Notice | null;
  stale: boolean;
  busy: boolean;
  busyKey: string | null;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
  onCancel: (id: string) => void;
}

function Expiry({ item, serverNow }: { item: ChallengeItem; serverNow: number }) {
  const left = secondsUntil(item.expiresAt, serverNow);
  return <span data-testid="expiry" className="tabular-nums text-xs text-[var(--mp-muted)]">{left > 0 ? `Expires in ${formatCountdown(left)}` : "Expired"}</span>;
}

export function ChallengeLists({ groups, serverNow, loaded, listNotice, stale, busy, busyKey, onAccept, onDecline, onCancel }: ChallengesProps) {
  const empty = loaded && groups.incoming.length === 0 && groups.outgoing.length === 0 && groups.recent.length === 0;
  return (
    <section aria-label="Challenges" className={card}>
      <h2 className="text-lg font-semibold">Challenges</h2>
      {!loaded && !listNotice && <p aria-busy="true" className="mt-2 text-sm text-[var(--mp-muted)]">Loading…</p>}
      <NoticeLine notice={listNotice} testId="list-notice" />
      {stale && <p role="status" data-testid="list-stale" className="mt-2 text-xs text-[var(--mp-warning)]">Could not refresh just now. Showing the last known challenges.</p>}
      {empty && <p data-testid="challenges-empty" className="mt-2 text-sm text-[var(--mp-muted)]">No challenges yet. Search for a friend above to send one.</p>}

      {groups.incoming.length > 0 && (
        <div className="mt-4">
          <h3 className={eyebrow}>Incoming</h3>
          <ul data-testid="incoming" className="mt-2 divide-y divide-[var(--mp-line)]">
            {groups.incoming.map((c) => (
              <li key={c.challengeId} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{otherName(c)} challenged you</p>
                  <Expiry item={c} serverNow={serverNow} />
                </div>
                <div className="flex gap-3">
                  <button type="button" className={primary} disabled={busy} aria-label={`Accept challenge from ${otherName(c)}`} aria-busy={busyKey === `respond:${c.challengeId}`} onClick={() => onAccept(c.challengeId)}>Accept</button>
                  <button type="button" className={secondary} disabled={busy} aria-label={`Decline challenge from ${otherName(c)}`} onClick={() => onDecline(c.challengeId)}>Decline</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {groups.outgoing.length > 0 && (
        <div className="mt-4">
          <h3 className={eyebrow}>Outgoing</h3>
          <ul data-testid="outgoing" className="mt-2 divide-y divide-[var(--mp-line)]">
            {groups.outgoing.map((c) => (
              <li key={c.challengeId} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">You challenged {otherName(c)}</p>
                  <p className="text-xs text-[var(--mp-muted)]"><span data-testid="pending-label">Waiting for an answer</span> · <Expiry item={c} serverNow={serverNow} /></p>
                </div>
                <button type="button" className={secondary} disabled={busy} aria-label={`Cancel challenge to ${otherName(c)}`} aria-busy={busyKey === `cancel:${c.challengeId}`} onClick={() => onCancel(c.challengeId)}>Cancel</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {groups.recent.length > 0 && (
        <div className="mt-4">
          <h3 className={eyebrow}>Earlier</h3>
          <ul data-testid="recent" className="mt-2 divide-y divide-[var(--mp-line)]">
            {groups.recent.map((c) => (
              <li key={c.challengeId} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate text-[var(--mp-muted)]">{c.direction === "sent" ? "To" : "From"} {otherName(c)}</span>
                <span className="font-semibold">{STATUS_LABEL[effectiveStatus(c, serverNow)]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
