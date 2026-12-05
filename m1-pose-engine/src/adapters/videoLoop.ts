import type { PoseResultLike } from "./mediapipe.ts";

/** Structural subset of HTMLVideoElement. Real elements satisfy it; tests use fakes. */
export interface VideoLike {
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly readyState: number;
  readonly currentTime: number;
  requestVideoFrameCallback?(cb: (now: number, meta: { presentedFrames?: number }) => void): number;
}

/** Structural subset of MediaPipe PoseLandmarker (VIDEO running mode). */
export interface LandmarkerLike {
  detectForVideo(video: VideoLike, timestampMs: number): PoseResultLike;
}

export interface LoopOptions {
  video: VideoLike;
  landmarker: LandmarkerLike;
  /** Called once per newly presented camera frame with the raw MediaPipe result. */
  onResult: (result: PoseResultLike, timestampMs: number, imageSize: { width: number; height: number }) => void;
  /** Inference/handler errors are reported here and the loop keeps running. */
  onError?: (err: unknown) => void;
  /** Clock in ms. Default: performance.now. */
  now?: () => number;
  /** rAF fallback for browsers without requestVideoFrameCallback. Default: globalThis.requestAnimationFrame. */
  requestAnimationFrame?: (cb: () => void) => number;
}

export interface LoopStats {
  processed: number;
  errors: number;
  /** Callbacks that did not correspond to a new camera frame. */
  skipped: number;
}

/**
 * Drives pose estimation from a video element, one inference per new camera frame
 * (same frame-detection approach as M0). Pure scheduling: no camera opening, no model loading.
 * Timestamps are forced strictly increasing, as MediaPipe VIDEO mode requires.
 */
export function runVideoLoop(opts: LoopOptions): { stop: () => void; stats: () => LoopStats } {
  const { video, landmarker } = opts;
  const now = opts.now ?? (() => performance.now());
  const raf = opts.requestAnimationFrame
    ?? ((globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame);
  const stats: LoopStats = { processed: 0, errors: 0, skipped: 0 };
  let running = true;
  let lastTs = -Infinity;
  let lastPresented = -1;
  let lastMediaTime = -1;

  const handle = (meta?: { presentedFrames?: number }) => {
    let isNew: boolean;
    if (meta && typeof meta.presentedFrames === "number") {
      isNew = meta.presentedFrames !== lastPresented;
      lastPresented = meta.presentedFrames;
    } else {
      isNew = video.readyState >= 2 && video.currentTime !== lastMediaTime;
      lastMediaTime = video.currentTime;
    }
    if (!isNew) { stats.skipped++; return; }
    let ts = now();
    if (ts <= lastTs) ts = lastTs + 1;
    lastTs = ts;
    try {
      const result = landmarker.detectForVideo(video, ts);
      opts.onResult(result, ts, { width: video.videoWidth, height: video.videoHeight });
      stats.processed++;
    } catch (err) {
      stats.errors++;
      opts.onError?.(err);
    }
  };

  const schedule = () => {
    if (!running) return;
    if (video.requestVideoFrameCallback) {
      video.requestVideoFrameCallback((_now, meta) => { if (!running) return; handle(meta); schedule(); });
    } else if (raf) {
      raf(() => { if (!running) return; handle(); schedule(); });
    } else {
      throw new Error("No frame scheduler: need requestVideoFrameCallback or requestAnimationFrame");
    }
  };
  schedule();
  return { stop: () => { running = false; }, stats: () => ({ ...stats }) };
}
