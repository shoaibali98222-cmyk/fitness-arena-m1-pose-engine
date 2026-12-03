/**
 * Synthetic front-view push-up generator for LOGIC tests only.
 * It encodes the assumptions the engine makes (vertical shoulder-wrist span shrinks with depth),
 * so passing these tests says nothing about real-world accuracy. That needs M3 data.
 */
import type { Landmark, PoseFrame } from "../src/types.ts";

export const W = 640, H = 480;
const SW = 150;            // shoulder width, px
const TOP_SPAN = 1.5 * SW; // extended arm span, px
const WRIST_Y = 384;

export function rng(seed: number) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { uniform, gauss: () => Math.sqrt(-2 * Math.log(uniform() || 1e-9)) * Math.cos(2 * Math.PI * uniform()) };
}

export interface FrameOpts {
  noisePx?: number;
  hipDropSw?: number;   // hip below shoulder, in shoulder widths
  dropWrist?: "left" | "right";
  spikeLeftWrist?: boolean;
  seed?: number;
}

/** depth 0 = arms extended (top), 1 = deepest (span = 25% of top). */
export function makeFrame(t: number, depth: number, o: FrameOpts = {}, rand = rng(1)): PoseFrame {
  const n = () => (o.noisePx ?? 0) * rand.gauss();
  const lm: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  const set = (i: number, xPx: number, yPx: number, vis = 0.9) => {
    lm[i] = { x: (xPx + n()) / W, y: (yPx + n()) / H, z: 0, visibility: vis };
  };
  const span = TOP_SPAN * (1 - 0.75 * depth);
  const shY = WRIST_Y - span;
  const cx = 320, lx = cx - SW / 2 - 40, rx = cx + SW / 2 + 40;
  set(11, cx - SW / 2, shY); set(12, cx + SW / 2, shY);
  set(13, lx - 20, shY + span / 2); set(14, rx + 20, shY + span / 2);
  set(15, lx, WRIST_Y, o.dropWrist === "left" ? 0.1 : 0.9);
  set(16, rx, WRIST_Y, o.dropWrist === "right" ? 0.1 : 0.9);
  const hipY = shY + (o.hipDropSw ?? 0.1) * SW;
  set(23, cx - SW * 0.35, hipY); set(24, cx + SW * 0.35, hipY);
  if (o.spikeLeftWrist) lm[15] = { ...lm[15], x: lm[15].x + 0.3 };
  return { timestampMs: t, landmarks: lm };
}

export interface Rep {
  periodMs: number;
  depth: number;
  /** Optional custom depth profile, u in 0..1 -> depth 0..1. Overrides the raised cosine. */
  shape?: (u: number) => number;
}

/** Depth profile 0 -> depth -> 0 using a raised cosine. */
export function repDepth(u: number, depth: number): number {
  return depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * u));
}

export interface Session {
  fps?: number;
  holdMs?: number;        // still top hold at start (used for calibration)
  reps: Rep[];
  restMs?: number;        // top pause between reps
  tailMs?: number;
  opts?: FrameOpts;
  /** Frames within [from, to) ms are replaced by "no pose". */
  dropouts?: Array<[number, number]>;
  /** Per-frame hook for custom corruption. */
  mutate?: (f: PoseFrame, t: number) => PoseFrame;
}

/** Returns frames and the start time of each rep (ms). */
export function buildSession(s: Session): { frames: PoseFrame[]; repStarts: number[] } {
  const dt = 1000 / (s.fps ?? 17);
  const rand = rng(s.opts?.seed ?? 7);
  const plan: Array<{ until: number; fn: (t: number) => number }> = [];
  const repStarts: number[] = [];
  let cursor = 0;
  const hold = (ms: number) => { plan.push({ until: cursor + ms, fn: () => 0 }); cursor += ms; };
  hold(s.holdMs ?? 2500);
  for (const r of s.reps) {
    const start = cursor;
    repStarts.push(start);
    plan.push({ until: start + r.periodMs, fn: (t) => { const u = (t - start) / r.periodMs; return r.shape ? r.shape(u) : repDepth(u, r.depth); } });
    cursor += r.periodMs;
    hold(s.restMs ?? 400);
  }
  hold(s.tailMs ?? 800);

  const frames: PoseFrame[] = [];
  for (let t = dt; t <= cursor; t += dt) {
    const seg = plan.find((p) => t <= p.until)!;
    const dropped = s.dropouts?.some(([a, b]) => t >= a && t < b);
    let f: PoseFrame = dropped
      ? { timestampMs: t, landmarks: null }
      : makeFrame(t, seg.fn(t), s.opts, rand);
    if (s.mutate && !dropped) f = s.mutate(f, t);
    frames.push(f);
  }
  return { frames, repStarts };
}
