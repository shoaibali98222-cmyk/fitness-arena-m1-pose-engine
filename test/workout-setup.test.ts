import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NAV_ITEMS } from "../app/src/nav.ts";
import { CAMERA_NOTE, CAMERA_STATUS_LABEL, EXERCISE, LIVE_PATH, POSITIONING_STEPS, READINESS_ITEMS, START_NOTE } from "../app/src/workout/setupContent.ts";

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const readFileSyncExists = (rel: string) => { try { readFileSync(new URL(`../${rel}`, import.meta.url)); return true; } catch { return false; } };

test("the setup content names push-ups and gives front-view positioning steps", () => {
  assert.equal(EXERCISE.id, "pushups");
  assert.equal(EXERCISE.label, "Push-ups");
  assert.ok(POSITIONING_STEPS.length >= 3);
  assert.ok(POSITIONING_STEPS.some((s) => /front/i.test(s)), "must mention facing the camera from the front");
  assert.ok(POSITIONING_STEPS.some((s) => /shoulders/i.test(s) && /elbows/i.test(s) && /wrists/i.test(s)), "must name the tracked joints");
});

test("the readiness checklist is non-empty and every item is a complete sentence", () => {
  assert.ok(READINESS_ITEMS.length >= 3);
  for (const item of READINESS_ITEMS) assert.match(item, /\.$/, item);
});

test("camera status is visual only and says it has not been checked", () => {
  assert.equal(CAMERA_STATUS_LABEL, "Not checked");
  assert.match(CAMERA_NOTE, /not requested on this page/);
  assert.match(START_NOTE, /asks for camera access/);
  assert.match(START_NOTE, /not saved to progress/);
});

test("the start action leads to a live placeholder route, inside the app, not a /workout sub-path clash", () => {
  assert.equal(LIVE_PATH, "/workout/live");
  assert.ok(!NAV_ITEMS.some((i) => i.path === LIVE_PATH), "the live route is not a primary nav item");
});

test("the setup page requests no camera and loads no pose model", () => {
  for (const f of ["app/src/pages/WorkoutSetup.tsx", "app/src/workout/setupContent.ts"]) {
    const src = read(f);
    assert.doesNotMatch(src, /getUserMedia|openCamera|loadPoseLandmarker|mediapipe|MODEL_URLS|requestAnimationFrame/i, `${f} must not touch camera or MediaPipe`);
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/, `${f} must not persist anything`);
    assert.doesNotMatch(src, /from\s+["'][^"']*(src|web)\/src\//, `${f} must not import M1 directly`);
  }
});

test("the camera and the pose model are opened only by the live wiring, never by a page", () => {
  const files = ["app/src/pages/WorkoutLive.tsx", "app/src/pages/WorkoutSetup.tsx", "app/src/components/workout/LiveCameraView.tsx"];
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /openCamera|getUserMedia|loadPoseLandmarker|runVideoLoop/, `${f} must not open the camera or model itself`);
  }
  assert.match(read("app/src/workout/liveWiring.ts"), /openCamera\(video, "user"\)/);
  assert.match(read("app/src/workout/liveWiring.ts"), /loadPoseLandmarker\("lite"\)/);
});

function codeOf(rel: string): string {
  return read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // comments may describe rules; code is checked
}

test("no workout code writes progress, XP or storage (Beta is never saved in Step 4B)", () => {
  const files = [
    "app/src/pages/WorkoutLive.tsx", "app/src/workout/liveWiring.ts", "app/src/workout/liveController.ts",
    "app/src/workout/workoutRun.ts", "app/src/components/workout/WorkoutControls.tsx", "app/src/components/workout/WorkoutSummary.tsx",
  ];
  for (const f of files) {
    assert.doesNotMatch(codeOf(f), /saveWorkout|buildWorkoutRecord|xpEarned|setProgress|localStorage|LocalWorkoutStore|LocalProgressRepository|localRepository/, `${f} must not persist or award progress`);
  }
});

test("the engine is started exactly once per attempt, and only from the attempt path in the wiring", () => {
  const wiring = codeOf("app/src/workout/liveWiring.ts");
  assert.equal([...wiring.matchAll(/session\.start\(\)/g)].length, 1, "exactly one session.start() call in the wiring");
  assert.doesNotMatch(wiring, /preview\.start\(\)/, "the preview session is never started");
});

test("the route table keeps every path and nests the pages under the app shell", () => {
  const app = read("app/src/App.tsx");
  assert.match(app, /"\/workout": <WorkoutSetup \/>/);
  assert.match(app, /\{ path: LIVE_PATH, element: <WorkoutLive \/> \}/);
  assert.match(app, /\{ path: DEV_PATH, element: <DevStatus \/> \}/);
  assert.match(app, /\{ path: "\*", element: <NotFound \/> \}/);
  assert.match(app, /element: <AppShell \/>/);
  assert.equal(readFileSyncExists("app/src/pages/WorkoutLivePlaceholder.tsx"), false, "the placeholder is replaced, not kept beside the live page");
  assert.match(read("app/src/main.tsx"), /createBrowserRouter\(appRoutes\)/);
  assert.match(read("app/src/main.tsx"), /<RouterProvider router=\{router\} \/>/);
  assert.doesNotMatch(codeOf("app/src/main.tsx"), /\bBrowserRouter\b/, "the data router replaces BrowserRouter");
});
