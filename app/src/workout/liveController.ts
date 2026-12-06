import type { Lease, SharedResource } from "./sharedResource.ts";

/**
 * Lifecycle controller for the live camera check. Pure and generic: the camera, model, video wait and
 * frame loop are injected, so the whole lifecycle is testable in Node with fakes.
 *
 * Every start() creates a generation. Each async step checks its generation before touching state, so a
 * late camera or model result from an old generation is released and never becomes live.
 */
export type LiveStage = "idle" | "starting-camera" | "waiting-video" | "loading-model" | "running" | "error" | "stopped";
export type LiveErrorKind = "camera" | "video" | "model" | "loop";
export interface LiveError { kind: LiveErrorKind; cause: unknown }
export interface LoopHandle { stop(): void }

export interface LiveDeps<C, M> {
  camera: Pick<SharedResource<C>, "acquire">;
  model: Pick<SharedResource<M>, "acquire">;
  /** Resolves once the video has usable media data. Must reject when the signal aborts or it times out. */
  waitForVideo(signal: AbortSignal): Promise<void>;
  /** Starts frame processing. Called only after the camera, the video and the model are all ready. */
  startLoop(camera: C, model: M): LoopHandle;
  onStage(stage: LiveStage, error?: LiveError): void;
}

/** A video element has usable data once it has a current frame and a real size (HAVE_CURRENT_DATA = 2). */
export function isVideoUsable(v: { readyState: number; videoWidth: number; videoHeight: number }): boolean {
  return v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;
}

interface Generation<C, M> {
  cancelled: boolean;
  /** True while the loop is stopped on purpose (workout paused). Camera and model stay held. */
  suspended: boolean;
  abort: AbortController;
  camera: Lease<C> | null;
  model: Lease<M> | null;
  loop: LoopHandle | null;
}

export class LiveController<C, M> {
  private readonly deps: LiveDeps<C, M>;
  private current: Generation<C, M> | null = null;

  constructor(deps: LiveDeps<C, M>) {
    this.deps = deps;
  }

  /** Begins a new generation. Any running or pending generation is released first. */
  start(): void {
    this.dispose();
    const g: Generation<C, M> = { cancelled: false, suspended: false, abort: new AbortController(), camera: null, model: null, loop: null };
    this.current = g;
    void this.run(g);
  }

  /**
   * Stops frame processing but keeps the camera and model. Returns false if there is no running loop.
   * Used when a workout is paused: no inference runs, and nothing is reacquired on resume.
   */
  suspend(): boolean {
    const g = this.current;
    if (!g || g.cancelled || g.suspended || !g.loop) return false;
    const loop = g.loop;
    g.loop = null;
    g.suspended = true;
    try {
      loop.stop();
    } catch {
      // A loop that fails to stop must not keep the workout alive.
    }
    return true;
  }

  /**
   * Restarts frame processing on the SAME camera and model. Returns false unless suspended.
   * A failure to restart is reported as a loop error and releases everything.
   */
  resume(): boolean {
    const g = this.current;
    if (!g || g.cancelled || !g.suspended || !g.camera || !g.model) return false;
    try {
      g.loop = this.deps.startLoop(g.camera.value, g.model.value);
      g.suspended = false;
      return true;
    } catch (cause) {
      this.release(g);
      if (this.current === g) this.current = null;
      this.deps.onStage("error", { kind: "loop", cause });
      return false;
    }
  }

  /** Releases the current generation. Safe to call repeatedly, and does not report a stage. */
  dispose(): void {
    const g = this.current;
    if (!g) return;
    this.current = null;
    this.release(g);
  }

  private release(g: Generation<C, M>): void {
    g.cancelled = true;
    g.abort.abort();
    // Stop frame processing BEFORE the model is released, so nothing calls a closed landmarker.
    const loop = g.loop;
    g.loop = null;
    try {
      loop?.stop();
    } catch {
      // A loop that fails to stop must not stop the rest of the cleanup.
    }
    const camera = g.camera;
    g.camera = null;
    camera?.release();
    const model = g.model;
    g.model = null;
    model?.release();
  }

  private async run(g: Generation<C, M>): Promise<void> {
    let phase: LiveErrorKind = "camera";
    const stage = (s: LiveStage, error?: LiveError) => {
      if (!g.cancelled) this.deps.onStage(s, error);
    };
    try {
      stage("starting-camera");
      const camera = await this.deps.camera.acquire();
      if (g.cancelled) {
        camera.release(); // a late stream from an old generation is released, never kept
        return;
      }
      g.camera = camera;

      phase = "video";
      stage("waiting-video");
      await this.deps.waitForVideo(g.abort.signal);
      if (g.cancelled) return;

      phase = "model";
      stage("loading-model");
      const model = await this.deps.model.acquire();
      if (g.cancelled) {
        model.release();
        return;
      }
      g.model = model;

      phase = "loop";
      g.loop = this.deps.startLoop(camera.value, model.value);
      stage("running");
    } catch (cause) {
      if (g.cancelled) return; // an error caused by our own abort is expected and silent
      this.release(g); // this marks the generation cancelled, so the error is reported directly below
      if (this.current === g) this.current = null;
      this.deps.onStage("error", { kind: phase, cause });
    }
  }
}
