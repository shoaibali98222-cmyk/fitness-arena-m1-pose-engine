#!/usr/bin/env bash
# =============================================================================
# Fitness Arena Stage A: two-connection overlap race test.
#
# Runs two real, concurrent transactions for the SAME user with OVERLAPPING workouts
# and checks that at most one ends up 'accepted'.
#
# Expected outcomes (both PASS):
#   committed  (READ COMMITTED):  second submission is rejected with overlaps_accepted_workout.
#   repeatable (REPEATABLE READ): second submission fails with SQLSTATE 40001 and is not inserted.
#
# Why this cannot be fully rolled back: the two sessions must see each other's commits to
# test the race. The script therefore writes committed rows for ONE dedicated fixture user,
# and always deletes that user on exit (ON DELETE CASCADE removes its submissions and lock row).
# Do not point it at a user that holds real data.
#
# Usage (STAGING only):
#   DATABASE_URL='postgresql://...staging...' ./overlap_race_verify.sh committed
#   DATABASE_URL='postgresql://...staging...' ./overlap_race_verify.sh repeatable
# Exit 0 = PASS (at most one accepted, nothing pending). Exit 1 = FAIL.
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL to the STAGING connection string; never commit it}"
MODE="${1:-committed}"
case "$MODE" in
  committed)  LEVEL="READ COMMITTED" ;;
  repeatable) LEVEL="REPEATABLE READ" ;;
  *) echo "usage: $0 [committed|repeatable]" >&2; exit 2 ;;
esac

U='00000000-0000-4000-8000-00000000f001'   # dedicated fixture user, never a real account
PSQL=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1)
TMP="$(mktemp -d)"

cleanup() {
  "${PSQL[@]}" -c "DELETE FROM auth.users WHERE id = '$U';" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

# Refuse to run if the fixture user already exists (protects against reusing a real row).
EXISTING="$("${PSQL[@]}" -tA -c "SELECT count(*) FROM auth.users WHERE id = '$U';")"
if [ "$EXISTING" != "0" ]; then
  echo "FAIL: fixture user already exists; refusing to run" >&2
  exit 1
fi

"${PSQL[@]}" -c "INSERT INTO auth.users (id) VALUES ('$U');"

# Shared base time so both sessions use the same clock.
BASE="$("${PSQL[@]}" -tA -c "SELECT (now() - interval '2 hours')::text;")"

# Session A: workout [base, base+30s]. Holds its transaction open for 4 s before committing.
cat > "$TMP/a.sql" <<SQL
BEGIN ISOLATION LEVEL $LEVEL;
INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
VALUES ('$U', gen_random_uuid(), 10, 30, '$BASE'::timestamptz, '$BASE'::timestamptz + interval '30 seconds');
SELECT pg_sleep(4);
COMMIT;
SQL

# Session B: workout [base+10s, base+40s]. Overlaps A. Starts 1 s later, while A is still open.
cat > "$TMP/b.sql" <<SQL
BEGIN ISOLATION LEVEL $LEVEL;
INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
VALUES ('$U', gen_random_uuid(), 10, 30, '$BASE'::timestamptz + interval '10 seconds', '$BASE'::timestamptz + interval '40 seconds');
COMMIT;
SQL

"${PSQL[@]}" -f "$TMP/a.sql" > "$TMP/a.out" 2>&1 & PID_A=$!
sleep 1
"${PSQL[@]}" -f "$TMP/b.sql" > "$TMP/b.out" 2>&1 & PID_B=$!

RC_A=0; RC_B=0
wait "$PID_A" || RC_A=$?
wait "$PID_B" || RC_B=$?

echo "--- session A exit=$RC_A  session B exit=$RC_B"
[ -s "$TMP/a.out" ] && sed 's/^/  A: /' "$TMP/a.out" || true
[ -s "$TMP/b.out" ] && sed 's/^/  B: /' "$TMP/b.out" || true

echo "--- resulting rows for fixture user:"
"${PSQL[@]}" -tA -F ' | ' -c "SELECT started_at, status, coalesce(rejection_reason,'-') FROM public.workout_submissions WHERE user_id = '$U' ORDER BY started_at;"

ACCEPTED="$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.workout_submissions WHERE user_id = '$U' AND status = 'accepted';")"
PENDING="$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.workout_submissions WHERE user_id = '$U' AND status = 'pending';")"

if [ "$ACCEPTED" -le 1 ] && [ "$PENDING" -eq 0 ]; then
  echo "PASS ($MODE): accepted=$ACCEPTED pending=$PENDING (at most one overlapping workout accepted)"
  exit 0
fi
echo "FAIL ($MODE): accepted=$ACCEPTED pending=$PENDING"
exit 1
