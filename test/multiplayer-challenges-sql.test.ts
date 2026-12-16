// Multiplayer Stage M2 (handles and friend challenges), backend only. Static boundaries always run; the database
// suite itself runs through supabase/verification/local/run_local.sh, which the multiplayer-sql test already drives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const M1 = "supabase/migrations/20261214000100_multiplayer_quick_play_core.sql";
const M2 = "supabase/migrations/20261215000100_multiplayer_friend_challenges.sql";

function sqlCode(path: string): string {
  return readFileSync(root + path, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

const m2 = sqlCode(M2);

test("M2 migration exists and sorts after M1", () => {
  assert.ok(existsSync(root + M2), `${M2} is missing`);
  const names = readdirSync(root + "supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
  assert.ok(names.indexOf("20261215000100_multiplayer_friend_challenges.sql") > names.indexOf("20261214000100_multiplayer_quick_play_core.sql"));
});

test("M2 redefines no M1 function body (section 15)", () => {
  const m1Functions = [...sqlCode(M1).matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.([a-z_0-9]+)\s*\(/gi)].map((m) => m[1]);
  assert.ok(m1Functions.length > 10, "M1 defines its functions");
  for (const fn of m1Functions) {
    assert.doesNotMatch(m2, new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fn}\\s*\\(`, "i"), `M2 must not redefine ${fn}`);
  }
});

test("M2 widens the M1 constraints by ALTER only, without touching the M1 file", () => {
  assert.match(m2, /ALTER TABLE public\.matches DROP CONSTRAINT matches_source_check/);
  assert.match(m2, /ALTER TABLE public\.match_rate_limits DROP CONSTRAINT match_rate_limits_action_check/);
  assert.doesNotMatch(m2, /DROP TABLE|TRUNCATE\s+(public\.|TABLE)/i, "no destructive statement");
});

test("no M2 migration bypasses triggers or replication rules", () => {
  for (const token of ["session_replication_role", "DISABLE TRIGGER", "ENABLE TRIGGER"]) {
    assert.ok(!m2.includes(token), `M2 must not contain ${token}`);
  }
});

test("M2 never references Standard workout, reward or Dashboard objects in executable SQL", () => {
  for (const token of ["workout_submissions", "submission_rate_counters", "workout_rewards", "user_progress",
                       "mission_progress", "user_achievements", "reward_settings", "apply_standard_rewards"]) {
    assert.ok(!m2.includes(token), `M2 must not reference ${token}`);
  }
});

test("every M2 client RPC is authenticated-only; the internal helpers are closed to clients", () => {
  for (const fn of ["set_my_handle(text)", "find_player_by_handle(text)", "send_challenge(uuid)",
                    "respond_to_challenge(uuid, boolean)", "cancel_challenge(uuid)", "list_my_challenges()"]) {
    assert.ok(m2.includes(`public.${fn}`), `${fn} is granted or revoked`);
  }
  assert.match(m2, /GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated;/);
  for (const fn of ["match_rate_check", "match_challenges_guard", "profiles_handle_guard"]) {
    assert.match(m2, new RegExp(`REVOKE ALL ON FUNCTION[\\s\\S]*${fn}\\(`), `${fn} is revoked from client roles`);
  }
});

test("client roles keep SELECT only on profiles and match_challenges", () => {
  assert.match(m2, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public\.profiles FROM PUBLIC, anon, authenticated;/);
  assert.match(m2, /GRANT SELECT ON TABLE public\.profiles TO authenticated;/);
  assert.match(m2, /REVOKE ALL ON TABLE public\.match_challenges FROM PUBLIC, anon, authenticated;/);
  assert.match(m2, /GRANT SELECT ON TABLE public\.match_challenges TO authenticated;/);
  assert.ok(!/GRANT\s+(INSERT|UPDATE|DELETE|ALL)[^;]*TO\s+(anon|authenticated)/i.test(m2), "no client write grant");
});

test("the handle format is the one specified in section 14.2, and the reserved-handle policy is enforced server-side", () => {
  assert.match(m2, /\^\[a-z0-9_\]\{3,20\}\$/);
  const fn = m2.slice(m2.indexOf("CREATE FUNCTION public.set_my_handle"), m2.indexOf("CREATE FUNCTION public.find_player_by_handle"));
  assert.ok(fn.length > 0, "set_my_handle is defined");
  for (const word of ["admin", "administrator", "support", "system", "moderator", "staff", "official", "help",
                      "security", "root", "owner", "null", "undefined", "fitnessarena", "fitness_arena"]) {
    assert.ok(fn.includes(word), `set_my_handle reserves ${word}`);
  }
  assert.ok(fn.includes("'reserved_handle'"), "set_my_handle returns reserved_handle");
  assert.ok(fn.indexOf("'reserved_handle'") > fn.indexOf("'invalid_handle'"), "reserved check runs after the format check");
  assert.ok(fn.indexOf("'reserved_handle'") < fn.indexOf("UPDATE public.profiles SET handle"), "reserved check runs before any write");
});

test("the M2 verifier and challenge race are registered in the local runner", () => {
  const runner = readFileSync(root + "supabase/verification/local/run_local.sh", "utf8");
  assert.match(runner, /multiplayer_friend_challenges_verify/);
  assert.match(runner, /multiplayer_challenge_race_verify\.sh/);
});

test("the C4 stress fails on any unexpected result and prints success only after every gate", () => {
  const script = readFileSync(root + "supabase/verification/concurrency/multiplayer_challenge_race_verify.sh", "utf8");
  assert.match(script, /\[ "\$UNEXPECTED" = "0" \] \|\| fail/, "UNEXPECTED must fail the run");
  assert.match(script, /STRESS_SECONDS=60/, "the stress runs for 60 seconds");
  assert.match(script, /STRESS_USERS=10/, "the stress uses 10 users");
  const passLine = script.indexOf('echo "ALL CHALLENGE CONCURRENCY CHECKS PASSED"');
  assert.ok(passLine > script.indexOf('[ "$UNEXPECTED" = "0" ] || fail'), "the all-passed line comes after the gates");
  assert.ok(passLine > script.indexOf("INV_BAD"), "the all-passed line comes after the invariant gate");
  for (const op of ["join_quick_play", "submit_match_result", "leave_match", "get_match_by_id", "respond_to_challenge"]) {
    assert.ok(script.includes(op), `C4 exercises ${op}`);
  }
  assert.ok(!/\|\|\s*true\s*\n\s*echo "ALL/.test(script), "no gate is silenced before the final line");
});

test("column-level REFERENCES on profiles is revoked from PUBLIC, anon and authenticated (Staging finding)", () => {
  assert.match(m2, /REVOKE REFERENCES \(id, display_name, created_at, updated_at\) ON TABLE public\.profiles FROM PUBLIC, anon, authenticated;/);
});
