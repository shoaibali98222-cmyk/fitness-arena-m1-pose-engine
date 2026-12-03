/**
 * OPTIONAL real-browser smoke test of the camera test page. Not part of `npm run check`.
 *
 * What it uses:  real Chromium + its FAKE camera device (a synthetic test pattern, not a person)
 *                + a STUBBED MediaPipe module that emits scripted push-up landmarks.
 * What it proves: the page, permissions, error screens, video loop, session, overlay, export and the
 *                 "no network except the MediaPipe CDN" property work in a real browser.
 * What it does NOT prove: real MediaPipe loading, real pose detection or any counting accuracy.
 *
 * Requires Playwright with Chromium (not a project dependency):
 *   npm i --no-save playwright && npx playwright install chromium
 *   npm run smoke:browser          (set PLAYWRIGHT_ENTRY=/path/to/playwright/index.mjs to use another install)
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createStaticServer } from "./serve.ts";
import { parseTrace, PushUpEngine } from "../src/index.ts";

const pw = await import(process.env.PLAYWRIGHT_ENTRY ?? "playwright");
const chromium = pw.chromium ?? pw.default.chromium;

execFileSync(process.execPath, ["tools/build-web.ts"], { stdio: "inherit" });
const server = createStaticServer("dist");
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

const STUB = `
export const FilesetResolver = { forVisionTasks: async () => ({}) };
export class DrawingUtils {}
function lm(video, tSec) {
  const W = video.videoWidth || 640, H = video.videoHeight || 480, SW = 150, TOP = 1.5 * SW, WY = 384;
  let depth = 0;
  if (tSec > 3) { const u = tSec - 3, k = Math.floor(u / 2.4), w = u - 2.4 * k; if (k < 5 && w < 2) depth = 0.5 - 0.5 * Math.cos(Math.PI * w); }
  const span = TOP * (1 - 0.75 * depth), shY = WY - span, cx = 320;
  const out = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  const set = (i, x, y) => { out[i] = { x: x / W, y: y / H, z: 0, visibility: 0.9 }; };
  set(11, cx - SW / 2, shY); set(12, cx + SW / 2, shY);
  set(13, cx - SW / 2 - 60, shY + span / 2); set(14, cx + SW / 2 + 60, shY + span / 2);
  set(15, cx - SW / 2 - 40, WY); set(16, cx + SW / 2 + 40, WY);
  set(23, cx - SW * 0.35, shY + 0.1 * SW); set(24, cx + SW * 0.35, shY + 0.1 * SW);
  return out;
}
export class PoseLandmarker {
  static async createFromOptions(_f, opts) {
    if (globalThis.__failGPU && opts.baseOptions.delegate === 'GPU') throw new Error('GPU delegate unsupported (stub)');
    let t0 = null;
    return { detectForVideo(video, ts) { if (t0 === null) t0 = ts; const l = lm(video, (ts - t0) / 1000); return { landmarks: [l], worldLandmarks: [l] }; }, close() {} };
  }
}`;

const results = [];
async function scenario(name, { launchArgs = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"], grant = ["camera"], init, stubBundle = true }, body) {
  const browser = await chromium.launch({ args: launchArgs });
  const ctx = await browser.newContext({ permissions: grant, acceptDownloads: true });
  const requests = [], unexpected = [];
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    requests.push({ method: route.request().method(), url: u.href });
    if (u.hostname === "127.0.0.1") return route.continue();
    if (stubBundle && /cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[\d.]+\/vision_bundle\.mjs$/.test(u.href)) {
      return route.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: STUB });
    }
    unexpected.push(u.href);
    return route.abort();
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  if (init) await page.addInitScript(init);
  try {
    await page.goto(base);
    await body({ page, requests, unexpected, consoleErrors });
    results.push([name, "PASS"]);
  } catch (e) {
    results.push([name, "FAIL: " + (e && e.message ? e.message.split("\n")[0] : e)]);
  } finally { await browser.close(); }
}

await scenario("happy path: camera -> model -> calibrate -> 5 reps -> stop -> manual count -> trace export", {}, async ({ page, requests, unexpected, consoleErrors }) => {
  await page.click("#start");
  await page.waitForSelector("#live:not([hidden])", { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById("reps").textContent === "5", null, { timeout: 45000 });
  const live = await page.evaluate(() => ({ phase: document.getElementById("phase").textContent, tracking: document.getElementById("tracking").textContent, stats: document.getElementById("stats").textContent }));
  assert.match(live.stats, /fps/);
  assert.equal(live.tracking, "Good");
  const overlayPixels = await page.evaluate(() => { const c = document.getElementById("overlay"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  assert.ok(overlayPixels > 500, "skeleton overlay should be drawn");
  await page.click("#stop");
  await page.waitForSelector("#finish:not([hidden])");
  await page.fill("#manual", "5");
  assert.match(await page.textContent("#compare"), /the same as/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
  assert.match(dl.suggestedFilename(), /^fitness-arena-trace-\d{8}-\d{6}\.json$/);
  const raw = readFileSync(await dl.path(), "utf8");
  const trace = parseTrace(JSON.parse(raw));
  assert.ok(trace.frames.length > 150, `frames: ${trace.frames.length}`);
  assert.equal(trace.manualRepCount, 5);
  assert.equal(trace.meta.cameraView, "front");
  assert.equal(trace.meta.model, "pose_landmarker_lite");
  assert.equal(trace.meta.delegate, "GPU");
  assert.ok(trace.markers.some((m) => m.label === "rep_counted:5" && m.source === "engine"));
  assert.doesNotMatch(raw, /data:image|base64|blob:/i, "trace must hold no image data");
  assert.deepEqual(Object.keys(trace.frames[0]).sort().filter((k) => !["imageSize", "worldLandmarks"].includes(k)), ["landmarks", "timestampMs"]);
  // replaying the downloaded trace through a fresh engine reproduces the online count
  const e = new PushUpEngine({ imageSize: trace.imageSize }); e.startCalibration();
  for (const f of trace.frames) e.processFrame(f);
  assert.equal(e.repCount, 5, "offline replay count");
  // on-device: only the local server and the (stubbed) MediaPipe bundle were requested; nothing was POSTed
  assert.deepEqual(unexpected, [], "unexpected external requests");
  assert.ok(requests.every((r) => r.method === "GET"), "no non-GET requests");
  assert.deepEqual(consoleErrors, []);
});

await scenario("GPU unavailable -> falls back to CPU and records it", { init: () => { globalThis.__failGPU = true; } }, async ({ page }) => {
  await page.click("#start");
  await page.waitForSelector("#live:not([hidden])", { timeout: 15000 });
  await page.waitForFunction(() => /CPU \(GPU failed\)/.test(document.getElementById("stats").textContent), null, { timeout: 10000 });
});

await scenario("camera permission denied (SIMULATED NotAllowedError) -> friendly message with steps", {
  init: () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")); },
}, async ({ page }) => {
  await page.click("#start");
  await page.waitForSelector("#errorBox:not([hidden])", { timeout: 15000 });
  assert.match(await page.textContent("#errorTitle"), /permission/i);
  assert.ok((await page.locator("#errorSteps li").count()) >= 2);
  assert.equal(await page.isEnabled("#start"), true, "Start can be retried");
});

await scenario("headless browser without a permission UI (real NotSupportedError) -> friendly message", { launchArgs: ["--use-fake-device-for-media-stream"], grant: [] }, async ({ page }) => {
  await page.click("#start");
  await page.waitForSelector("#errorBox:not([hidden])", { timeout: 15000 });
  assert.match(await page.textContent("#errorTitle"), /does not support the camera/);
});

await scenario("no camera device -> friendly message", { launchArgs: ["--use-fake-ui-for-media-stream"], grant: ["camera"] }, async ({ page }) => {
  await page.click("#start");
  await page.waitForSelector("#errorBox:not([hidden])", { timeout: 15000 });
  assert.match(await page.textContent("#errorTitle"), /No camera|permission|could not be started/i);
});

await scenario("model download blocked -> friendly message, camera released", { stubBundle: false }, async ({ page }) => {
  await page.click("#start");
  await page.waitForSelector("#errorBox:not([hidden])", { timeout: 20000 });
  assert.match(await page.textContent("#errorTitle"), /pose model/);
  assert.match(await page.textContent("#errorSteps"), /internet/);
  const camActive = await page.evaluate(() => { const s = document.getElementById("video").srcObject; return !!s && s.getTracks().some((t) => t.readyState === "live"); });
  assert.equal(camActive, false, "camera must be released after a failed start");
});

server.close();
let failed = 0;
for (const [n, r] of results) { console.log(`${r === "PASS" ? "PASS" : "FAIL"}  ${n}${r === "PASS" ? "" : "\n      " + r}`); if (r !== "PASS") failed++; }
process.exit(failed ? 1 : 0);
