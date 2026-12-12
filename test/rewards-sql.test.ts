// Runs the REAL database behaviour suite (supabase/verification/standard_rewards_verify.sql plus the Stage A
// verifier) on a throwaway local PostgreSQL cluster, then asserts that every required scenario reported PASS.
// If PostgreSQL server binaries are not installed (initdb, pg_ctl, psql) the suite is SKIPPED with a visible
// reason. Skipped is not passed: run supabase/verification/standard_rewards_verify.sql in Staging instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function hasPostgres(): boolean {
  const dirs = [
    ...(existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").map((v) => `/usr/lib/postgresql/${v}/bin`) : []),
    "/opt/homebrew/opt/postgresql/bin", "/usr/local/opt/postgresql/bin",
  ];
  if (dirs.some((d) => existsSync(`${d}/initdb`))) return true;
  return spawnSync("sh", ["-c", "command -v initdb && command -v psql"], { encoding: "utf8" }).status === 0;
}

const available = process.platform !== "win32" && hasPostgres();
// On CI a missing PostgreSQL must FAIL the build, never silently skip: the whole point of CI is to run these.
const onCi = process.env.GITHUB_ACTIONS === "true" || process.env.CI === "true";
let output = "";
let status: number | null = null;

if (available) {
  const run = spawnSync("bash", ["supabase/verification/local/run_local.sh"], { cwd: root, encoding: "utf8", timeout: 240_000 });
  output = (run.stdout ?? "") + (run.stderr ?? "");
  status = run.status;
}

const skip = available || onCi
  ? false
  : process.platform === "win32"
    ? "SQL behaviour suite NOT RUN: it needs bash + PostgreSQL server binaries. It runs in GitHub Actions (.github/workflows/rewards-sql.yml)"
    : "SQL behaviour suite NOT RUN: PostgreSQL server binaries (initdb, pg_ctl, psql) not found. It runs in GitHub Actions";

// Required scenario -> the verifier check ids that prove it.
const REQUIRED: Array<[string, string[]]> = [
  ["accepted Standard workout earns XP, a mission, an achievement and a streak", ["R3.01a", "R3.01b", "R3.01c", "R3.01d", "R3.01e"]],
  ["rejected workout earns nothing", ["R3.02"]],
  ["pending workout earns nothing", ["R3.03a", "R3.03b"]],
  ["Beta / non-Standard workouts cannot exist server-side and earn nothing", ["R3.04"]],
  ["duplicate processing and duplicate submission earn rewards once", ["R3.05", "R3.06", "R3.08b"]],
  ["switch off earns nothing; backfill rewards missing workouts once", ["R3.07", "R3.08a"]],
  ["mission progress updates, completes once and never pays twice", ["R4.01a", "R4.01c", "R4.01d", "R4.01f", "R4.02a", "R4.02b", "R4.02d", "R4.02e", "R4.04", "R4.05a", "R4.05b"]],
  ["weeks start Monday: Sunday and Monday are different weeks", ["R4.02f", "R4.03"]],
  ["achievements unlock only when requirements are met, once", ["R5.01a", "R5.01b", "R5.01c", "R5.02a", "R5.02b", "R5.03a", "R5.03b"]],
  ["XP stays consistent: workout XP + completed mission XP, achievements add none", ["R5.04"]],
  ["streaks: same-day workouts count once, gaps reset current but keep longest, late submissions reconnect", ["R6.01", "R6.02a", "R6.02b", "R6.03", "R6.04a", "R6.04b"]],
  ["time zones: midnight boundary (Kolkata vs UTC) and daylight saving (New York)", ["R6.05a", "R6.05b", "R6.05c", "R6.06"]],
  ["time zone policy: validated, rate-limited, past days frozen, detect-once never overwrites", ["R6.07a", "R6.07b", "R6.07c", "R6.07d", "R6.07e", "R6.07f", "R6.08"]],
  ["accounts are isolated: one user's rewards never touch or reveal another's", ["R7.01", "R7.02a", "R7.02b", "R7.02c", "R7.03h"]],
  ["clients cannot write rewards, flip the switch or call reward functions; anon reads nothing", ["R7.03a", "R7.03b", "R7.03c", "R7.03d", "R7.03e", "R7.03f", "R7.03g", "R7.04"]],
  ["RLS and privileges on every reward table and function", ["R1.1", "R1.2", "R1.3", "R1.4", "R1.5"]],
  ["a reward failure never blocks or half-applies a workout decision", ["R8.01a", "R8.01b", "R8.02"]],
  ["daily mission rotation in SQL equals the TypeScript rotation", ["R1.7"]],
];

// Concurrency verifier output (run on the same throwaway cluster by run_local.sh).
const RACE: Array<[string, RegExp]> = [
  ["concurrent valid workouts (READ COMMITTED): one reward each, XP consistent, nothing paid twice", /PASS \(committed\) test 1/],
  ["concurrent valid workouts (REPEATABLE READ): 40001 retry path rewards each workout once", /PASS \(repeatable\) test 1/],
  ["concurrent duplicate reward processing of one workout grants it exactly once", /PASS test 2/],
];

test("the SQL verifier ran cleanly end to end", { skip }, () => {
  assert.ok(available, "PostgreSQL server binaries are missing on CI, so the SQL behaviour suite could not run");
  assert.equal(status, 0, output.slice(-3000));
  assert.match(output, /ALL STAGE C CHECKS PASSED/);
  assert.match(output, /ALL LOCAL VERIFIERS PASSED/);
});

for (const [name, ids] of REQUIRED) {
  test(`database: ${name}`, { skip }, () => {
    for (const id of ids) assert.match(output, new RegExp(`PASS ${id.replace(".", "\\.")}\\b`), `missing PASS ${id}`);
  });
}

for (const [name, pattern] of RACE) {
  test(`database: ${name}`, { skip }, () => {
    assert.match(output, pattern);
  });
}
