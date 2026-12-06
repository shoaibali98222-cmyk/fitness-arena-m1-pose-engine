import { useEffect, useRef } from "react";
import { depthDisplay, type DepthDisplayKind, type DepthView } from "../../workout/depthMeter.ts";

const LABEL_TONE: Record<DepthDisplayKind, string> = {
  inactive: "text-muted",
  unavailable: "text-energy",
  ready: "text-muted",
  down: "text-ink",
  target: "text-success",
  up: "text-ink",
  reacquire: "text-energy",
};
const FILL_TONE: Record<DepthDisplayKind, string> = {
  inactive: "bg-muted",
  unavailable: "bg-muted",
  ready: "bg-muted",
  down: "bg-muted",
  target: "bg-success",
  up: "bg-muted",
  reacquire: "bg-muted",
};

/**
 * Compact depth meter: one short row under the camera. It shows the M1 engine's measurement (see depthMeter.ts),
 * never a number. It reads the latest frame result through `read` and draws on every animation frame, so the bar
 * follows the camera rather than the 4 per second page refresh. Only the bar's transform changes per frame, and the
 * label and colours change only when the state changes, so there is no React re-render per frame.
 */
export function DepthMeter({ read, phase }: { read: () => DepthView | null; phase: string }) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    let raf = 0;
    let shownKind: DepthDisplayKind | null = null;
    let shownLabel = "";
    const tick = () => {
      const d = depthDisplay(phaseRef.current, read(), performance.now());
      const label = labelRef.current;
      const fill = fillRef.current;
      const bar = barRef.current;
      if (label && fill && bar) {
        if (d.kind !== shownKind || d.label !== shownLabel) {
          shownKind = d.kind;
          shownLabel = d.label;
          label.textContent = d.label;
          label.className = `min-w-0 truncate text-xs font-medium ${LABEL_TONE[d.kind]}`;
          fill.className = `h-full origin-left rounded-full ${FILL_TONE[d.kind]}`;
          bar.setAttribute("aria-valuetext", d.label);
        }
        fill.style.transform = `scaleX(${d.progress ?? 0})`;
        if (d.progress === null) bar.removeAttribute("aria-valuenow");
        else bar.setAttribute("aria-valuenow", String(Math.round(d.progress * 100)));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [read]);

  return (
    <div className="grid shrink-0 grid-cols-[8.5rem_1fr] items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
      <span ref={labelRef} className="min-w-0 truncate text-xs font-medium text-muted">Starts with your workout</span>
      <div
        ref={barRef}
        role="progressbar"
        aria-label="Push-up depth"
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-3 w-full overflow-hidden rounded-full bg-raised"
      >
        <div ref={fillRef} className="h-full origin-left rounded-full bg-muted" style={{ transform: "scaleX(0)", transition: "transform 80ms linear" }} />
      </div>
    </div>
  );
}
