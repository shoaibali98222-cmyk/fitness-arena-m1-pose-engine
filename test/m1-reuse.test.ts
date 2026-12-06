import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import * as bridge from "../app/src/workout/m1Bridge.ts";
import { runM1ReuseChecks, safeCheck } from "../app/src/workout/m1ReuseCheck.ts";
import * as engine from "../src/index.ts";
import * as camera from "../web/src/camera.ts";
import * as mediapipe from "../web/src/mediapipe.ts";
import * as ui from "../web/src/ui-logic.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const importsOf = (rel: string) => [...strip(read(rel)).matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : [p];
  });
}

// ---------- the bridge re-exports M1; it does not copy it ----------
test("every bridge export is the very same binding as the M1 module it comes from", () => {
  const sources: Array<[string, Record<string, unknown>, string[]]> = [
    ["src/index.ts", engine, ["DEFAULT_CONFIG", "PushUpEngine", "PushUpSession", "TraceRecorder", "runVideoLoop", "toPoseFrame"]],
    ["web/src/camera.ts", camera, ["openCamera"]],
    ["web/src/mediapipe.ts", mediapipe, ["MODEL_URLS", "loadPoseLandmarker"]],
    ["web/src/ui-logic.ts", ui, ["FpsMeter", "buildOverlay", "calibrationHintText", "describeCameraError", "describeModelError", "phaseLabel", "statusHeadline", "trackingLabel", "trackingReasonText"]],
  ];
  const b = bridge as Record<string, unknown>;
  for (const [file, mod, names] of sources) {
    for (const name of names) {
      assert.notEqual(b[name], undefined, `${name} missing from the bridge`);
      assert.equal(b[name], mod[name], `${name} is not the same binding as ${file}`);
    }
  }
});

test("the bridge exposes exactly the intended runtime surface (no accidental growth)", () => {
  assert.deepEqual(Object.keys(bridge).sort(), [
    "DEFAULT_CONFIG", "FpsMeter", "MODEL_URLS", "PushUpEngine", "PushUpSession", "TraceRecorder",
    "buildOverlay", "calibrationHintText", "describeCameraError", "describeModelError", "loadPoseLandmarker",
    "openCamera", "phaseLabel", "runVideoLoop", "statusHeadline", "toPoseFrame", "trackingLabel", "trackingReasonText",
  ]);
});

// ---------- M1 stayed where it was, and stays independent of M2 ----------
test("the M1 browser modules were not moved or copied", () => {
  for (const f of ["web/src/camera.ts", "web/src/mediapipe.ts", "web/src/ui-logic.ts", "web/src/main.ts", "web/index.html"]) assert.ok(existsSync(path.join(root, f)), `${f} missing`);
  assert.equal(existsSync(path.join(root, "browser")), false, "a browser/ folder must not exist: M1 modules are reused in place");
  const defs = /\b(?:function\s+(?:openCamera|loadPoseLandmarker|buildOverlay|describeCameraError|runVideoLoop)|class\s+(?:PushUpEngine|PushUpSession|FpsMeter))\b/;
  for (const f of walk(path.join(root, "app/src")).filter((p) => /\.(ts|tsx)$/.test(p))) {
    assert.doesNotMatch(strip(readFileSync(f, "utf8")), defs, `${path.relative(root, f)} re-implements an M1 function`);
  }
});

test("the reused M1 modules are framework-free and do not depend on the M2 app", () => {
  for (const f of ["web/src/camera.ts", "web/src/mediapipe.ts", "web/src/ui-logic.ts", "web/src/main.ts"]) {
    for (const spec of importsOf(f)) {
      assert.doesNotMatch(spec, /react|app\/|\.\.\/app|dist-app|vite/i, `${f} imports "${spec}"`);
    }
  }
});

test("the lab and the app consume the same M1 source files", () => {
  const labImports = importsOf("web/src/main.ts");
  for (const m of ["./camera.ts", "./mediapipe.ts", "./ui-logic.ts"]) assert.ok(labImports.includes(m), `lab no longer imports ${m}`);
  const bridgeImports = importsOf("app/src/workout/m1Bridge.ts");
  assert.deepEqual([...new Set(bridgeImports)].sort(), ["../../../src/index.ts", "../../../web/src/camera.ts", "../../../web/src/mediapipe.ts", "../../../web/src/ui-logic.ts"]);
});

test("Workout code reaches M1 only through the bridge", () => {
  const allowedDirect = new Set(["app/src/workout/m1Bridge.ts", "app/src/pages/DevStatus.tsx"]); // DevStatus predates the bridge and uses the @engine alias
  for (const f of walk(path.join(root, "app/src")).filter((p) => /\.(ts|tsx)$/.test(p))) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    const direct = importsOf(rel).filter((s) => /(^|\/)web\/src\//.test(s) || /^(\.\.\/)+src\//.test(s));
    if (direct.length) assert.ok(allowedDirect.has(rel), `${rel} imports M1 directly: ${direct.join(", ")}`);
  }
});

// ---------- the runtime checks ----------
test("all runtime reuse checks pass", () => {
  const checks = runM1ReuseChecks();
  assert.equal(checks.length, 9);
  assert.equal(new Set(checks.map((c) => c.name)).size, checks.length, "check names must be unique");
  assert.deepEqual(checks.filter((c) => !c.ok), []);
});

test("the checks are repeatable (no hidden shared state)", () => {
  assert.deepEqual(runM1ReuseChecks(), runM1ReuseChecks());
});

test("a throwing check becomes a failed result, not a crash", () => {
  const r = safeCheck("boom", () => { throw new Error("nope"); });
  assert.deepEqual(r, { name: "boom", ok: false, detail: "nope" });
  assert.equal(safeCheck("fine", () => "ok").ok, true);
});

test("importing the browser modules under Node has no side effects (no camera, no network, no model load)", () => {
  // If importing them touched the DOM, started a camera or fetched anything, the imports at the top of this file would have thrown.
  assert.equal(typeof camera.openCamera, "function");
  assert.equal(typeof mediapipe.loadPoseLandmarker, "function");
  assert.match(mediapipe.MODEL_URLS.lite, /pose_landmarker_lite/);
});
