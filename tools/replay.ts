/**
 * Replay a recorded landmark trace through the engine (offline; used for M3 validation and tuning).
 *   node tools/replay.ts trace.json [--config overrides.json] [--verbose]
 * Traces come from TraceRecorder (see src/trace/format.ts). The engine auto-calibrates from the
 * first stable top-position window. If the trace has a manualRepCount, the result reports the difference.
 */
import { readFileSync } from "node:fs";
import { PushUpEngine, parseTrace } from "../src/index.ts";
import type { EngineEvent } from "../src/index.ts";

const args = process.argv.slice(2);
const cfgIdx = args.indexOf("--config");
const cfgPath = cfgIdx >= 0 ? args[cfgIdx + 1] ?? null : null;
const path = args.find((a, i) => !a.startsWith("--") && (cfgIdx < 0 || i !== cfgIdx + 1));
const verbose = args.includes("--verbose");
if (!path) { console.error("usage: node tools/replay.ts trace.json [--config overrides.json] [--verbose]"); process.exit(1); }

const trace = parseTrace(JSON.parse(readFileSync(path, "utf8")));
const overrides = cfgPath ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
const engine = new PushUpEngine({ ...overrides, imageSize: trace.imageSize });
engine.startCalibration();

const events: EngineEvent[] = [];
let lostActive = 0, dropped = 0;
for (const f of trace.frames) {
  const r = engine.processFrame(f);
  if (r.dropped) dropped++;
  if (r.state === "active" && r.tracking.status === "lost") lostActive++;
  for (const e of r.events) { events.push(e); if (verbose) console.log(JSON.stringify(e)); }
}
const cal = events.find((e) => e.type === "calibration_complete");
const counted = engine.repCount;
console.log(JSON.stringify({
  frames: trace.frames.length,
  truncated: trace.truncated,
  meta: { cameraView: trace.meta.cameraView ?? null, model: trace.meta.model ?? null },
  state: engine.engineState,
  calibratedAtMs: cal ? cal.tMs : null,
  repsCounted: counted,
  manualRepCount: trace.manualRepCount,
  difference: trace.manualRepCount === null ? null : counted - trace.manualRepCount,
  repsRejected: events.filter((e) => e.type === "rep_rejected").length,
  rejectReasons: events.flatMap((e) => (e.type === "rep_rejected" ? [e.reason] : [])),
  lostFramesWhileActive: lostActive,
  droppedFrames: dropped,
}, null, 2));
