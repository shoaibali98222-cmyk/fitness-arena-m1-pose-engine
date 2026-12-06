import type { RefObject } from "react";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * The camera stage. The video and the skeleton canvas share one box and one mirror transform, so the
 * skeleton stays aligned with the person. The status line sits outside the mirror, so text reads normally.
 */
export function LiveCameraView({
  videoRef, canvasRef, statusText, skeleton, canRetry, onToggleSkeleton, onRetry,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  statusText: string;
  skeleton: boolean;
  canRetry: boolean;
  onToggleSkeleton: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-line bg-raised">
        <div className="absolute inset-0" style={{ transform: "scaleX(-1)" }}>
          <video
            ref={videoRef}
            className="absolute inset-0 h-full w-full object-cover"
            muted
            playsInline
            autoPlay
            aria-label="Live camera preview"
          />
          <canvas
            ref={canvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
            aria-hidden="true"
          />
        </div>
        <p role="status" aria-live="polite" className="absolute inset-x-3 bottom-3 rounded-lg bg-canvas/85 px-3 py-2 text-sm text-ink">
          {statusText}
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          aria-pressed={skeleton}
          onClick={onToggleSkeleton}
          className={`rounded-xl border border-line px-4 py-2 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}
        >
          {skeleton ? "Hide skeleton" : "Show skeleton"}
        </button>
        {canRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
