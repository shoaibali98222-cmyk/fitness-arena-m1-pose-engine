import type { ReactNode, RefObject } from "react";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export type StatusTone = "good" | "warning" | "error" | "info";
const DOT: Record<StatusTone, string> = { good: "bg-success", warning: "bg-energy", error: "bg-danger", info: "bg-muted" };

/**
 * The camera stage. It fills the space its parent gives it. The video and the skeleton canvas share one box and
 * one mirror transform (object-contain, so the whole frame is visible and nothing is cropped), which keeps the
 * skeleton aligned with the person. Status text, the tracking chip and the skeleton toggle float over the
 * camera, outside the mirror, so they never take layout space and text reads normally.
 */
export function LiveCameraView({
  videoRef, canvasRef, statusText, statusTone, trackingText, skeleton, onToggleSkeleton, children,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  statusText: string;
  statusTone: StatusTone;
  trackingText: string | null;
  skeleton: boolean;
  onToggleSkeleton: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden rounded-xl border border-line bg-black">
      <div className="absolute inset-0" style={{ transform: "scaleX(-1)" }}>
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-contain"
          muted
          playsInline
          autoPlay
          aria-label="Live camera preview"
        />
        <canvas
          ref={canvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
          aria-hidden="true"
        />
      </div>

      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-2">
        <p
          role="status"
          aria-live="polite"
          className="flex min-w-0 flex-1 items-start gap-2 rounded-lg bg-canvas/85 px-2.5 py-1.5 text-xs leading-snug text-ink"
        >
          <span className={`mt-1 size-2 shrink-0 rounded-full ${DOT[statusTone]}`} aria-hidden="true" />
          <span className="line-clamp-2">{statusText}</span>
        </p>
        <button
          type="button"
          aria-pressed={skeleton}
          onClick={onToggleSkeleton}
          className={`shrink-0 rounded-lg bg-canvas/85 px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-raised ${focusRing}`}
        >
          {skeleton ? "Skeleton on" : "Skeleton off"}
        </button>
      </div>

      {trackingText && (
        <p className="absolute bottom-2 left-2 rounded-full bg-canvas/85 px-2.5 py-1 text-[11px] font-medium text-muted">
          Tracking: {trackingText}
        </p>
      )}

      {children}
    </div>
  );
}
