import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Recursively lists the .ts and .tsx files under a directory. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}
const appDir = fileURLToPath(new URL("../app/src", import.meta.url));
const rankingFiles = [
  ...walk(`${appDir}/data/rankings`),
  ...walk(`${appDir}/components/rankings`),
  `${appDir}/pages/Rankings.tsx`,
];
const read = (p: string) => readFileSync(p, "utf8");
/** Executable code only: comments and JSX text are removed, so doc notes and user copy are not mistaken for code. */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
/** The module specifiers this file imports. */
const imports = (p: string) => [...read(p).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);

test("test fixtures never enter the app: nothing under app/src imports them", () => {
  for (const f of walk(appDir)) {
    assert.doesNotMatch(read(f), /fixtures\//, `${f} imports a test fixture`);
  }
});

test("the rankings code has no sample players, names or invented ratings", () => {
  for (const f of rankingFiles) {
    assert.doesNotMatch(code(f), /Fixture [AB]|Alex Morgan|Sam |Player \d|Sample/i, `${f} contains sample content in code`);
  }
});

test("the rankings code cannot reach Beta history, storage or the reward gate through an import", () => {
  for (const f of rankingFiles) {
    for (const spec of imports(f)) {
      assert.doesNotMatch(spec, /betaHistory|betaPractice|workoutStorage|missionSkips|eligibility|missionTiers|practice|missionsView|localRepository/i, `${f} imports ${spec}`);
    }
  }
});

test("the rankings code holds no rating thresholds, divisions or scoring rules", () => {
  for (const f of rankingFiles) {
    assert.doesNotMatch(code(f), /threshold|division\s*[:=]\s*\d|>=\s*\d{3,}|\bK\s*=\s*\d/i, `${f} hard-codes a rating rule`);
  }
});

test("the page talks to the data only through the hook, never the service's methods", () => {
  const page = code(`${appDir}/pages/Rankings.tsx`);
  assert.match(page, /useRankings\(/);
  assert.doesNotMatch(page, /localRankingsService\.get/, "the page calls the hook, not the service methods");
});

test("the rankings screen does not import Dashboard or Missions logic", () => {
  for (const f of rankingFiles) {
    assert.doesNotMatch(code(f), /buildDashboard|dailyMissions/, `${f} touches Dashboard or Missions logic`);
  }
});

test("the route for /rankings points at the real page", () => {
  assert.match(read(`${appDir}/App.tsx`), /"\/rankings": <Rankings \/>/);
});
