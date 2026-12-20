/**
 * Connects the pure MatchCamera to the real M1 modules (through the Workout bridge) and to the DOM.
 * The camera and model are the same M1 `openCamera` and `loadPoseLandmarker` the Workout uses, the frame loop is M1's
 * `runVideoLoop`, and the engine is one M1 `PushUpSession` with the exact DEFAULT_CONFIG (no overrides).
 *
 * One instance owns one <video> and one <canvas>. They are plain elements that the match screen mounts, so the camera can be
 * started from a click in the lobby (before any match screen exists) and shown later without a second getUserMedia.
 */
import {
  PushUpSession, calibrationHintText, loadPoseLandmarker, openCamera, runVideoLoop, toPoseFrame, trackingLabel,
  type CameraHandle, type LoadedModel,
} from "../workout/m1Bridge.ts";
import { drawSkeleton, describeLiveProblem, waitForVideoData } from "../workout/liveWiring.ts";
import { createSharedResource } from "../workout/sharedResource.ts";
import { DepthTracker } from "../workout/depthMeter.ts";
import { MatchCamera, type FrameSession } from "./match-camera.ts";
import { createGatedSession } from "./calibration-gate.ts";
import { createPositionCheck } from "./position-check.ts";

export interface CameraHost {
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
}

export interface BrowserMatchCamera {
  camera: MatchCamera<CameraHandle, LoadedModel>;
  host: CameraHost;
  /** Starts the visibility listener and the watchdog. Returns the detach function, which also releases the camera. */
  attach(): () => void;
}

/**
 * One run's engine session: one M1 PushUpSession with the default engine configuration. Unchanged. It is created and started
 * by the calibration gate, not at camera start.
 */
function createM1EngineSession(): FrameSession {
  const s = new PushUpSession();
  const depth = new DepthTracker(); // Workout's own tracker, one per run, reading the engine's result only
  return {
    start: () => s.start(),
    handle(raw, ts, size) {
      const r = s.handleResult(raw, ts, size);
      return {
        events: r.events,
        calibrated: r.state === "active",
        tracking: trackingLabel(r.tracking.status),
        hint: r.calibration ? calibrationHintText(r.calibration.hint) : null,
        depth: depth.update(r, s.engine.config),
      };
    },
  };
}

/**
 * One run's frame session. Like the Workout, calibration begins only once the player is framed and tracked well: frames go to
 * the Workout's own framing rules and an unstarted M1 preview session until then (and the player sees the Workout's guidance),
 * and the engine session above is created and started on the first positioned frame. See calibration-gate.ts.
 */
export function createM1FrameSession(): FrameSession {
  const preview = new PushUpSession(); // never started, never counts: tracking only, as in the Workout's live check
  return createGatedSession({
    checkPosition: createPositionCheck({
      preview: (raw, ts, size) => preview.handleResult(raw, ts, size),
      landmarksOf: (raw, ts, size) => (raw ? toPoseFrame(raw, ts, size).landmarks : null),
      trackingLabel,
    }),
    createEngine: createM1EngineSession,
  });
}

export function createBrowserMatchCamera(opts: { serverNow: () => number }): BrowserMatchCamera {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute("aria-label", "Live camera preview");
  Object.assign(video.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "contain" });
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "contain", pointerEvents: "none" });

  const cameraRes = createSharedResource<CameraHandle>(() => openCamera(video, "user"), (h) => h.stop());
  const modelRes = createSharedResource<LoadedModel>(
    () => loadPoseLandmarker("lite"),
    (loaded) => {
      try {
        loaded.landmarker.close();
      } catch {
        // Already closed: nothing left to release.
      }
    },
  );

  const camera = new MatchCamera<CameraHandle, LoadedModel>({
    camera: cameraRes,
    model: modelRes,
    waitForVideo: (signal) => waitForVideoData(video, signal),
    startLoop(_cam, loaded, handlers) {
      const loop = runVideoLoop({
        video,
        landmarker: loaded.landmarker,
        onResult: (raw, ts, size) => {
          handlers.onFrame(raw, ts, size);
          drawSkeleton(canvas, video, toPoseFrame(raw, ts, size).landmarks, true);
        },
        onError: () => {
          // A bad frame is skipped and the loop keeps running.
        },
      });
      const stream = video.srcObject;
      const tracks = typeof MediaStream !== "undefined" && stream instanceof MediaStream ? stream.getVideoTracks() : [];
      const ended = () => handlers.onStreamEnded();
      tracks.forEach((t) => t.addEventListener("ended", ended));
      return {
        stop() {
          loop.stop();
          tracks.forEach((t) => t.removeEventListener("ended", ended));
          canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
        },
      };
    },
    createSession: createM1FrameSession,
    now: () => performance.now(),
    serverNow: opts.serverNow,
    describeProblem: describeLiveProblem,
  });

  return {
    camera,
    host: { video, canvas },
    attach() {
      const onVisibility = () => camera.setHidden(document.visibilityState === "hidden");
      document.addEventListener("visibilitychange", onVisibility);
      onVisibility();
      const timer = window.setInterval(() => camera.tick(), 500);
      return () => {
        document.removeEventListener("visibilitychange", onVisibility);
        window.clearInterval(timer);
        camera.release(); // leaving the page releases the camera and model, and ignores anything still pending
      };
    },
  };
}
