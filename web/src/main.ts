import { PushUpEngine, PushUpSession, TraceRecorder, runVideoLoop } from "../../src/index.ts";
import type { FrameResult, Landmark, PoseResultLike, Side } from "../../src/index.ts";
import { openCamera, type CameraHandle, type Facing } from "./camera.ts";
import { loadPoseLandmarker, type LoadedModel, type ModelKey, MODEL_URLS } from "./mediapipe.ts";
import {
  FpsMeter, buildOverlay, calibrationHintText, compareCounts, describeCameraError, describeModelError,
  makeTraceFilename, parseManualCount, phaseLabel, statusHeadline, trackingLabel, trackingReasonText,
  type FriendlyError,
} from "./ui-logic.ts";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const video = $<HTMLVideoElement>("video");
const canvas = $<HTMLCanvasElement>("overlay");
const ctx2d = canvas.getContext("2d")!;

// Optional ?model=full for experiments. Default is MediaPipe Lite (project decision).
const requested = new URLSearchParams(location.search).get("model");
const MODEL: ModelKey = requested && requested in MODEL_URLS ? (requested as ModelKey) : "lite";

interface Run {
  camera: CameraHandle;
  model: LoadedModel;
  session: PushUpSession;
  recorder: TraceRecorder;
  loop: { stop(): void; stats(): { processed: number; errors: number; skipped: number } };
  fps: FpsMeter;
  lockedSides: Side[] | null;
  firstT: number | null;
  lastT: number;
  startedAtIso: string;
  wakeLock: { release(): Promise<void> } | null;
}
let run: Run | null = null;       // active test
let finished: Run | null = null;  // stopped test awaiting export
let starting = false;
let downloaded = false;

// ---------- Helpers ----------
function show(el: HTMLElement, visible: boolean): void { el.hidden = !visible; }
function setStatus(text: string): void { $("statusLine").textContent = text; }

function showError(e: FriendlyError): void {
  $("errorTitle").textContent = e.title;
  const ul = $("errorSteps");
  ul.replaceChildren(...e.steps.map((s) => Object.assign(document.createElement("li"), { textContent: s })));
  $("errorDetail").textContent = e.detail;
  show($("errorBox"), true);
  setStatus("");
}

function deviceInfo(): Record<string, unknown> {
  let gpuRenderer: string | null = null;
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
    if (gl && ext) gpuRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  } catch { /* ignore */ }
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    userAgent: navigator.userAgent, platform: navigator.platform,
    hardwareConcurrency: navigator.hardwareConcurrency, deviceMemoryGB: nav.deviceMemory ?? null,
    screen: `${screen.width}x${screen.height}`, devicePixelRatio: window.devicePixelRatio,
    gpuRenderer, secureContext: window.isSecureContext, page: location.origin,
  };
}

// ---------- Rendering ----------
function drawOverlay(landmarks: readonly Landmark[] | undefined, r: Run): void {
  const W = video.videoWidth, H = video.videoHeight;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx2d.clearRect(0, 0, W, H);
  if (!landmarks) return;
  const { segments, points } = buildOverlay(landmarks, { threshold: r.session.engine.config.visibilityThreshold, lockedSides: r.lockedSides });
  const lw = Math.max(2, W / 180);
  const color = (role: string, locked: boolean) => (role === "A" ? (locked ? "#38a3ff" : "#7d8da1") : role === "B" ? "#b8c0cc" : "#8f98a5");
  ctx2d.lineCap = "round";
  for (const s of segments) {
    ctx2d.globalAlpha = s.confident ? 0.95 : 0.25;
    ctx2d.strokeStyle = color(s.role, s.locked);
    ctx2d.lineWidth = s.role === "A" && s.locked ? lw * 1.4 : lw;
    ctx2d.beginPath(); ctx2d.moveTo(s.a[0] * W, s.a[1] * H); ctx2d.lineTo(s.b[0] * W, s.b[1] * H); ctx2d.stroke();
  }
  for (const p of points) {
    ctx2d.globalAlpha = p.confident ? 1 : 0.3;
    ctx2d.fillStyle = color(p.role, p.locked);
    ctx2d.beginPath(); ctx2d.arc(p.p[0] * W, p.p[1] * H, lw * (p.role === "A" ? 1.8 : 1.3), 0, Math.PI * 2); ctx2d.fill();
  }
  ctx2d.globalAlpha = 1;
}

function render(out: FrameResult, r: Run): void {
  $("reps").textContent = String(out.repCount);
  $("phase").textContent = phaseLabel(out.phase);
  const badge = $("tracking");
  badge.textContent = trackingLabel(out.state === "active" ? out.tracking.status : null);
  badge.className = `badge ${out.state === "active" ? out.tracking.status : "none"}`;
  $("trackingWhy").textContent = out.state === "active" && out.tracking.status !== "good" ? trackingReasonText(out.tracking.reasons) : "";
  $("headline").textContent = statusHeadline(out);

  const calibrating = out.state === "calibrating";
  show($("calBar"), calibrating);
  if (calibrating) $("calFill").style.width = `${Math.round((out.calibration?.progress ?? 0) * 100)}%`;
  const active = out.state === "active";
  show($("gauge"), active); show($("gaugeNote"), active);
  if (active) {
    const cfg = r.session.engine.config;
    const max = 1.1, ratio = out.signal.smoothedRatio ?? 0;
    $("gaugeFill").style.width = `${Math.max(0, Math.min(1, ratio / max)) * 100}%`;
    $("gTop").style.left = `${(cfg.topRatio / max) * 100}%`;
    $("gBottom").style.left = `${(cfg.bottomRatio / max) * 100}%`;
  }
  const fps = r.fps.fps;
  const sides = r.lockedSides ? `arms used: ${r.lockedSides.join(" + ")}` : "calibrating";
  $("stats").textContent = `${fps ? fps.toFixed(1) : "–"} fps · ${r.model.delegate} · ${r.camera.settings.width}x${r.camera.settings.height} · ${sides}`;
}

function onFrame(r: Run, result: PoseResultLike, t: number, size: { width: number; height: number }): void {
  const out = r.session.handleResult(result, t, size);
  if (r.firstT === null) r.firstT = t;
  r.lastT = t;
  r.fps.push(t);
  for (const e of out.events) {
    if (e.type === "calibration_complete") { r.lockedSides = e.sides; setStatus("Calibrated. Start your push-ups."); }
    if (e.type === "rep_counted") { const el = $("reps"); el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse"); }
  }
  drawOverlay(result.landmarks?.[0], r);
  render(out, r);
}

// ---------- Flow ----------
async function startTest(): Promise<void> {
  if (starting || run) return;
  starting = true;
  show($("errorBox"), false);
  $<HTMLButtonElement>("start").disabled = true;
  const facing = $<HTMLSelectElement>("facing").value as Facing;
  const hasMediaDevices = !!navigator.mediaDevices?.getUserMedia;
  const ctxInfo = { secureContext: window.isSecureContext, hasMediaDevices };
  let camera: CameraHandle | null = null;
  try {
    if (!window.isSecureContext || !hasMediaDevices) throw new Error("Camera API unavailable");
    setStatus("Opening camera…");
    camera = await openCamera(video, facing);
  } catch (err) {
    showError(describeCameraError(err, ctxInfo));
    $<HTMLButtonElement>("start").disabled = false; starting = false; return;
  }
  let model: LoadedModel;
  try {
    setStatus("Loading pose model… (the first time this needs internet)");
    model = await loadPoseLandmarker(MODEL);
  } catch (err) {
    camera.stop();
    showError(describeModelError(err));
    $<HTMLButtonElement>("start").disabled = false; starting = false; return;
  }

  const engine = new PushUpEngine({ imageSize: { width: camera.settings.width || 640, height: camera.settings.height || 480 } });
  const recorder = new TraceRecorder({
    meta: {
      app: "fitness-arena-m1-camera-test",
      model: `pose_landmarker_${model.model}`,
      delegate: model.delegate,
      modelLoadMs: model.loadMs,
      loadAttempts: model.attempts,
      cameraView: $<HTMLSelectElement>("view").value as "front" | "side" | "other",
      cameraFacing: facing,
      camera: camera.settings,
      device: deviceInfo(),
      engineConfig: { ...engine.config },
      notes: $<HTMLTextAreaElement>("notes").value.trim(),
    },
  });
  const session = new PushUpSession({ engine, recorder });
  session.start();

  let wakeLock: Run["wakeLock"] = null;
  try { wakeLock = (await navigator.wakeLock?.request("screen")) ?? null; } catch { /* optional */ }

  const r: Run = {
    camera, model, session, recorder, fps: new FpsMeter(), lockedSides: null, firstT: null, lastT: 0,
    startedAtIso: new Date().toISOString(), wakeLock,
    loop: { stop() {}, stats: () => ({ processed: 0, errors: 0, skipped: 0 }) },
  };
  r.loop = runVideoLoop({
    video, landmarker: model.landmarker,
    onResult: (res, t, size) => onFrame(r, res, t, size),
    onError: (err) => { console.error(err); setStatus(`Pose estimation error: ${err instanceof Error ? err.message : String(err)}`); },
  });
  run = r; starting = false; downloaded = false;
  $("stage").classList.toggle("mirror", facing === "user");
  show($("stage"), true); show($("live"), true); show($("finish"), false); show($("setup"), false);
  $<HTMLButtonElement>("stop").disabled = false; $<HTMLButtonElement>("recal").disabled = false;
  $("reps").textContent = "0"; $("headline").textContent = calibrationHintText("waiting_for_pose");
  setStatus("");
}

function stopTest(): void {
  const r = run;
  if (!r) return;
  run = null;
  r.loop.stop();
  const stats = r.loop.stats();
  r.camera.stop();
  try { r.model.landmarker.close(); } catch { /* ignore */ }
  void r.wakeLock?.release().catch(() => {});
  const durationMs = r.firstT === null ? 0 : r.lastT - r.firstT;
  r.recorder.setMeta({
    stoppedAt: new Date().toISOString(),
    durationMs: Math.round(durationMs),
    loopStats: stats,
    averageProcessedFps: durationMs > 0 ? Number(((stats.processed / durationMs) * 1000).toFixed(1)) : null,
    engineRepCountOnline: r.session.engine.repCount,
  });
  finished = r;
  ctx2d.clearRect(0, 0, canvas.width, canvas.height);
  show($("stage"), false); show($("live"), false); show($("finish"), true);
  const kb = Math.round(r.recorder.serialize().length / 1024);
  $("summary").textContent = `${r.recorder.frameCount} frames recorded (~${kb} KB), ${stats.errors} pose errors, engine counted ${r.session.engine.repCount}.` +
    (r.recorder.truncated ? " The recording hit its frame limit and was cut short." : "");
  $<HTMLInputElement>("manual").value = "";
  updateManual();
}

function updateManual(): void {
  if (!finished) return;
  const parsed = parseManualCount($<HTMLInputElement>("manual").value);
  if (!parsed.ok) { $("manualMsg").textContent = parsed.message; return; }
  finished.recorder.setManualRepCount(parsed.value);
  $("manualMsg").textContent = parsed.value === null ? "Without your own count this trace can't be used to check accuracy." : "";
  $("compare").textContent = compareCounts(finished.session.engine.repCount, parsed.value);
}

function download(): void {
  if (!finished) return;
  const blob = new Blob([finished.recorder.serialize()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: makeTraceFilename(new Date()) });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  downloaded = true;
}

async function copyJson(): Promise<void> {
  if (!finished) return;
  try { await navigator.clipboard.writeText(finished.recorder.serialize()); $("manualMsg").textContent = "Trace copied to the clipboard."; downloaded = true; }
  catch { $("manualMsg").textContent = "Copy was blocked by the browser. Use Download instead."; }
}

function newTest(): void {
  if (finished && !downloaded && finished.recorder.frameCount > 0 && !window.confirm("This trace has not been downloaded. Discard it and start a new test?")) return;
  finished = null;
  show($("finish"), false); show($("setup"), true); show($("errorBox"), false);
  $<HTMLButtonElement>("start").disabled = false;
  setStatus("");
}

function recalibrate(): void {
  if (!run) return;
  run.session.start();
  run.lockedSides = null;
  run.recorder.addMarker("restart_calibration", run.lastT, "manual");
  setStatus("Calibration restarted. Get into the top position and hold still.");
}

$("start").addEventListener("click", () => { void startTest(); });
$("stop").addEventListener("click", stopTest);
$("recal").addEventListener("click", recalibrate);
$("manual").addEventListener("input", updateManual);
$("download").addEventListener("click", download);
$("copy").addEventListener("click", () => { void copyJson(); });
$("again").addEventListener("click", newTest);
window.addEventListener("pagehide", () => { if (run) { run.camera.stop(); } });
