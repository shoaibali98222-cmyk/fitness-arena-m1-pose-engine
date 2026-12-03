import type { Landmark, PoseFrame } from "../types.ts";
import type { TraceFile, TraceMarker, TraceMeta } from "./format.ts";

export interface RecorderOptions {
  meta?: TraceMeta;
  /** Hard cap on stored frames (memory guard). Default 30,000 (~30 min at 17 fps). */
  maxFrames?: number;
  /** Also store world landmarks. Default false (roughly doubles the size; the engine does not use them for counting). */
  includeWorldLandmarks?: boolean;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
const packLm = (l: Landmark): Landmark => ({ x: r4(l.x), y: r4(l.y), z: r4(l.z), visibility: l.visibility === undefined ? undefined : r3(l.visibility) });

/**
 * In-memory landmark recorder. Stores compact copies (coordinates rounded to 4 decimals, ~0.06 px at 640 wide).
 * Nothing leaves the device unless the app exports the trace; no images are ever stored.
 */
export class TraceRecorder {
  private frames: PoseFrame[] = [];
  private markers: TraceMarker[] = [];
  private meta: TraceMeta;
  private maxFrames: number;
  private includeWorld: boolean;
  private size: { width: number; height: number } | null = null;
  private manual: number | null = null;
  private _truncated = false;

  constructor(opts: RecorderOptions = {}) {
    this.meta = { createdAt: new Date().toISOString(), ...(opts.meta ?? {}) };
    this.maxFrames = opts.maxFrames ?? 30000;
    this.includeWorld = opts.includeWorldLandmarks ?? false;
  }

  get frameCount(): number { return this.frames.length; }
  get truncated(): boolean { return this._truncated; }

  /** Record one frame. Returns false (and sets `truncated`) once the cap is hit. */
  addFrame(frame: PoseFrame): boolean {
    if (this.frames.length >= this.maxFrames) { this._truncated = true; return false; }
    const out: PoseFrame = {
      timestampMs: Math.round(frame.timestampMs * 10) / 10,
      landmarks: frame.landmarks ? frame.landmarks.map(packLm) : null,
    };
    if (this.includeWorld && frame.landmarks && frame.worldLandmarks) out.worldLandmarks = frame.worldLandmarks.map(packLm);
    if (frame.imageSize) {
      if (!this.size) this.size = { ...frame.imageSize };
      else if (frame.imageSize.width !== this.size.width || frame.imageSize.height !== this.size.height) out.imageSize = { ...frame.imageSize };
    }
    this.frames.push(out);
    return true;
  }

  addMarker(label: string, tMs: number, source: TraceMarker["source"] = "manual"): void {
    this.markers.push({ tMs: Math.round(tMs * 10) / 10, label, source });
  }

  /** Tester-entered ground truth for the set. */
  setManualRepCount(n: number | null): void {
    if (n !== null && (!Number.isInteger(n) || n < 0)) throw new Error("manual rep count must be a non-negative integer or null");
    this.manual = n;
  }

  setMeta(patch: TraceMeta): void { this.meta = { ...this.meta, ...patch }; }

  toTrace(): TraceFile {
    return {
      version: 1,
      imageSize: this.size ?? { width: 640, height: 480 },
      meta: this.meta,
      frames: this.frames,
      markers: this.markers,
      manualRepCount: this.manual,
      truncated: this._truncated,
    };
  }

  /** JSON ready to save or copy. Compact (no indentation). */
  serialize(): string { return JSON.stringify(this.toTrace()); }

  clear(): void { this.frames = []; this.markers = []; this.manual = null; this._truncated = false; this.size = null; }
}
