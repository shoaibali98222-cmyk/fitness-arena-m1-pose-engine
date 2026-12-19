import { useEffect, useRef } from "react";
import type { CameraHost } from "../../multiplayer/match-camera-runtime.ts";
import { DepthMeter } from "../workout/DepthMeter.tsx";
import type { DepthView } from "../../workout/depthMeter.ts";
import { COUNT_DISCLAIMER, INVALID_NOTICE, RELOAD_NOTICE, canRestartCamera, cameraNotice, depthMeterPhase, type CameraView, type Tone } from "../../multiplayer/camera-status.ts";

const DOT: Record<Tone, string> = {
  good: "bg-[var(--mp-accent)]",
  info: "bg-[var(--mp-muted)]",
  warning: "bg-[var(--mp-warning)]",
  error: "bg-[var(--mp-danger)]",
};

const button =
  "rounded-xl px-4 py-2 text-sm font-semibold transition-colors border border-[var(--mp-line)] bg-[var(--mp-surface)] text-[var(--mp-ink)] hover:bg-[var(--mp-raised)]";

/** What the match screen needs from the camera. `host` is null where the browser has no camera support. */
export interface CameraPanelProps {
  host: CameraHost | null;
  view: CameraView;
  onRestart: () => void;
  /** The latest Workout depth reading. Absent means no depth bar. */
  readDepth?: () => DepthView | null;
}

/** Mounts the shared video and skeleton canvas, mirrored like the Workout preview. Elements are moved, never recreated. */
export function CameraPreview({ host, small = false }: { host: CameraHost | null; small?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    el.append(host.video, host.canvas);
    void host.video.play?.().catch(() => {});
    return () => el.replaceChildren();
  }, [host]);
  return (
    <div
      className={`relative mx-auto w-full overflow-hidden rounded-xl border border-[var(--mp-line)] bg-black ${small ? "max-w-[10rem]" : "max-w-md"}`}
      style={{ aspectRatio: "4 / 3" }}
      data-testid="camera-preview"
    >
      <div ref={ref} className="absolute inset-0" style={{ transform: "scaleX(-1)" }} />
    </div>
  );
}

export function CameraStatusLine({ view }: { view: CameraView }) {
  const n = cameraNotice(view);
  return (
    <p role="status" aria-live="polite" data-testid="camera-status" data-status={view.status} className="flex items-start justify-center gap-2 text-sm text-[var(--mp-ink)]">
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[n.tone]}`} aria-hidden="true" />
      <span className="max-w-prose text-left">{n.text}</span>
    </p>
  );
}

/** The camera block of the match screen: preview, status, the camera count and its honest description. */
export function CameraPanel({ host, view, onRestart, readDepth, recovered, showCount }: CameraPanelProps & { recovered: boolean; showCount: boolean }) {
  const showPreview = host !== null && !view.locked && view.status !== "idle";
  const depthPhase = depthMeterPhase(view);
  return (
    <div className="space-y-4 rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-5" data-testid="camera-panel">
      {showPreview && <CameraPreview host={host} />}
      {showPreview && readDepth && depthPhase !== null && <DepthMeter read={readDepth} phase={depthPhase} />}
      <CameraStatusLine view={view} />
      {view.problem && view.status === "error" && (
        <ul data-testid="camera-steps" className="mx-auto max-w-prose list-disc space-y-1 pl-5 text-sm text-[var(--mp-muted)]">
          {view.problem.steps.map((s) => <li key={s}>{s}</li>)}
        </ul>
      )}
      {canRestartCamera(view) && (
        <div className="text-center">
          <button type="button" className={button} onClick={onRestart}>Restart camera</button>
        </div>
      )}
      {view.invalidated && (
        <p data-testid="camera-invalid" role="alert" className="text-center text-sm text-[var(--mp-danger)]">{INVALID_NOTICE}</p>
      )}
      {showCount && !view.invalidated && (
        <div className="text-center">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">{view.locked ? "Your count (locked)" : "Your count (camera)"}</p>
          <output className="mt-2 block text-6xl font-bold tabular-nums" aria-label="Your push-up count" data-testid="camera-count">{view.count}</output>
          <p className="mt-3 text-xs text-[var(--mp-muted)]">{COUNT_DISCLAIMER}</p>
        </div>
      )}
      {recovered && (
        <p data-testid="count-recovered" role="status" className="text-center text-sm text-[var(--mp-warning)]">{RELOAD_NOTICE}</p>
      )}
    </div>
  );
}

/** A small camera note for the search screen, so a permission prompt or a problem is visible before the countdown. */
export function CameraSearchNote({ host, view }: { host: CameraHost | null; view: CameraView }) {
  if (view.status === "idle") return null;
  return (
    <div className="space-y-3 rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-4" data-testid="camera-search-note">
      {host && !view.locked && <CameraPreview host={host} small />}
      <CameraStatusLine view={view} />
    </div>
  );
}
