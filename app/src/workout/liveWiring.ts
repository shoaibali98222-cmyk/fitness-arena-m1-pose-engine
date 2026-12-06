/**
 * Connects the pure live controller to the real M1 modules (through the bridge) and to the DOM.
 * This is the ONLY workout file that opens the camera, loads the model or runs the frame loop.
 * It never counts reps: the engine is used only for tracking status, and start() is never called.
 */
import {
  DEFAULT_CONFIG, PushUpSession, buildOverlay, loadPoseLandmarker, openCamera, runVideoLoop, toPoseFrame, trackingLabel,
  describeCameraError, describeModelError,
  type CameraHandle, type FriendlyError, type Landmark, type LoadedModel,
} from "./m1Bridge.ts";
import { evaluateFraming, INITIAL_READINESS, updateReadiness, type ReadinessState } from "./framing.ts";
import { liveFeedback, type Feedback } from "./feedback.ts";
import { isVideoUsable, LiveController, type LiveError, type LiveErrorKind, type LiveStage } from "./liveController.ts";
import { createSharedResource } from "./sharedResource.ts";

/** What the page needs for each analysed frame. Tracking is M1's status; no reps are included. */
export interface LiveView {
  tracking: string;
  ready: boolean;
  hasPose: boolean;
  feedback: Feedback;
}

export interface LiveWiringOptions {
  getVideo(): HTMLVideoElement | null;
  getCanvas(): HTMLCanvasElement | null;
  skeletonOn(): boolean;
  onView(view: LiveView): void;
  onStage(stage: LiveStage, error?: LiveError): void;
}

const NOT_MOUNTED = "The camera preview is not on screen.";

export function createLiveController(opts: LiveWiringOptions): LiveController<CameraHandle, LoadedModel> {
  // One shared camera and one shared model per page instance. StrictMode's remount reuses both.
  const camera = createSharedResource<CameraHandle>(() => {
    const video = opts.getVideo();
    if (!video) throw new Error(NOT_MOUNTED);
    return openCamera(video, "user"); // front view only (Beta)
  }, (handle) => handle.stop());

  const model = createSharedResource<LoadedModel>(
    () => loadPoseLandmarker("lite"),
    (loaded) => {
      try {
        loaded.landmarker.close();
      } catch {
        // Already closed: nothing left to release.
      }
    },
  );

  let readiness: ReadinessState = INITIAL_READINESS;

  return new LiveController<CameraHandle, LoadedModel>({
    camera,
    model,
    waitForVideo: (signal) => waitForVideoData(opts.getVideo(), signal),
    startLoop: (_camera, loaded) => {
      const video = opts.getVideo();
      if (!video) throw new Error(NOT_MOUNTED);
      const session = new PushUpSession(); // no start(): the engine reports tracking only, never counts
      readiness = INITIAL_READINESS;
      const loop = runVideoLoop({
        video,
        landmarker: loaded.landmarker,
        onResult: (raw, ts, size) => {
          const result = session.handleResult(raw, ts, size);
          const frame = toPoseFrame(raw, ts, size);
          const framing = evaluateFraming(frame.landmarks);
          readiness = updateReadiness(readiness, framing, ts);
          drawSkeleton(opts.getCanvas(), video, frame.landmarks, opts.skeletonOn());
          opts.onView({
            tracking: trackingLabel(result.tracking.status),
            ready: readiness.ready,
            hasPose: framing.state !== "no_pose",
            feedback: liveFeedback({ paused: false, framing, ready: readiness.ready, frame: result }),
          });
        },
        onError: () => {
          // A bad frame is skipped and the loop keeps running.
        },
      });
      return { stop: () => loop.stop() };
    },
    onStage: opts.onStage,
  });
}

/**
 * Resolves once the video has a current frame and a real size, or rejects on abort or after the timeout.
 * The loop must not start before this, because MediaPipe needs real pixels.
 */
export function waitForVideoData(video: HTMLVideoElement | null, signal: AbortSignal, timeoutMs = 8000): Promise<void> {
  if (!video) return Promise.reject(new Error(NOT_MOUNTED));
  if (isVideoUsable(video)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", check);
      video.removeEventListener("loadeddata", check);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const check = () => {
      if (!isVideoUsable(video)) return;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Video wait cancelled.", "AbortError"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("The camera did not start sending video."));
    }, timeoutMs);
    video.addEventListener("loadedmetadata", check);
    video.addEventListener("loadeddata", check);
    signal.addEventListener("abort", onAbort);
    if (signal.aborted) onAbort();
  });
}

const ACCENT = "#7fa86c";
const MUTED = "#9b9c93";
const INK = "#f2f0ea";

/** Draws the M1 skeleton (same geometry as /lab/) on a canvas that sits over the mirrored video. */
export function drawSkeleton(
  canvas: HTMLCanvasElement | null,
  video: HTMLVideoElement,
  landmarks: readonly Landmark[] | null,
  on: boolean,
): void {
  if (!canvas) return;
  const W = video.videoWidth;
  const H = video.videoHeight;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  if (!on || !landmarks || W === 0) return;

  const { segments, points } = buildOverlay(landmarks, { threshold: DEFAULT_CONFIG.visibilityThreshold, lockedSides: null });
  const lw = Math.max(2, W / 180);
  const color = (role: string) => (role === "A" ? ACCENT : role === "B" ? INK : MUTED);
  ctx.lineCap = "round";
  for (const s of segments) {
    ctx.globalAlpha = s.confident ? 0.95 : 0.25;
    ctx.strokeStyle = color(s.role);
    ctx.lineWidth = s.role === "A" && s.locked ? lw * 1.4 : lw;
    ctx.beginPath();
    ctx.moveTo(s.a[0] * W, s.a[1] * H);
    ctx.lineTo(s.b[0] * W, s.b[1] * H);
    ctx.stroke();
  }
  for (const p of points) {
    ctx.globalAlpha = p.confident ? 1 : 0.3;
    ctx.fillStyle = color(p.role);
    ctx.beginPath();
    ctx.arc(p.p[0] * W, p.p[1] * H, lw * (p.role === "A" ? 1.8 : 1.3), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Plain-language explanation for a failed stage. Camera and model wording comes from M1. */
export function describeLiveProblem(kind: LiveErrorKind, cause: unknown): FriendlyError {
  if (kind === "camera") {
    return describeCameraError(cause, {
      secureContext: typeof window !== "undefined" && window.isSecureContext,
      hasMediaDevices: typeof navigator !== "undefined" && !!navigator.mediaDevices,
    });
  }
  if (kind === "model") return describeModelError(cause);
  const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause ?? "");
  if (kind === "video") {
    return {
      title: "The camera is connected but no video arrived",
      steps: ["Close other apps that may be using the camera.", "Make sure the lens is not covered.", "Try again."],
      detail,
    };
  }
  return { title: "Frame processing stopped", steps: ["Try again. If it keeps happening, reload the page."], detail };
}
