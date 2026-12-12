#!/usr/bin/env bash
# =============================================================================
# Fitness Arena Stage C: concurrency checks for rewards (two real, committed connections).
#
#   Test 1  two simultaneous VALID, non-overlapping workouts of ONE user (same day), through the real
#           validator + reward trigger. Both may be accepted (READ COMMITTED) or the second may fail with
#           40001 and be retried (REPEATABLE READ). Either way: one reward row per ACCEPTED workout, the
#           XP total equals workout XP + completed mission XP, and no mission or achievement is paid twice.
#   Test 2  two sessions call apply_standard_rewards() on the SAME accepted workout at once: exactly one
#           reward row and one XP grant.
#
# This script COMMITS rows and switches rewards ON for the duration. Because of that it REFUSES to run against
# anything except a throwaway LOCAL PostgreSQL: exactly localhost, 127.0.0.1, [::1], or a validated local Unix
# socket directory (see local_db_guard.sh, which parses the URL; nothing is pattern-matched). It will never run
# against Staging or Production, and there is no override. It is run by supabase/verification/local/run_local.sh
# (and therefore by the GitHub Actions workflow), which builds the throwaway cluster itself.
#
# Exit 0 = PASS. Exit 1 = FAIL. Exit 2 = refused or bad usage.
# =============================================================================
set -euo pipefail

# ---- SAFETY GUARD: must stay above every psql call --------------------------------------------------------
# The parsing and allow-list live in local_db_guard.sh. If that file is missing the script refuses to run.
GUARD_FILE="$(dirname "${BASH_SOURCE[0]}")/local_db_guard.sh"
if [ ! -f "$GUARD_FILE" ]; then
  echo "REFUSED: local_db_guard.sh is missing next to this script. Nothing was run." >&2
  exit 2
fi
# shellcheck source=local_db_guard.sh
. "$GUARD_FILE"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "REFUSED: set DATABASE_URL to a throwaway LOCAL PostgreSQL. Nothing was run." >&2
  exit 2
fi
assert_local_database_url "$DATABASE_URL" || exit 2
readonly DATABASE_URL

# The ONLY way this script talks to a database. It re-validates the target on every single call, so no connection
# can ever be opened without passing the guard, even if code is added or reordered later.
db() {
  assert_local_database_url "$DATABASE_URL" || return 2
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"
}

MODE="${1:-committed}"
case "$MODE" in
  committed)  LEVEL="READ COMMITTED" ;;
  repeatable) LEVEL="REPEATABLE READ" ;;
  *) echo "usage: $0 [committed|repeatable]" >&2; exit 2 ;;
esac

U='00000000-0000-4000-8000-00000000f101'   # dedicated fixture user, never a real account
PREV_RAW="$(db -tA -c "SELECT rewards_enabled FROM public.reward_settings;")"
# psql prints booleans as t / f, which is not valid SQL to assign back. Map explicitly, and refuse anything else.
case "$PREV_RAW" in
  t) PREV=true ;;
  f) PREV=false ;;
  *) echo "FAIL: reward_settings must hold exactly one boolean row (got '$PREV_RAW'); refusing to run" >&2; exit 1 ;;
esac

TMP="$(mktemp -d)"
cleanup() {
  db -c "DELETE FROM auth.users WHERE id = '$U';" >/dev/null 2>&1 \
    || echo "WARNING: could not delete fixture user $U (throwaway database only)" >&2
  db -c "UPDATE public.reward_settings SET rewards_enabled = $PREV;" >/dev/null 2>&1 \
    || echo "WARNING: could not restore rewards_enabled=$PREV (throwaway database only)" >&2
  rm -rf "$TMP"
}
trap cleanup EXIT

EXISTING="$(db -tA -c "SELECT count(*) FROM auth.users WHERE id = '$U';")"
[ "$EXISTING" = "0" ] || { echo "FAIL: fixture user already exists; refusing to run" >&2; exit 1; }

db -c "INSERT INTO auth.users (id) VALUES ('$U');"
db -c "UPDATE public.reward_settings SET rewards_enabled = true;"

BASE="$(db -tA -c "SELECT (now() - interval '5 hours')::text;")"

# ---- Test 1 ---------------------------------------------------------------------------------
cat > "$TMP/a.sql" <<SQL
BEGIN ISOLATION LEVEL $LEVEL;
INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
VALUES ('$U', gen_random_uuid(), 20, 30, '$BASE'::timestamptz, '$BASE'::timestamptz + interval '30 seconds');
SELECT pg_sleep(3);
COMMIT;
SQL
cat > "$TMP/b.sql" <<SQL
BEGIN ISOLATION LEVEL $LEVEL;
INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
VALUES ('$U', gen_random_uuid(), 20, 30, '$BASE'::timestamptz + interval '10 minutes', '$BASE'::timestamptz + interval '10 minutes 30 seconds');
COMMIT;
SQL
db -f "$TMP/a.sql" > "$TMP/a.out" 2>&1 & PID_A=$!
sleep 1
db -f "$TMP/b.sql" > "$TMP/b.out" 2>&1 & PID_B=$!
RC_A=0; RC_B=0
wait "$PID_A" || RC_A=$?
wait "$PID_B" || RC_B=$?
echo "--- test 1 ($MODE): session A exit=$RC_A  session B exit=$RC_B"
[ -s "$TMP/b.out" ] && sed 's/^/  B: /' "$TMP/b.out" || true
# A repeatable-read loser fails with 40001 and nothing is stored for it; the client would retry. Simulate the retry.
if [ "$RC_B" -ne 0 ] && grep -q "could not serialize" "$TMP/b.out"; then
  echo "  B failed with 40001 as designed; retrying B"
  db -f "$TMP/b.sql" >/dev/null
fi

q() { db -tA -c "$1"; }
ACCEPTED="$(q "SELECT count(*) FROM public.workout_submissions WHERE user_id='$U' AND status='accepted';")"
PENDING="$(q "SELECT count(*) FROM public.workout_submissions WHERE user_id='$U' AND status='pending';")"
REWARDED="$(q "SELECT count(*) FROM public.workout_rewards WHERE user_id='$U';")"
XP_OK="$(q "SELECT (SELECT total_xp FROM public.user_progress WHERE user_id='$U') = coalesce((SELECT sum(xp_awarded) FROM public.workout_rewards WHERE user_id='$U'),0) + coalesce((SELECT sum(xp_reward) FROM public.mission_progress WHERE user_id='$U' AND completed_at IS NOT NULL),0);")"
FIRST_ROWS="$(q "SELECT count(*) FROM public.mission_progress WHERE user_id='$U' AND mission_id='beginner-first-workout';")"
ACH_DUPES="$(q "SELECT count(*) - count(DISTINCT achievement_id) FROM public.user_achievements WHERE user_id='$U';")"
echo "  accepted=$ACCEPTED pending=$PENDING rewarded=$REWARDED xp_consistent=$XP_OK first_workout_rows=$FIRST_ROWS achievement_dupes=$ACH_DUPES"
if [ "$ACCEPTED" -ne 2 ] || [ "$PENDING" -ne 0 ] || [ "$REWARDED" -ne "$ACCEPTED" ] || [ "$XP_OK" != "t" ] || [ "$FIRST_ROWS" -ne 1 ] || [ "$ACH_DUPES" -ne 0 ]; then
  echo "FAIL ($MODE) test 1"; exit 1
fi
echo "PASS ($MODE) test 1: one reward per accepted workout, XP consistent, no duplicate mission or achievement"

# ---- Test 2 ---------------------------------------------------------------------------------
SUB="$(db -tA -c "SELECT id FROM public.workout_submissions WHERE user_id='$U' ORDER BY started_at LIMIT 1;")"
XP_BEFORE="$(q "SELECT total_xp FROM public.user_progress WHERE user_id='$U';")"
cat > "$TMP/c.sql" <<SQL
SELECT public.apply_standard_rewards('$SUB');
SQL
db -f "$TMP/c.sql" > "$TMP/c1.out" 2>&1 & P1=$!
db -f "$TMP/c.sql" > "$TMP/c2.out" 2>&1 & P2=$!
wait "$P1" || true; wait "$P2" || true
REWARDED2="$(q "SELECT count(*) FROM public.workout_rewards WHERE user_id='$U';")"
XP_AFTER="$(q "SELECT total_xp FROM public.user_progress WHERE user_id='$U';")"
echo "--- test 2: rewarded=$REWARDED2 xp_before=$XP_BEFORE xp_after=$XP_AFTER"
if [ "$REWARDED2" -ne 2 ] || [ "$XP_BEFORE" != "$XP_AFTER" ]; then echo "FAIL test 2"; exit 1; fi
echo "PASS test 2: replaying an already rewarded workout concurrently changes nothing"
exit 0
