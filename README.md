# Pose Engine (M1, stage 1)

Framework-independent push-up tracking. Input: MediaPipe pose landmarks. Output: phase, rep count, tracking quality, events.
No DOM, React, network or camera access: frames never enter this module. Zero runtime dependencies.

```ts
import { PushUpEngine } from "./src/index.ts";
const engine = new PushUpEngine({ imageSize: { width: 640, height: 480 } });
engine.startCalibration();                    // user holds the top position (arms extended)
const r = engine.processFrame({ timestampMs, landmarks, worldLandmarks }); // landmarks: null = no pose
r.repCount; r.phase; r.tracking.status; r.events;
```

Model choice (Lite/Full) is not in the engine; it only consumes landmarks.

## How it works (front view)
- **Rep signal:** vertical shoulder-to-wrist span, divided by shoulder width (distance-invariant), then divided by the user's own calibrated top value. 1.0 = arms extended; it shrinks as the chest lowers. Mean of locked sides.
- **Why not elbow angle:** from the front the forearm/upper arm foreshorten toward the camera, so 2D elbow angle is unreliable. 2D and 3D elbow angles are still computed per frame as diagnostics only, so M3 traces can show whether either is usable.
- **Tiers:** A (shoulder, elbow, wrist) drives the signal; shoulder and wrist are required, a missing elbow only marks the frame "degraded". B (hip) is a calibration-only plank-posture check (skipped if hips are not visible). C (knee, ankle) is unused.
- **Calibration:** ~1.5 s stable top hold. Sides tracked well enough are locked for the whole workout (no dynamic switching).
- **Quality:** visibility (>= 0.5, as in M0), geometric plausibility, frame-to-frame speed (continuity), brief shoulder-scale hold.
- **Counting:** hysteresis state machine top -> descending -> bottom -> ascending -> top. A rep counts only on return to top after reaching bottom. Shallow and too-fast cycles are rejected with an event. Tracking gaps > 500 ms reject the in-progress rep and force re-acquisition at the top.

## Status: what is and is not verified
- Verified: logic, on **synthetic** data (`npm test`). The generator encodes the engine's own assumptions, so this proves nothing about real-camera accuracy.
- **Not verified:** rep-count accuracy, and every threshold in `src/config.ts`. All are provisional (derived from geometry/physical reasoning, each commented) and must be tuned in M3 against manually counted reps.

## Stage 2: MediaPipe adapter, video loop, trace recorder
Still no React, backend or camera opening in this package. Everything uses structural types, so there is no MediaPipe or DOM import.

- `toPoseFrame(result, t, imageSize)`: MediaPipe result -> `PoseFrame` (first pose, copied, `null` when no pose).
- `runVideoLoop({ video, landmarker, onResult })`: one inference per new camera frame (`requestVideoFrameCallback`, rAF fallback), strictly increasing timestamps, errors contained. Opening the camera and loading the model stay with the app (see M0 `main.js`).
- `PushUpSession`: adapter + engine (+ optional recorder) in one `handleResult` call; this is what a React layer will call later.
- `TraceRecorder`: landmark-only recording (no images or video) with markers, `manualRepCount` ground truth, a frame cap, and compact JSON (~360 KB per 260 frames in tests, so roughly 1.4 KB/frame; plan for ~1.5 MB/min at 17 fps).
- Frames carry their real `imageSize` (phones often deliver other sizes/orientations than the 640x480 requested). It only changes the pixel conversion; the formula and thresholds are unchanged.

```ts
const recorder = new TraceRecorder({ meta: { cameraView: "front", model: "pose_landmarker_lite", device: deviceInfo } });
const session = new PushUpSession({ recorder });
session.start();                                   // begin calibration
const loop = runVideoLoop({
  video, landmarker,                               // HTMLVideoElement + PoseLandmarker (VIDEO mode, numPoses: 1)
  onResult: (res, t, size) => render(session.handleResult(res, t, size)),
  onError: console.error,
});
// ...after the set:
loop.stop(); recorder.setManualRepCount(userCounted); save(recorder.serialize());
```
This wiring has been tested against fakes only, not against the real MediaPipe package or a real camera.

### Collecting M3 data
Record front-view sets with the tester's manual count, then `npm run replay -- trace.json`. It reports `repsCounted`, `manualRepCount` and `difference`. Use `--config overrides.json` to try threshold changes against the same recordings.

## Stage 3: real-camera test page
A minimal page for collecting real front-view data. Plain TypeScript + DOM, compiled by the project's own `tsc`: no bundler, no framework, no new dependencies. It is a testing tool, not the product UI.

What it does: opens the camera, loads MediaPipe Pose Landmarker **Lite** (GPU, falling back to CPU), runs `runVideoLoop` -> `toPoseFrame` -> `PushUpSession`, draws the live skeleton (arm segments the engine is using are highlighted), and shows rep count, phase, tracking quality (with the reason when weak), fps, and a gauge of the rep signal with the top/bottom thresholds. After **Stop** you enter your own count and download the landmark trace (`TraceRecorder`).

Privacy: video is processed on the device and is never recorded, uploaded or stored; only landmark coordinates, timestamps, device info and your notes go into the trace, and only when you press Download. The only network traffic is loading MediaPipe (code from `cdn.jsdelivr.net`, model from `storage.googleapis.com`, same pinned sources as M0) on first use. Self-hosting these is a later step.

Layout: `web/index.html`, `web/src/{main,camera,mediapipe,ui-logic}.ts`, `tools/{build-web,serve}.ts`. The engine in `src/` does not import anything from `web/` (enforced by `test/purity.test.ts`).

### Run it
    npm install
    npm run web          # builds dist/ and serves http://127.0.0.1:8080

Open http://localhost:8080 in Chrome or Edge on the same computer (localhost counts as a secure context, so the camera works). Port busy? Bash: `PORT=9000 node tools/serve.ts dist`; PowerShell: `$env:PORT=9000; node tools/serve.ts dist`.

**On a phone** the camera needs an **https** address; a plain `http://192.168.x.x` address will not work. Either:
1. `cloudflared tunnel --url http://localhost:8080` (or `ngrok http 8080`) while `npm run web` is running, then open the https URL it prints on the phone; or
2. `npm run build:web` and deploy the `dist/` folder to any static https host (for example drag it into Netlify).

### Tester workflow
1. Prop the phone in front of you so head, shoulders and both hands stay in view for the whole movement. Choose "Front camera" and "In front of me" (these go into the trace).
2. Start, allow the camera, get into the top position (arms straight) and hold still until it says calibrated.
3. Do the push-ups and count them yourself.
4. Stop, enter your count, Download trace (a `fitness-arena-trace-*.json` file), and keep it for M3. If you are asked to share a trace, send the file; it contains no images.
5. Offline: `npm run replay -- fitness-arena-trace-....json` prints the engine's count against your count.

Use `?model=full` in the URL to try the Full model for an experiment (default Lite).

### Verification status
- Automated (`npm run check`): typechecks the engine without the DOM lib and the page with it, runs all unit/integration tests, and builds `dist/`.
- `npm run smoke:browser` (optional, needs Playwright + Chromium, which are not project dependencies): drives the page in a real Chromium with its **fake camera device** and a **stubbed MediaPipe module** that emits scripted landmarks. It checks the page flow, error screens, export, offline replay of the downloaded trace, and that only the local server and the MediaPipe CDN are contacted and nothing is posted.
- **Not verified:** the page has not been run with a real camera or the real MediaPipe download. Real pose-detection quality and rep-count accuracy are unknown until M3 (real traces compared with manual counts).

### Known limitations
- Needs internet on first use to fetch MediaPipe; the model is not cached for offline use yet (browser caching may help but is not guaranteed).
- Both shoulders must be visible for scale. Front-view detection quality with a prone user is unproven (see below).
- Stopping while the model is still loading is not possible (Start stays disabled until loading finishes or fails).
- Long recordings are capped at 30,000 frames (~30 min); the page tells you if it was cut short.
- No page-level content-security policy yet (not verifiable here against the real MediaPipe loader); add it when self-hosting.

## Open front-view uncertainties (need real traces)
1. Does Lite localize shoulders and wrists reliably on a prone user facing the camera? (M0: pose present 94.5%, mean key visibility 0.68, but not broken down per landmark.)
2. Does the span signal hold at real camera heights/pitch? The calibration baseline absorbs a constant tilt, not changes during the set.
3. Does the head or torso occlude the hands at the bottom?
4. Is either elbow angle (2D or 3D world) a usable secondary signal?
5. Both shoulders must be visible to get scale (held up to 500 ms). Counting without both shoulders is not supported.

## M2 web app (in progress: Stage 0 skeleton)
Frontend first, mock data, backend later. The M1 engine in `src/` is imported unchanged (`@engine` alias); nothing in `src/` knows about the app.

    app/                 Vite + React 19 + TypeScript + Tailwind 4 SPA
      src/nav.ts           navigation model (pure TS, unit-tested)
      src/components/      AppShell (sidebar on desktop, bottom tabs on phones), Icon, PlaceholderPage
      src/pages/           DevStatus (/dev), NotFound
      public/              favicon, _redirects (Netlify SPA fallback), lab/ (generated, git-ignored)
      vite.config.ts       serves the M1 lab at /lab/ in dev and preview
    web/, tools/         the M1 developer lab and tooling, unchanged

Real screens so far: the **Dashboard** (welcome, level and XP, daily missions, workout overview, weekly activity, achievements, quick navigation). Missions, Rankings, Workout and Multiplayer are still placeholders; the stage each belongs to is recorded in `app/src/nav.ts` and is unchanged.

The dashboard runs on **sample data** (a deterministic mock history relative to today), behind a repository interface (`app/src/data/repository.ts`), so a real API can replace it later without touching the screens.

    game/                pure TypeScript game rules: dates, XP and levels, daily missions,
                         streaks and stats, achievements, dashboard view-model. No React, DOM,
                         storage or clock (callers pass `now`), so a server can reuse it later.
    app/src/data/        repository interface, mock data generator, mock repository, useDashboard hook
    app/src/lib/format.ts  pure presentation helpers (greeting, dates, numbers)
    app/src/components/ui/        Card, ProgressBar, Chip, Avatar, StatTile
    app/src/components/dashboard/ the dashboard sections and DashboardView

Game-balance numbers (XP per rep, level curve, mission targets, level titles) are provisional defaults in `game/`; tune them with real usage. The app is dark by default; `data-theme="light"` on `<html>` switches to the light palette.

### Commands
    npm install
    npm run app:dev        # builds the lab into app/public/lab, then starts Vite (http://localhost:5173)
    npm run app:typecheck  # tsc for the app (React types) and the Vite config
    npm run app:build      # lab + Vite production build -> dist-app/, then verifies it
    npm run app:preview    # serve dist-app/ locally
    npm run check:m2       # everything: M1 check + app typecheck + app build

`/lab/` is the existing M1 developer lab (camera test and trace export). It is a separate static page, so link to it with a normal `<a href>`, not the router.

### Output folders and the live M1 deployment
- `dist/` is still the **M1** build (`npm run build:web`, `npm run web`, `npm run check` are unchanged and do not need the new dependencies). Keep Netlify pointed at it until M2 is verified.
- `dist-app/` is the **M2** build. To cut Netlify over later, change the site settings to build command `npm run app:build`, publish directory `dist-app` (the SPA fallback is already in `app/public/_redirects`, and the lab is included at `/lab/`). To roll back, restore the previous settings or the `m1-baseline` tag.
- Before merging to the production branch, run `npm install` and commit the updated `package-lock.json`.

### Dependencies (pinned)
Exact: `react`, `react-dom` 19.2.8; `tailwindcss` and `@tailwindcss/vite` 4.3.3 (must match each other). Major-bounded: `vite` ^7.1, `@vitejs/plugin-react` ^5, `react-router-dom` ^7, `@types/react` and `@types/react-dom` ^19. `package-lock.json` is what pins the exact resolved versions.

## Dev
Requires Node >= 22.18 (runs TypeScript natively).

    npm install            # typescript and @types/node (dev only)
    npm test               # node --test test/*.test.ts
    npm run typecheck      # engine (no DOM lib) + web page (DOM lib)
    npm run build:web      # compile the page to dist/
    npm run web            # build + serve on localhost
    npm run check          # typecheck + tests + build
    npm run replay -- trace.json [--config overrides.json] [--verbose]
    npm run smoke:browser  # optional real-browser smoke test (needs Playwright)
    # M2 commands: see "M2 web app" above

## Next
M2 product frontend (React, self-hosted model, polished UI), after M3 real-data validation of counting accuracy and threshold tuning.
 
Netlify environment configuration updated.

## Account data and the Standard outbox (reconciled)

**Dashboard data.** Signed in, the Dashboard reads the account's server-accepted workouts through `app/src/data/supabaseProgressRepository.ts` (read-only, owner and `accepted` filters, paginated) and `remoteProgress.ts`, then builds the view with `buildAccountDashboard` (`game/accountDashboard.ts`). That builder takes statistics from accepted records but derives XP, missions, achievements and streaks from `eligibleWorkouts(..., REWARD_GATE)`, so a closed gate (`acceptedRulesets: []`) withholds rewards even if a record carried XP. The view then hides gated elements (`dashboardModes.ts`, `locked`/`showXp` props). `buildDashboard` is unchanged and must not be fed real records directly. Loaded data is tied to its scope (`dashboardScope.ts`), so another account's data never shows during an account change.

**Standard workout submission (B2).** `WorkoutLive` creates a Standard attempt for a signed-in user (owner and UUID fixed when the attempt starts) and submits it through `app/src/data/outbox/` (per-owner storage partitions, owner re-checked before every send, removal only after the server's status was read back). Tests: `test/outbox-isolation.test.ts` (scenarios A–E), `test/standard-submission.test.ts`.

**Known duplication.** The repository contains two outbox libraries: `app/src/outbox/` (earlier, with `test/outbox-core|flush|concurrency.test.ts`, not used by any screen) and `app/src/data/outbox/` (used by the workout screen). They use different storage keys and must not both be wired. Keep one and retire the other deliberately, together with its tests.
