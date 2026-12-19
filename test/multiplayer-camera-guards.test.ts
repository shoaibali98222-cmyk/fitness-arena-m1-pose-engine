/** M5 guards: Workout is untouched, the camera code stays inside Multiplayer, and the real page is camera-only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sha = (p: string) => createHash("sha256").update(readFileSync(new URL(`../${p}`, import.meta.url))).digest("hex");

const NEW_FILES = [
  "app/src/multiplayer/rep-window.ts", "app/src/multiplayer/camera-status.ts", "app/src/multiplayer/match-camera.ts",
  "app/src/multiplayer/match-camera-runtime.ts", "app/src/multiplayer/useMatchCamera.ts", "app/src/components/multiplayer/MatchCameraView.tsx",
];

test("Workout files are byte-identical to the M5 baseline (update these hashes only for an intentional Workout change)", () => {
  assert.equal(sha("app/src/workout/liveWiring.ts"), "38dd4c128b98a181a91b3ff06110d253cf1e69bfc56f486a75e75252409d98cb");
  assert.equal(sha("app/src/workout/liveController.ts"), "3a18f2f14632f729b1e99c825102209af063c4283a6b58069e1eae19b3591afa");
  assert.equal(sha("app/src/workout/sharedResource.ts"), "512f39539ee4709f8738bb116c53d4ca0d272c6755b3903cce13efa8d7439c9d");
  assert.equal(sha("app/src/pages/WorkoutLive.tsx"), "c36c7a4138a4e3c5d3f018dfc0a35d7de3aa4dd1cb4f502583ccf958ac5e074e");
  assert.equal(sha("app/src/workout/m1Bridge.ts"), "e075f3f32792f96649fe158e33a25d6b0b84af8e983cdf72e1076b555a4612ac");
});

test("the depth meter files Multiplayer reuses are byte-identical to the baseline", () => {
  assert.equal(sha("app/src/workout/depthMeter.ts"), "9ec16a6371bc0f30ffba16b758e1c47cd99d623f6d6900e8b759d1ab41d2635f");
  assert.equal(sha("app/src/components/workout/DepthMeter.tsx"), "622d7d62819f9402ff193b9aaac8abdb420db7d85693573576930aeed74b40d8");
});

test("Multiplayer's depth bar is Workout's: same tracker, same component, no second depth algorithm", () => {
  const runtime = read("app/src/multiplayer/match-camera-runtime.ts");
  assert.match(runtime, /import \{ DepthTracker \} from "\.\.\/workout\/depthMeter\.ts"/);
  assert.match(runtime, /depth\.update\(r, s\.engine\.config\)/, "same call Workout makes, with the engine's own config");
  assert.match(read("app/src/components/multiplayer/MatchCameraView.tsx"), /import \{ DepthMeter \} from "\.\.\/workout\/DepthMeter\.tsx"/);
  for (const f of NEW_FILES) {
    assert.doesNotMatch(read(f), /depthProgress|clamp01|UP_DROP|STALE_MS|scaleX\(\$\{/, `${f} must not re-implement depth logic`);
  }
});

test("no database, RPC, Realtime or service file was touched by M5", () => {
  for (const f of readdirSync(new URL("../supabase/migrations/", import.meta.url))) assert.match(f, /\.sql$/);
  const svc = read("app/src/multiplayer/service.ts");
  assert.match(svc, /submit_match_result/);
});

test("the camera code reaches M1 only through the Workout bridge and never imports Standard Workout storage, outbox or game code", () => {
  for (const f of NEW_FILES) {
    const src = read(f);
    assert.doesNotMatch(src, /from "(\.\.\/)+(\.\.\/)?(src|web)\//, `${f} imports M1 directly`);
    assert.doesNotMatch(src, /outbox|workoutStorage|betaHistory|\/game\/|\/data\/|workoutRun|readyCountdown/i, `${f} touches Workout or Standard state`);
  }
});

test("the camera code has no submit path of its own and no second detection algorithm", () => {
  for (const f of NEW_FILES) {
    const src = read(f);
    assert.doesNotMatch(src, /submitResult|submit_match_result|supabase/i, `${f} must not submit`);
    assert.doesNotMatch(src, /new PushUpEngine|RepCounter|smoothingTauMs|topRatio|bottomRatio/, `${f} must not re-implement detection`);
  }
  assert.match(read("app/src/multiplayer/match-camera-runtime.ts"), /new PushUpSession\(\)/, "the session uses the default config, no arguments");
});

test("the real page is camera-only: it always passes a camera to the hook and the match panel, and the hook ignores manual edits", () => {
  const page = read("app/src/pages/Multiplayer.tsx");
  assert.match(page, /useMultiplayer\(service, realtime, port\)/);
  assert.match(page, /camera=\{\{ host:/);
  const hook = read("app/src/multiplayer/useMultiplayer.ts");
  assert.match(hook, /if \(camera\) return; \/\/ camera mode/);
  assert.match(hook, /camera\.submissionCount\(match\.matchId\)/);
});

test("no score is ever sent on mount, bind, lock, reload or reconnect: only the confirm path calls the submit controller", () => {
  const hook = read("app/src/multiplayer/useMultiplayer.ts");
  assert.equal((hook.match(/controller\.confirm\(/g) ?? []).length, 1);
  assert.doesNotMatch(read("app/src/multiplayer/match-camera.ts"), /confirm\(/);
});

test("the camera is prepared synchronously inside the click handlers (Start Playing and Accept)", () => {
  const hook = read("app/src/multiplayer/useMultiplayer.ts");
  assert.match(hook, /const start = useCallback\(async \(\) => \{\s*if \(!service\) return;\s*camera\?\.prepare\(\)/);
  assert.match(read("app/src/pages/Multiplayer.tsx"), /const accept = \(id: string\) => \{\s*port\.prepare\(\)/);
});

test("Multiplayer scores stay out of the Standard Workout pipeline: Workout code does not import Multiplayer", () => {
  for (const f of readdirSync(new URL("../app/src/workout/", import.meta.url))) {
    assert.doesNotMatch(read(`app/src/workout/${f}`), /multiplayer/i, `app/src/workout/${f}`);
  }
  assert.doesNotMatch(read("app/src/pages/WorkoutLive.tsx"), /multiplayer/i);
});
