import type { PoseFrame } from "../types.ts";

export interface TraceMarker {
  tMs: number;
  label: string;
  /** "manual": tester-entered ground truth (e.g. a tap per rep). "engine": emitted by the session. */
  source: "manual" | "engine";
}

/** Free-form but conventional keys. Nothing here is required by the engine. */
export interface TraceMeta {
  app?: string;
  createdAt?: string;
  model?: string;               // e.g. "pose_landmarker_lite"
  delegate?: string;            // "GPU" | "CPU"
  cameraView?: "front" | "side" | "other";
  cameraFacing?: "user" | "environment";
  device?: Record<string, unknown>;  // e.g. the M0 getDeviceInfo() output
  engineConfig?: Record<string, unknown>;
  notes?: string;
  [key: string]: unknown;
}

/**
 * Landmark-only recording for offline replay and M3 validation.
 * Contains NO images or video, only pose coordinates and timestamps.
 */
export interface TraceFile {
  version: 1;
  imageSize: { width: number; height: number };
  meta: TraceMeta;
  frames: PoseFrame[];
  markers: TraceMarker[];
  /** Tester's manual rep count for the recorded set; the ground truth for M3. */
  manualRepCount: number | null;
  /** True if recording stopped early because maxFrames was reached. */
  truncated: boolean;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Validate and normalise parsed JSON into a TraceFile. Throws a descriptive Error. Accepts a missing version as 1. */
export function parseTrace(raw: unknown): TraceFile {
  const o = raw as Record<string, any>;
  if (!o || typeof o !== "object") throw new Error("Trace: not an object");
  if (o.version !== undefined && o.version !== 1) throw new Error(`Trace: unsupported version ${String(o.version)}`);
  const size = o.imageSize ?? { width: 640, height: 480 };
  if (!isNum(size.width) || !isNum(size.height) || size.width <= 0 || size.height <= 0) throw new Error("Trace: bad imageSize");
  if (!Array.isArray(o.frames)) throw new Error("Trace: frames must be an array");
  let prevT = -Infinity;
  o.frames.forEach((f: any, i: number) => {
    if (!f || !isNum(f.timestampMs)) throw new Error(`Trace: frame ${i} has no numeric timestampMs`);
    if (f.timestampMs <= prevT) throw new Error(`Trace: frame ${i} timestamp not increasing`);
    prevT = f.timestampMs;
    if (f.landmarks !== null) {
      if (!Array.isArray(f.landmarks) || f.landmarks.length < 29) throw new Error(`Trace: frame ${i} landmarks must be null or >= 29 points`);
      for (const l of f.landmarks) {
        if (!l || !isNum(l.x) || !isNum(l.y) || !isNum(l.z)) throw new Error(`Trace: frame ${i} has a malformed landmark`);
      }
    }
  });
  return {
    version: 1,
    imageSize: { width: size.width, height: size.height },
    meta: (o.meta ?? {}) as TraceMeta,
    frames: o.frames as PoseFrame[],
    markers: Array.isArray(o.markers) ? (o.markers as TraceMarker[]) : [],
    manualRepCount: isNum(o.manualRepCount) ? o.manualRepCount : null,
    truncated: o.truncated === true,
  };
}
