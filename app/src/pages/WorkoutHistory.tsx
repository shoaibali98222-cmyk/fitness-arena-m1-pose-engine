import { useState } from "react";
import { Link } from "react-router-dom";
import { Card, EmptyNote } from "../components/ui/Card.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { formatElapsed } from "../workout/activeTimer.ts";
import {
  MAX_BETA_RECORDS, browserBetaStorage, buildBetaExport, clearBetaHistory, limitState, newestFirst, readBetaHistory,
} from "../workout/betaHistory.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const btn = `rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised disabled:opacity-40 ${focusRing}`;
const btnPrimary = `rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-40 ${focusRing}`;

function when(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

function download(json: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

const READ_PROBLEM: Record<"unavailable" | "corrupt" | "unsupported", string> = {
  unavailable: "This browser is not allowing local storage, so Beta history cannot be shown or saved. Private browsing or blocked site data can cause this.",
  corrupt: "The stored Beta history could not be read. Nothing has been changed. New workouts will not be saved until you clear it.",
  unsupported: "The stored Beta history was written by a newer version of the app. It has not been changed, and new workouts will not be saved to it.",
};

/** Beta workout history: a read-only list of completed Beta workouts with export. Beta data never touches progress. */
export function WorkoutHistory() {
  const [read, setRead] = useState(() => readBetaHistory(browserBetaStorage()));
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const onExport = () => {
    setNote(null);
    const result = buildBetaExport(read, new Date());
    if (!result.ok) {
      setNote({ tone: "error", text: "Export failed. The history could not be read." });
      return;
    }
    try {
      download(result.json, result.filename);
      setNote({ tone: "ok", text: `Exported ${result.count} ${result.count === 1 ? "session" : "sessions"} to ${result.filename}.` });
    } catch {
      setNote({ tone: "error", text: "Export failed. Your browser did not allow the download." });
    }
  };

  const onClear = () => {
    const ok = clearBetaHistory(browserBetaStorage());
    setConfirmClear(false);
    setRead(readBetaHistory(browserBetaStorage()));
    setNote(ok ? { tone: "ok", text: "Beta history cleared." } : { tone: "error", text: "Could not clear the history." });
  };

  const rows = read.status === "ok" ? newestFirst(read.records) : [];
  const total = read.status === "ok" ? read.raw.length : 0;
  const limit = limitState(total);
  const canClear = read.status === "corrupt" || (read.status === "ok" && total > 0);

  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      <header>
        <p className="text-xs font-medium text-muted">Workout</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Beta workout history</h1>
        <p className="mt-2 text-sm text-muted">
          Completed Beta workouts are kept on this device only. They do not award XP or change your Dashboard.
        </p>
      </header>

      <div className="flex flex-wrap gap-3">
        <Link to="/workout" className={`${btnPrimary} flex-1 text-center`}>Back to workout</Link>
        <button type="button" onClick={onExport} disabled={read.status !== "ok" || read.records.length === 0} className={btn}>
          Export history
        </button>
      </div>

      {note && (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm ${note.tone === "error" ? "bg-energy/10 text-energy" : "bg-raised text-ink"}`}>
          {note.text}
        </p>
      )}

      {read.status !== "ok" ? (
        <Card title="History unavailable">
          <p className="text-sm">{READ_PROBLEM[read.status]}</p>
          {read.status === "corrupt" && <ClearControls confirm={confirmClear} setConfirm={setConfirmClear} onClear={onClear} />}
        </Card>
      ) : (
        <>
          <Card
            title="Stored sessions"
            action={<Chip tone={limit === "ok" ? "neutral" : "energy"}>{total} of {MAX_BETA_RECORDS}</Chip>}
          >
            {limit === "full" ? (
              <p className="text-sm text-energy">
                History is full. No more workouts can be saved until you export and then clear it. Older records are never deleted automatically.
              </p>
            ) : limit === "near" ? (
              <p className="text-sm text-energy">History is nearly full. Export it soon, because saving stops at {MAX_BETA_RECORDS} sessions.</p>
            ) : (
              <p className="text-sm text-muted">Up to {MAX_BETA_RECORDS} sessions can be stored.</p>
            )}
            {read.unreadable > 0 && (
              <p className="mt-2 text-xs text-muted">
                {read.unreadable} stored {read.unreadable === 1 ? "entry" : "entries"} could not be read. They are kept untouched and included in the export.
              </p>
            )}
          </Card>

          {rows.length === 0 ? (
            <EmptyNote>No Beta workouts saved yet. Finish a workout with at least one push-up and it will appear here.</EmptyNote>
          ) : (
            <ul className="space-y-2" aria-label="Beta workouts, newest first">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Push-ups</p>
                    <p className="truncate text-xs text-muted">{when(r.completedAt)}</p>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-4 text-right">
                    <p><span className="text-2xl font-semibold tabular-nums">{r.reps}</span> <span className="text-xs text-muted">reps</span></p>
                    <p className="w-14 text-sm tabular-nums text-muted">{formatElapsed(r.durationMs)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {canClear && <ClearControls confirm={confirmClear} setConfirm={setConfirmClear} onClear={onClear} />}
        </>
      )}
    </div>
  );
}

function ClearControls({ confirm, setConfirm, onClear }: { confirm: boolean; setConfirm: (v: boolean) => void; onClear: () => void }) {
  return confirm ? (
    <div className="mt-4 rounded-xl border border-line bg-surface p-4" role="alertdialog" aria-label="Clear Beta history">
      <p className="text-sm">Clear all Beta history from this device? This cannot be undone. Export first if you want a copy.</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <button type="button" autoFocus onClick={() => setConfirm(false)} className={btn}>Keep history</button>
        <button type="button" onClick={onClear} className={`rounded-xl bg-energy px-4 py-2.5 text-sm font-semibold text-accent-ink hover:opacity-90 ${focusRing}`}>Clear history</button>
      </div>
    </div>
  ) : (
    <button type="button" onClick={() => setConfirm(true)} className={`${btn} mt-4 w-full`}>Clear history…</button>
  );
}
