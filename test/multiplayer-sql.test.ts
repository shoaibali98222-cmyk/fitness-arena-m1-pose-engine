// Multiplayer Stage M1 (Quick Play). Two layers:
//  1. STATIC tests read the migration and scripts and always run. They enforce the boundaries of Specification v3:
//     no M2 objects in M1, no reference to Standard workout or reward objects, no trigger bypass in any migration.
//  2. DATABASE tests run the real M1 SQL verifier and the committed concurrency checks on a throwaway local
//     PostgreSQL cluster (supabase/verification/local/run_local.sh). If PostgreSQL server binaries are not installed
//     they are SKIPPED with a visible reason. Skipped is not passed. On CI a missing PostgreSQL FAILS the build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const MIGRATION = "supabase/migrations/20261214000100_multiplayer_quick_play_core.sql";
const VERIFIER = "supabase/verification/multiplayer_quick_play_verify.sql";
const RACE_SCRIPT = "supabase/verification/concurrency/multiplayer_race_verify.sh";
const RUNNER = "supabase/verification/local/run_local.sh";

// Executable SQL only: drop line comments so that explanatory text never triggers or hides a rule.
function sqlCode(path: string): string {
  return readFileSync(root + path, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

const migration = sqlCode(MIGRATION);

// ---------------------------------------------------------------------------- 1. static boundaries (always run)

test("M1 migration exists and is ordered after every existing migration", () => {
  assert.ok(existsSync(root + MIGRATION), `${MIGRATION} is missing`);
  // M1 must come after every existing Standard migration and before the M2 migration (which may be present).
  const names = readdirSync(root + "supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
  const m1 = "20261214000100_multiplayer_quick_play_core.sql";
  const beforeM1 = names.filter((f) => f < m1);
  assert.equal(beforeM1[beforeM1.length - 1], "20261211000100_standard_rewards.sql", "M1 directly follows the Standard migrations");
  const m2 = "20261215000100_multiplayer_friend_challenges.sql";
  if (names.includes(m2)) assert.ok(m2 > m1, "M2 sorts after M1");
});

test("M1 contains no M2 object (challenges, handles, challenge actions, challenge source)", () => {
  for (const token of ["match_challenges", "challenge_id", "handle", "challenge_send", "challenge_respond",
                       "challenge_cancel", "handle_set", "handle_search", "'challenge'"]) {
    assert.ok(!migration.includes(token), `M1 must not reference ${token}`);
  }
});

test("M1 never references Standard workout, reward or Dashboard objects in executable SQL", () => {
  for (const token of ["workout_submissions", "submission_rate_counters", "workout_rewards", "user_progress",
                       "mission_progress", "user_achievements", "reward_settings", "apply_standard_rewards"]) {
    assert.ok(!migration.includes(token), `M1 must not reference ${token}`);
  }
});

test("no migration bypasses triggers or replication rules", () => {
  for (const f of readdirSync(root + "supabase/migrations").filter((x) => x.endsWith(".sql"))) {
    const code = sqlCode("supabase/migrations/" + f);
    for (const token of ["session_replication_role", "DISABLE TRIGGER", "ENABLE TRIGGER"]) {
      assert.ok(!code.includes(token), `${f} must not contain ${token}`);
    }
  }
});

test("every client RPC is authenticated-only and every internal function is revoked from all client roles", () => {
  const clientRpcs = ["join_quick_play()", "leave_quick_play()", "get_my_match()", "get_match_by_id(uuid)",
                      "submit_match_result(uuid, integer)", "leave_match(uuid)", "list_my_matches(integer, timestamptz)"];
  for (const rpc of clientRpcs) {
    assert.ok(migration.includes(`public.${rpc}`), `${rpc} is defined or granted`);
  }
  assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated;/, "client RPCs are granted to authenticated");
  const internal = ["match_consume_rate_limit", "match_create", "match_finalize", "match_advance",
                    "match_build_view", "resolve_overdue_matches"];
  for (const fn of internal) {
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION[\\s\\S]*public\\.${fn}\\(`), `${fn} is revoked from client roles`);
  }
});

test("every Multiplayer table is revoked from anon and authenticated, and clients get SELECT only where needed", () => {
  for (const t of ["match_settings", "match_rate_limits", "matches", "match_participants", "match_slots"]) {
    assert.ok(migration.includes(`public.${t}`), `${t} is created or revoked`);
  }
  assert.match(migration, /REVOKE ALL ON TABLE public\.match_settings[\s\S]*FROM PUBLIC, anon, authenticated;/);
  assert.match(migration, /GRANT SELECT ON TABLE public\.matches, public\.match_participants, public\.match_slots TO authenticated;/);
  assert.ok(!/GRANT\s+(INSERT|UPDATE|DELETE|ALL)[^;]*TO\s+(anon|authenticated)/i.test(migration),
    "no write grant to a client role");
});

test("join_quick_play takes R1, then both user locks in ascending order, then R3, and locks a queue row only last", () => {
  const start = migration.indexOf("CREATE FUNCTION public.join_quick_play()");
  assert.ok(start >= 0, "join_quick_play is defined");
  const body = migration.slice(start, migration.indexOf("$fn$;", start));
  const at = (needle: string) => {
    const i = body.indexOf(needle);
    assert.ok(i >= 0, `join_quick_play contains ${needle}`);
    return i;
  };
  const r1 = at("'fitness-arena:mp:pool'");
  const r2Low = at("least(v_caller, v_candidate)");
  const r2High = at("greatest(v_caller, v_candidate)");
  const r3 = at("match_consume_rate_limit(v_caller, 'quick_play_join')");
  const queueRowLock = at("FOR UPDATE SKIP LOCKED");
  assert.ok(r1 < r2Low && r2Low < r2High && r2High < r3 && r3 < queueRowLock,
    "order must be R1 < ascending user locks < R3 < candidate queue-row lock");
  assert.ok(!body.includes("'fitness-arena:mp:user:' || v_partner"), "the partner's user lock is no longer taken after the queue row");
  // The identification read must not lock anything.
  const snapshot = body.slice(body.indexOf("SELECT s.user_id INTO v_candidate"), r2Low);
  assert.ok(!snapshot.includes("FOR UPDATE"), "candidate identification takes no row lock");
});

test("the M1 verifier and the committed race check are registered in the local runner", () => {
  const runner = readFileSync(root + RUNNER, "utf8");
  assert.match(runner, /multiplayer_quick_play_verify/, "SQL verifier is run by run_local.sh");
  assert.match(runner, /multiplayer_race_verify\.sh/, "race checks are run by run_local.sh");
});

// ---------------------------------------------------------------------------- 2. the throwaway-database suite

function hasPostgres(): boolean {
  const dirs = [
    ...(existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").map((v) => `/usr/lib/postgresql/${v}/bin`) : []),
    "/opt/homebrew/opt/postgresql/bin", "/usr/local/opt/postgresql/bin",
  ];
  if (dirs.some((d) => existsSync(`${d}/initdb`))) return true;
  return spawnSync("sh", ["-c", "command -v initdb && command -v psql"], { encoding: "utf8" }).status === 0;
}

const available = process.platform !== "win32" && hasPostgres();
// On CI a missing PostgreSQL must FAIL the build, never silently skip.
const onCi = process.env.GITHUB_ACTIONS === "true" || process.env.CI === "true";
let output = "";
let status: number | null = null;

if (available) {
  // run_local.sh applies every migration, then the Standard verifiers, the M1 verifier and both concurrency sets.
  const run = spawnSync("bash", [RUNNER], { cwd: root, encoding: "utf8", timeout: 900_000 });
  output = (run.stdout ?? "") + (run.stderr ?? "");
  status = run.status;
}

const skip = available || onCi
  ? false
  : process.platform === "win32"
    ? "Multiplayer SQL suite NOT RUN: it needs bash + PostgreSQL server binaries. It runs in GitHub Actions (.github/workflows/rewards-sql.yml)"
    : "Multiplayer SQL suite NOT RUN: PostgreSQL server binaries (initdb, pg_ctl, psql) not found. It runs in GitHub Actions";

// Required M1 scenario -> verifier check ids that prove it.
const REQUIRED: Array<[string, string[]]> = [
  ["Quick Play: one queue entry per user, repeat joins are idempotent", ["M1.07a", "M1.07b", "M1.07c"]],
  ["Quick Play: a pair is matched with the earlier user in seat 1; one live match per user", ["M1.08a", "M1.08b", "M1.08c", "M1.09", "M1.12", "M1.12b"]],
  ["queued users can leave; a live user cannot leave the queue", ["M1.10a", "M1.10b", "M1.10c", "M1.11"]],
  ["countdown: submissions refused; leaving cancels with no winner and frees both seats", ["M1.13", "M1.14a", "M1.14b", "M1.14c", "M1.14d", "M1.14e"]],
  ["active and submitting: window enforced; repeat and conflicting submissions handled", ["M1.15a", "M1.15b", "M1.15c", "M1.16a", "M1.16b", "M1.16c"]],
  ["opponent sees only that a submission exists; scores revealed only at the result", ["M1.17", "M1.18b"]],
  ["higher score wins; equal scores draw; zero is a valid score", ["M1.18a", "M1.18c", "M1.18d", "M1.19", "M1.20a", "M1.20b"]],
  ["one valid submission at the deadline wins; no submission voids", ["M1.21a", "M1.21b", "M1.22"]],
  ["late submissions are refused and not stored", ["M1.23", "M1.23b"]],
  ["leaving an active match forfeits at once; leaving after submitting keeps the score and the seat", ["M1.24a", "M1.24b", "M1.24c", "M1.25a", "M1.25b", "M1.25c", "M1.25d"]],
  ["overdue matches are resolved exactly once by the sweeper", ["M1.26a", "M1.26b"]],
  ["terminal results and identity are immutable; deletes refused", ["M1.27a", "M1.27b", "M1.27c", "M1.27d", "M1.27e", "M1.27f"]],
  ["clients cannot write, call internal functions, or read settings and rate counters", ["M1.28a", "M1.28b", "M1.28c", "M1.28d", "M1.28e", "M1.28f", "M1.28g", "M1.28h"]],
  ["row visibility: non-participants see nothing; participants see only their own seat", ["M1.29a", "M1.29b", "M1.29c"]],
  ["a failed pairing rolls back as a whole; pairing needs two seats", ["M1.30a", "M1.30b", "M1.30c", "M1.31"]],
  ["rate limits: invalid input is free; 20 joins per window; counter commits; window resets; counters independent", ["M1.32a", "M1.32b", "M1.33a", "M1.33b", "M1.33c", "M1.33d"]],
  ["settings are a protected singleton and snapshot into each match", ["M1.06a", "M1.06b", "M1.06c", "M1.06d", "M1.34a", "M1.34b"]],
  ["catalog: RLS on, no client writes, RPCs client-only, internal functions unreachable", ["M1.01", "M1.02", "M1.03a", "M1.03b", "M1.04", "M1.05"]],
  ["isolation: Standard workouts, rewards, progress and reward switch unchanged; no trigger or function link", ["M1.35", "M1.36a", "M1.36b"]],
];

// Committed concurrency checks (same throwaway cluster, real connections).
const RACE: Array<[string, RegExp]> = [
  ["matchmaking storm: no double booking, every match has two distinct users", /PASS \(committed\) T1/],
  ["duplicate concurrent joins from one user leave exactly one slot", /PASS \(committed\) T2/],
  ["simultaneous pair joins are never split", /PASS \(committed\) T3/],
  ["two readers of one overdue match produce exactly one terminal result", /PASS \(committed\) T4/],
  ["simultaneous submissions produce one decision with the correct winner", /PASS \(committed\) T5/],
  ["identical concurrent submissions record once; conflicting ones: one wins", /PASS \(committed\) T6a[\s\S]*PASS \(committed\) T6b/],
  ["25 concurrent joins: exactly 20 allowed, counter reads 25", /PASS \(committed\) T7/],
  ["6 workers for 15 s of mixed RPCs: no deadlock and no unexpected error", /PASS \(committed\) T8[\s\S]*unexpected errors=0/],
];

test("the Multiplayer SQL runner completed cleanly on the throwaway cluster", { skip }, () => {
  assert.ok(available, "PostgreSQL server binaries are missing on CI, so the Multiplayer SQL suite could not run");
  assert.equal(status, 0, output.slice(-3000));
  assert.match(output, /ALL M1 CHECKS PASSED/);
  assert.match(output, /ALL MULTIPLAYER CONCURRENCY CHECKS PASSED/);
  assert.match(output, /ALL LOCAL VERIFIERS PASSED/);
});

for (const [name, ids] of REQUIRED) {
  test(`database: ${name}`, { skip }, () => {
    for (const id of ids) {
      assert.match(output, new RegExp(`PASS ${id.replace(".", "\\.")}\\b`), `missing PASS ${id}`);
    }
  });
}

for (const [name, pattern] of RACE) {
  test(`database: ${name}`, { skip }, () => {
    assert.match(output, pattern);
  });
}
