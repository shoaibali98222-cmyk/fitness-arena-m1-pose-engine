import type { EngineConfig } from "./config.ts";
import { SIDE_LANDMARKS, SIDES } from "./landmarks.ts";
import { angle2D, angle3D, dist2, type Pt } from "./geometry.ts";
import type { PerSide, PoseFrame, SideStatus } from "./types.ts";

export interface SideMeasure {
  status: SideStatus;
  /** Vertical shoulder-to-wrist span in shoulder widths (positive = wrist below shoulder). Null if invalid. */
  spanNorm: number | null;
  reasons: string[];
  elbow2D: number | null;
  elbow3D: number | null;
}

export interface FrameMeasure {
  sides: PerSide<SideMeasure>;
  /** Shoulder width in px used for normalization. */
  scalePx: number | null;
  /** (hip mid - shoulder mid) / shoulder width. Tier B posture cue. Null if hips/shoulders not visible. */
  hipDrop: number | null;
}

const MAX_COMPARE_AGE_MS = 500;

/**
 * Per-frame landmark evaluation: visibility, geometric plausibility and frame-to-frame continuity.
 * Stateful only for continuity (previous frame) and the held shoulder-width scale.
 */
export class FrameAnalyzer {
  private cfg: EngineConfig;
  private prev: { t: number; pts: Pt[]; vis: number[] } | null = null;
  private lastScale: { value: number; t: number } | null = null;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
  }

  reset(): void {
    this.prev = null;
    this.lastScale = null;
  }

  analyze(frame: PoseFrame): FrameMeasure {
    const cfg = this.cfg;
    const lms = frame.landmarks;
    const invalid = (reason: string): SideMeasure => ({
      status: "invalid", spanNorm: null, reasons: [reason], elbow2D: null, elbow3D: null,
    });
    if (!lms || lms.length < 29) {
      return { sides: { left: invalid("no_pose"), right: invalid("no_pose") }, scalePx: null, hipDrop: null };
    }

    const { width: W, height: H } = frame.imageSize ?? cfg.imageSize;
    const pts: Pt[] = lms.map((l) => ({ x: l.x * W, y: l.y * H, z: l.z }));
    const vis = lms.map((l) => l.visibility ?? 0);
    const thr = cfg.visibilityThreshold;
    const ok = (i: number) => vis[i] >= thr && Number.isFinite(pts[i].x) && Number.isFinite(pts[i].y);

    // Scale: shoulder width. Held briefly if one shoulder drops out.
    const L = SIDE_LANDMARKS.left, R = SIDE_LANDMARKS.right;
    let scale: number | null = null;
    let scaleHeld = false;
    let scaleReason: string | null = null;
    if (ok(L.shoulder) && ok(R.shoulder)) {
      const w = dist2(pts[L.shoulder], pts[R.shoulder]);
      if (w >= cfg.minShoulderWidthPx) {
        scale = w;
        this.lastScale = { value: w, t: frame.timestampMs };
      } else scaleReason = "too_far_or_edge_on";
    } else if (this.lastScale && frame.timestampMs - this.lastScale.t <= cfg.scaleHoldMs) {
      scale = this.lastScale.value;
      scaleHeld = true;
    } else scaleReason = "no_scale";

    const compare = this.prev && frame.timestampMs - this.prev.t <= MAX_COMPARE_AGE_MS ? this.prev : null;
    const dtSec = compare ? Math.max(frame.timestampMs - compare.t, cfg.minSpeedDtMs) / 1000 : 1;

    const sides = {} as PerSide<SideMeasure>;
    for (const side of SIDES) {
      const idx = SIDE_LANDMARKS[side];
      const reasons: string[] = [];
      const elbowOk = ok(idx.elbow);
      const elbow2D = ok(idx.shoulder) && elbowOk && ok(idx.wrist)
        ? angle2D(pts[idx.shoulder], pts[idx.elbow], pts[idx.wrist]) : null;
      let elbow3D: number | null = null;
      const wl = frame.worldLandmarks;
      if (wl && wl.length >= 29 && ok(idx.shoulder) && elbowOk && ok(idx.wrist)) {
        elbow3D = angle3D(wl[idx.shoulder], wl[idx.elbow], wl[idx.wrist]);
      }

      if (scale === null) { sides[side] = { ...invalid(scaleReason ?? "no_scale"), elbow2D, elbow3D }; continue; }
      if (!ok(idx.shoulder) || !ok(idx.wrist)) { sides[side] = { ...invalid("low_visibility"), elbow2D, elbow3D }; continue; }

      const sh = pts[idx.shoulder], wr = pts[idx.wrist];
      const spanNorm = (wr.y - sh.y) / scale;
      if (spanNorm < -cfg.maxInvertedSpan) { sides[side] = { ...invalid("wrist_above_shoulder"), elbow2D, elbow3D }; continue; }
      if (dist2(sh, wr) / scale > cfg.maxArmLengthShoulderWidths) { sides[side] = { ...invalid("arm_too_long"), elbow2D, elbow3D }; continue; }

      // Continuity: speed of shoulder and wrist vs. previous frame, in shoulder widths per second.
      let jumped = false;
      if (compare) {
        for (const i of [idx.shoulder, idx.wrist]) {
          if (compare.vis[i] >= thr) {
            const speed = dist2(pts[i], compare.pts[i]) / scale / dtSec;
            if (speed > cfg.maxSpeedShoulderWidthsPerSec) jumped = true;
          }
        }
      }
      if (jumped) { sides[side] = { ...invalid("jump"), elbow2D, elbow3D }; continue; }

      if (!elbowOk) reasons.push("elbow_low_visibility");
      if (scaleHeld) reasons.push("scale_held");
      sides[side] = { status: reasons.length ? "degraded" : "good", spanNorm, reasons, elbow2D, elbow3D };
    }

    let hipDrop: number | null = null;
    if (scale !== null && ok(L.shoulder) && ok(R.shoulder) && ok(L.hip) && ok(R.hip)) {
      const sy = (pts[L.shoulder].y + pts[R.shoulder].y) / 2;
      const hy = (pts[L.hip].y + pts[R.hip].y) / 2;
      hipDrop = (hy - sy) / scale;
    }

    this.prev = { t: frame.timestampMs, pts, vis };
    return { sides, scalePx: scale, hipDrop };
  }
}
