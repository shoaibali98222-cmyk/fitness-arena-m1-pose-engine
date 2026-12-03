import { toPoseFrame, type PoseResultLike } from "./adapters/mediapipe.ts";
import { PushUpEngine } from "./engine.ts";
import type { TraceRecorder } from "./trace/recorder.ts";
import type { FrameResult } from "./types.ts";

export interface SessionOptions {
  engine?: PushUpEngine;
  /** Optional. When set, every frame and every engine event is recorded. */
  recorder?: TraceRecorder;
}

/**
 * Glue for one workout: raw MediaPipe result -> PoseFrame -> engine (-> recorder).
 * Framework-free; a React layer later just calls `handleResult` and renders the returned FrameResult.
 */
export class PushUpSession {
  readonly engine: PushUpEngine;
  readonly recorder: TraceRecorder | null;

  constructor(opts: SessionOptions = {}) {
    this.engine = opts.engine ?? new PushUpEngine();
    this.recorder = opts.recorder ?? null;
  }

  /** Start (or restart) calibration; clears the rep count. */
  start(): void { this.engine.startCalibration(); }

  handleResult(
    result: PoseResultLike | null | undefined,
    timestampMs: number,
    imageSize?: { width: number; height: number },
  ): FrameResult {
    const frame = toPoseFrame(result, timestampMs, imageSize);
    this.recorder?.addFrame(frame);
    const out = this.engine.processFrame(frame);
    if (this.recorder) {
      for (const e of out.events) {
        const label = e.type === "rep_counted" ? `rep_counted:${e.repNumber}`
          : e.type === "rep_rejected" ? `rep_rejected:${e.reason}` : e.type;
        this.recorder.addMarker(label, e.tMs, "engine");
      }
    }
    return out;
  }
}
