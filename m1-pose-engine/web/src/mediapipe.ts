import type { LandmarkerLike } from "../../src/index.ts";

// Spike-level hosting, same pinned version and sources as M0. Self-hosting is a later step.
const VERSION = "0.10.14";
export const BUNDLE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/vision_bundle.mjs`;
export const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
export const MODEL_URLS = {
  lite: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
  full: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
} as const;
export type ModelKey = keyof typeof MODEL_URLS;

export interface LoadedModel {
  landmarker: LandmarkerLike & { close(): void };
  model: ModelKey;
  delegate: "GPU" | "CPU (GPU failed)";
  loadMs: number;
  attempts: Array<{ delegate: string; ms: number; ok: boolean; error: string | null }>;
}

/** Loads MediaPipe Pose Landmarker (VIDEO mode, one pose). Tries GPU first, then CPU, and records both. */
export async function loadPoseLandmarker(model: ModelKey = "lite"): Promise<LoadedModel> {
  const t0 = performance.now();
  const mp = await import(/* external */ BUNDLE_URL);
  const fileset = await mp.FilesetResolver.forVisionTasks(WASM_URL);
  const attempts: LoadedModel["attempts"] = [];
  let gpuError = "";
  for (const delegate of ["GPU", "CPU"] as const) {
    const a0 = performance.now();
    try {
      const landmarker = await mp.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URLS[model], delegate },
        runningMode: "VIDEO",
        numPoses: 1,
      });
      attempts.push({ delegate, ms: Math.round(performance.now() - a0), ok: true, error: null });
      return { landmarker, model, delegate: delegate === "GPU" ? "GPU" : "CPU (GPU failed)", loadMs: Math.round(performance.now() - t0), attempts };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({ delegate, ms: Math.round(performance.now() - a0), ok: false, error: message });
      if (delegate === "GPU") gpuError = message;
      else throw new Error(`Model load failed. GPU: ${gpuError}; CPU: ${message}`);
    }
  }
  throw new Error("unreachable");
}
