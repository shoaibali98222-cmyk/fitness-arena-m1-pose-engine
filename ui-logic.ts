/**
 * Pure UI logic for the camera test page: text, status mapping, overlay geometry, small helpers.
 * No DOM access, so it runs under node:test and is type-checked WITHOUT the DOM lib.
 */
import { SIDE_LANDMARKS } from "../../src/landmarks.ts";
import type { FrameResult, RepPhase, Side, TrackingStatus } from "../../src/index.ts";

// ---------- Labels ----------
export function phaseLabel(phase: RepPhase | null): string {
  switch (phase) {
    case "top": return "Top";
    case "descending": return "Going down";
    case "bottom": return "Bottom";
    case "ascending": return "Pushing up";
    case "reacquiring": return "Return to the top position";
    default: return "–";
  }
}

export function trackingLabel(status: TrackingStatus | null): string {
  return status === "good" ? "Good" : status === "degraded" ? "Weak" : status === "lost" ? "Lost" : "–";
}

const CAL_HINTS: Record<string, string> = {
  waiting_for_pose: "Step into view so your upper body and hands are visible.",
  tracking_not_good: "Can't see your shoulders and wrists clearly. Move back a little or adjust the phone.",
  hold_still: "Hold the top position (arms straight) and stay still.",
  not_in_plank_position: "Get into the top push-up position with the phone in front of you. Standing up won't calibrate.",
  arms_not_extended_or_camera_angle: "Straighten your arms, or move the phone so your hands and shoulders are both in view.",
  hips_not_visible: "Hips are not visible. Move the phone back a little.",
};
export function calibrationHintText(hint: string | null | undefined): string {
  return (hint && CAL_HINTS[hint]) || CAL_HINTS.waiting_for_pose;
}

const REASONS: Record<string, string> = {
  no_pose: "No body detected",
  low_visibility: "Shoulder or wrist not clearly visible",
  elbow_low_visibility: "Elbow not clearly visible",
  jump: "Sudden jump in position (ignored)",
  wrist_above_shoulder: "Unusual camera angle or pose",
  arm_too_long: "Unusual camera angle or pose",
  too_far_or_edge_on: "Too far from the camera or turned sideways",
  no_scale: "Both shoulders must be visible",
  scale_held: "Using last known shoulder width",
  non_monotonic_timestamp: "Timestamp problem (frame skipped)",
};
export function trackingReasonText(reasons: readonly string[]): string {
  return [...new Set(reasons.map((r) => REASONS[r] ?? r))].join("; ");
}

/** One-line headline for the live panel. */
export function statusHeadline(r: FrameResult | null): string {
  if (!r || r.state === "idle") return "Ready";
  if (r.state === "calibrating") return calibrationHintText(r.calibration?.hint);
  if (r.tracking.status === "lost") return "Tracking lost. Get back into view.";
  return phaseLabel(r.phase);
}

// ---------- Errors for normal testers ----------
export interface FriendlyError { title: string; steps: string[]; detail: string }

export function describeCameraError(
  err: unknown,
  ctx: { secureContext: boolean; hasMediaDevices: boolean },
): FriendlyError {
  const name = (err as { name?: string } | null)?.name ?? "";
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? "");
  if (!ctx.secureContext) {
    return {
      title: "The camera is blocked because this page is not secure",
      steps: [
        "Open the page with an https:// address, or use localhost on a computer.",
        "On a phone, a plain http://192.168.x.x address will not work. Use an https tunnel (see the README) or open the hosted https version.",
      ],
      detail,
    };
  }
  if (!ctx.hasMediaDevices) {
    return {
      title: "This browser cannot access a camera",
      steps: ["Use an up-to-date Chrome, Edge or Safari.", "Do not use an in-app browser (open the link in the real browser app)."],
      detail,
    };
  }
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return {
        title: "Camera permission was not granted",
        steps: [
          "Tap the lock or camera icon next to the address, then set Camera to Allow.",
          "Reload the page and press Start again.",
          "On a phone, also check that the browser is allowed to use the camera in system settings.",
        ],
        detail,
      };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return { title: "No camera was found", steps: ["Check that a camera is connected and enabled.", "Try the other camera option (front/back)."], detail };
    case "NotReadableError":
    case "TrackStartError":
      return {
        title: "The camera is busy or cannot be started",
        steps: ["Close other apps or tabs that use the camera (video calls, other browsers).", "Press Start again. If it still fails, restart the browser."],
        detail,
      };
    case "OverconstrainedError":
      return { title: "The selected camera is not available", steps: ["Choose the other camera option (front/back) and try again."], detail };
    case "NotSupportedError":
      return {
        title: "This browser or device does not support the camera here",
        steps: [
          "Use an up-to-date Chrome, Edge or Safari (not an in-app browser).",
          "Make sure the address starts with https:// (or is localhost on a computer).",
        ],
        detail,
      };
    case "AbortError":
      return { title: "Camera start was interrupted", steps: ["Press Start again."], detail };
    default:
      return { title: "The camera could not be started", steps: ["Reload the page and try again.", "Include the technical detail below if you report this."], detail };
  }
}

export function describeModelError(err: unknown): FriendlyError {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? "");
  return {
    title: "The pose model could not be loaded",
    steps: [
      "The first load downloads the pose model from the internet. Check your connection and try again.",
      "Turn off content or ad blockers for this page (it loads files from cdn.jsdelivr.net and storage.googleapis.com).",
      "Reload the page and press Start again.",
    ],
    detail,
  };
}

// ---------- Small helpers ----------
export class FpsMeter {
  private times: number[] = [];
  private windowMs: number;
  constructor(windowMs = 2000) { this.windowMs = windowMs; }
  push(tMs: number): void {
    this.times.push(tMs);
    while (this.times.length > 1 && tMs - this.times[0] > this.windowMs) this.times.shift();
  }
  get fps(): number | null {
    if (this.times.length < 2) return null;
    const span = this.times[this.times.length - 1] - this.times[0];
    return span > 0 ? ((this.times.length - 1) / span) * 1000 : null;
  }
  reset(): void { this.times = []; }
}

export function parseManualCount(text: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const t = text.trim();
  if (t === "") return { ok: true, value: null };
  if (!/^\d{1,3}$/.test(t)) return { ok: false, message: "Enter a whole number, 0 or more." };
  return { ok: true, value: Number(t) };
}

/** Describes ONE test. It is an observation, not an accuracy measure. */
export function compareCounts(engineCount: number, manual: number | null): string {
  if (manual === null) return "Enter your own count to compare it with the engine's count.";
  const d = engineCount - manual;
  const rel = d === 0 ? "the same as" : d > 0 ? `${d} higher than` : `${-d} lower than`;
  return `Engine counted ${engineCount}, you counted ${manual}: the engine count is ${rel} yours. One test is not an accuracy measure.`;
}

export function makeTraceFilename(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `fitness-arena-trace-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`;
}

// ---------- Skeleton overlay geometry ----------
export type Role = "A" | "B" | "C";
export interface OverlaySegment { a: [number, number]; b: [number, number]; role: Role; locked: boolean; confident: boolean }
export interface OverlayPoint { p: [number, number]; role: Role; locked: boolean; confident: boolean }
interface LmLike { x: number; y: number; visibility?: number }

const L = SIDE_LANDMARKS.left, R = SIDE_LANDMARKS.right;
const SEGMENTS: Array<{ a: number; b: number; role: Role; side: Side | null }> = [
  { a: L.shoulder, b: R.shoulder, role: "A", side: null },
  { a: L.shoulder, b: L.elbow, role: "A", side: "left" }, { a: L.elbow, b: L.wrist, role: "A", side: "left" },
  { a: R.shoulder, b: R.elbow, role: "A", side: "right" }, { a: R.elbow, b: R.wrist, role: "A", side: "right" },
  { a: L.shoulder, b: L.hip, role: "B", side: "left" }, { a: R.shoulder, b: R.hip, role: "B", side: "right" },
  { a: L.hip, b: R.hip, role: "B", side: null },
  { a: L.hip, b: L.knee, role: "C", side: "left" }, { a: L.knee, b: L.ankle, role: "C", side: "left" },
  { a: R.hip, b: R.knee, role: "C", side: "right" }, { a: R.knee, b: R.ankle, role: "C", side: "right" },
];
const POINTS: Array<{ i: number; role: Role; side: Side }> = [
  ...(["left", "right"] as const).flatMap((side) => {
    const m = SIDE_LANDMARKS[side];
    return [
      { i: m.shoulder, role: "A" as Role, side }, { i: m.elbow, role: "A" as Role, side }, { i: m.wrist, role: "A" as Role, side },
      { i: m.hip, role: "B" as Role, side }, { i: m.knee, role: "C" as Role, side }, { i: m.ankle, role: "C" as Role, side },
    ];
  }),
];

/**
 * Normalised (0..1) skeleton primitives. `lockedSides: null` means calibration has not decided yet.
 * `locked` marks the arm segments/points the engine is actually using for counting.
 */
export function buildOverlay(
  lms: readonly LmLike[] | null | undefined,
  opts: { threshold: number; lockedSides: readonly Side[] | null },
): { segments: OverlaySegment[]; points: OverlayPoint[] } {
  if (!lms || lms.length < 29) return { segments: [], points: [] };
  const vis = (i: number) => (lms[i].visibility ?? 0) >= opts.threshold;
  const isLocked = (role: Role, side: Side | null) =>
    role === "A" && (opts.lockedSides === null || side === null || opts.lockedSides.includes(side));
  const segments = SEGMENTS.map((s) => ({
    a: [lms[s.a].x, lms[s.a].y] as [number, number],
    b: [lms[s.b].x, lms[s.b].y] as [number, number],
    role: s.role,
    locked: isLocked(s.role, s.side),
    confident: vis(s.a) && vis(s.b),
  }));
  const points = POINTS.map((p) => ({
    p: [lms[p.i].x, lms[p.i].y] as [number, number],
    role: p.role,
    locked: isLocked(p.role, p.side),
    confident: vis(p.i),
  }));
  return { segments, points };
}
