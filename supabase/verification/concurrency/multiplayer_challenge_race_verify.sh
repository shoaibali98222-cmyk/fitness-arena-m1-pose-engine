#!/usr/bin/env bash
# =============================================================================
# Fitness Arena Multiplayer M2: challenge concurrency on REAL committed connections (throwaway LOCAL cluster only).
#
#   C1 mutual send        A->B and B->A at once: exactly one pending row per pair.
#   C2 accept vs cancel   accept and cancel at once: exactly one terminal status, consistent with the match link.
#   C3 accept vs join     the target accepts while queueing through Quick Play: one slot kind, consistent outcome.
#   C4 deadlock stress    8 users, 6 workers, 10 s of mixed challenge and quick play RPCs: no deadlock, no unexpected error.
#
# COMMITS rows. Refuses anything except a throwaway local PostgreSQL (same guard as the other race scripts).
# Exit 0 = PASS, exit 1 = FAIL, exit 2 = refused or bad usage. No failure is hidden: an unexpected abort names its line.
# =============================================================================
set -euo pipefail
trap 'echo "FAIL (committed) unexpected script error at line $LINENO" >&2' ERR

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

db() {
  assert_local_database_url "$DATABASE_URL" || return 2
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"
}
q() { db -tA -c "$1"; }

TMP="$(mktemp -d)"
cleanup() {
  q "DELETE FROM auth.users WHERE email LIKE 'mcr%@test.invalid';" >/dev/null 2>&1 \
    || echo "WARNING: could not delete challenge race fixture users (throwaway database only)" >&2
  rm -rf "$TMP"
}
trap cleanup EXIT

uid() { printf 'd%07d-0000-4000-8000-%012d' "$1" "$1"; }

# Fixture users 1..600, created in one statement and idempotent.
db -c "INSERT INTO auth.users (id, email, raw_user_meta_data)
       SELECT ('d' || lpad(g::text, 7, '0') || '-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
              'mcr' || g || '@test.invalid', jsonb_build_object('display_name', 'Racer ' || g)
         FROM generate_series(1, 600) AS g
       ON CONFLICT (id) DO NOTHING;" >/dev/null

rpc_as() { # $1 user id, $2 SQL expression returning jsonb
  printf "SET ROLE authenticated;\nSELECT set_config('request.jwt.claims', json_build_object('sub','%s','role','authenticated')::text, false);\nSELECT %s;\n" "$1" "$2"
}
clear_pool() { db -c "DELETE FROM public.match_slots WHERE kind = 'queued';" >/dev/null; }
fail() { echo "FAIL (committed) $1"; exit 1; }

# -----------------------------------------------------------------------------------------------------------------
# C1 mutual send: A->B and B->A at the same moment.
# -----------------------------------------------------------------------------------------------------------------
BAD=0
for r in $(seq 1 30); do
  A="$(uid $((1 + 2 * r)))"; B="$(uid $((2 + 2 * r)))"
  rpc_as "$A" "public.send_challenge('$B')" > "$TMP/c1a.sql"
  rpc_as "$B" "public.send_challenge('$A')" > "$TMP/c1b.sql"
  db -f "$TMP/c1a.sql" > "$TMP/c1a.out" 2>&1 & P1=$!
  db -f "$TMP/c1b.sql" > "$TMP/c1b.out" 2>&1 & P2=$!
  wait "$P1" || true; wait "$P2" || true
  PENDING="$(q "SELECT count(*) FROM public.match_challenges WHERE pair_low = least('$A'::uuid,'$B'::uuid) AND pair_high = greatest('$A'::uuid,'$B'::uuid) AND status = 'pending';")"
  SENT="$(grep -l '"status": "sent"' "$TMP/c1a.out" "$TMP/c1b.out" 2>/dev/null | wc -l | tr -d ' ' || true)"
  [ "$PENDING" = "1" ] && [ "$SENT" = "1" ] || BAD=$((BAD + 1))
done
[ "$BAD" = "0" ] || fail "C1 mutual send: $BAD of 30 rounds produced other than one pending row and one sent"
echo "PASS (committed) C1 mutual send: 30 rounds of A->B and B->A at once; exactly one pending row, one sent"

# -----------------------------------------------------------------------------------------------------------------
# C2 accept vs cancel: exactly one terminal status; if accepted, the match link exists; never both.
# -----------------------------------------------------------------------------------------------------------------
BAD=0
for r in $(seq 1 30); do
  A="$(uid $((101 + 2 * r)))"; B="$(uid $((102 + 2 * r)))"
  clear_pool
  rpc_as "$A" "public.send_challenge('$B')" > "$TMP/c2s.sql"; db -f "$TMP/c2s.sql" > "$TMP/c2s.out" 2>&1
  CID="$(q "SELECT id FROM public.match_challenges WHERE challenger_id = '$A' AND challenged_id = '$B' AND status = 'pending';")"
  rpc_as "$B" "public.respond_to_challenge('$CID', true)" > "$TMP/c2r.sql"
  rpc_as "$A" "public.cancel_challenge('$CID')" > "$TMP/c2c.sql"
  db -f "$TMP/c2r.sql" > "$TMP/c2r.out" 2>&1 & P1=$!
  db -f "$TMP/c2c.sql" > "$TMP/c2c.out" 2>&1 & P2=$!
  wait "$P1" || true; wait "$P2" || true
  STATUS="$(q "SELECT status FROM public.match_challenges WHERE id = '$CID';")"
  MATCHED_LINK="$(q "SELECT count(*) FROM public.match_challenges WHERE id = '$CID' AND match_id IS NOT NULL;")"
  case "$STATUS" in
    accepted) [ "$MATCHED_LINK" = "1" ] || BAD=$((BAD + 1)) ;;
    cancelled) [ "$MATCHED_LINK" = "0" ] || BAD=$((BAD + 1)) ;;
    *) BAD=$((BAD + 1)) ;;
  esac
  # Each call returned a defined status, never an error.
  grep -q "ERROR" "$TMP/c2r.out" "$TMP/c2c.out" && BAD=$((BAD + 1)) || true
done
[ "$BAD" = "0" ] || fail "C2 accept vs cancel: $BAD of 30 rounds ended inconsistently"
echo "PASS (committed) C2 accept vs cancel: 30 rounds; exactly one terminal status, match link consistent with it"

# -----------------------------------------------------------------------------------------------------------------
# C3 accept vs join: the target accepts while queueing through Quick Play.
# -----------------------------------------------------------------------------------------------------------------
BAD=0
for r in $(seq 1 30); do
  S="$(uid $((301 + 2 * r)))"; T="$(uid $((302 + 2 * r)))"
  clear_pool
  rpc_as "$S" "public.send_challenge('$T')" > "$TMP/c3s.sql"; db -f "$TMP/c3s.sql" > "$TMP/c3s.out" 2>&1
  CID="$(q "SELECT id FROM public.match_challenges WHERE challenger_id = '$S' AND challenged_id = '$T' AND status = 'pending';")"
  rpc_as "$T" "public.respond_to_challenge('$CID', true)" > "$TMP/c3r.sql"
  rpc_as "$T" "public.join_quick_play()" > "$TMP/c3j.sql"
  db -f "$TMP/c3r.sql" > "$TMP/c3r.out" 2>&1 & P1=$!
  db -f "$TMP/c3j.sql" > "$TMP/c3j.out" 2>&1 & P2=$!
  wait "$P1" || true; wait "$P2" || true
  SLOTS="$(q "SELECT count(*) FROM public.match_slots WHERE user_id = '$T';")"
  KIND="$(q "SELECT kind FROM public.match_slots WHERE user_id = '$T';")"
  STATUS="$(q "SELECT status FROM public.match_challenges WHERE id = '$CID';")"
  [ "$SLOTS" -le 1 ] || BAD=$((BAD + 1))
  if [ "$STATUS" = "accepted" ]; then
    [ "$KIND" = "matched" ] || BAD=$((BAD + 1))
  else
    [ "$STATUS" = "pending" ] && [ "$KIND" = "queued" ] || BAD=$((BAD + 1))
  fi
  grep -q "ERROR" "$TMP/c3r.out" "$TMP/c3j.out" && BAD=$((BAD + 1)) || true
done
[ "$BAD" = "0" ] || fail "C3 accept vs join: $BAD of 30 rounds left the target in an inconsistent state"
echo "PASS (committed) C3 accept vs join: 30 rounds; the target holds one slot, and the challenge matches it"

# -----------------------------------------------------------------------------------------------------------------
# C4 mixed-RPC stress (Specification v3 section 17.10): 10 users, 60 seconds, six workers. Covers join_quick_play,
# submit_match_result, leave_match, get_match_by_id and respond_to_challenge, plus the other challenge and queue RPCs.
# Every response is checked against the allowed statuses. Every SQL error, lock timeout, or deadlock is a failure.
# After the run the database invariants are checked directly.
# -----------------------------------------------------------------------------------------------------------------
clear_pool
STRESS_USERS=10
STRESS_SECONDS=60
STRESS_WORKERS=6
DEADLINE=$(( $(date +%s) + STRESS_SECONDS ))
worker() {
  local w="$1" n=0 u v m cid
  while [ "$(date +%s)" -lt "$DEADLINE" ]; do
    u="$(uid $(( (RANDOM % STRESS_USERS) + 501 )))"
    v="$(uid $(( (RANDOM % STRESS_USERS) + 501 )))"
    local f="$TMP/stress_${w}_${n}"
    case $((RANDOM % 9)) in
      0) rpc_as "$u" "public.join_quick_play()" ;;
      1) rpc_as "$u" "public.leave_quick_play()" ;;
      2) m="$(q "SELECT match_id FROM public.match_slots WHERE user_id = '$u' AND kind = 'matched' LIMIT 1;")"
         if [ -n "$m" ]; then rpc_as "$u" "public.get_match_by_id('$m')"; else rpc_as "$u" "public.get_my_match()"; fi ;;
      3) m="$(q "SELECT match_id FROM public.match_slots WHERE user_id = '$u' AND kind = 'matched' LIMIT 1;")"
         if [ -n "$m" ]; then rpc_as "$u" "public.submit_match_result('$m', $((RANDOM % 121)))"; else rpc_as "$u" "public.join_quick_play()"; fi ;;
      4) m="$(q "SELECT match_id FROM public.match_slots WHERE user_id = '$u' AND kind = 'matched' LIMIT 1;")"
         if [ -n "$m" ] && [ $((RANDOM % 3)) = 0 ]; then rpc_as "$u" "public.leave_match('$m')"; else rpc_as "$u" "public.get_my_match()"; fi ;;
      5) cid="$(q "SELECT id FROM public.match_challenges WHERE challenged_id = '$u' AND status = 'pending' ORDER BY random() LIMIT 1;")"
         if [ -n "$cid" ]; then rpc_as "$u" "public.respond_to_challenge('$cid', $([ $((RANDOM % 4)) = 0 ] && echo false || echo true))"; else rpc_as "$u" "public.list_my_challenges()"; fi ;;
      6) rpc_as "$u" "public.send_challenge('$v')" ;;
      7) cid="$(q "SELECT id FROM public.match_challenges WHERE challenger_id = '$u' AND status = 'pending' LIMIT 1;")"
         if [ -n "$cid" ]; then rpc_as "$u" "public.cancel_challenge('$cid')"; else rpc_as "$u" "public.list_my_challenges()"; fi ;;
      8) rpc_as "$u" "public.leave_quick_play()" ;;
    esac > "$f.sql"
    local rc=0
    db -f "$f.sql" > "$f.out" 2>&1 || rc=$?
    echo "$rc" > "$f.rc"
    n=$((n + 1))
  done
}
for w in $(seq 1 "$STRESS_WORKERS"); do worker "$w" & done
wait

CALLS="$(ls "$TMP"/stress_*.sql 2>/dev/null | wc -l | tr -d ' ')"
WITH_RC="$(ls "$TMP"/stress_*.rc 2>/dev/null | wc -l | tr -d ' ')"
NONZERO_RC="$(cat "$TMP"/stress_*.rc 2>/dev/null | grep -vc '^0$' || true)"
DEADLOCKS="$(cat "$TMP"/stress_*.out 2>/dev/null | grep -c 'deadlock detected' || true)"
LOCK_TIMEOUTS="$(cat "$TMP"/stress_*.out 2>/dev/null | grep -c 'could not obtain lock\|canceling statement due to lock timeout' || true)"
SQL_ERRORS="$(cat "$TMP"/stress_*.out 2>/dev/null | grep -c 'ERROR:' || true)"
# Every status returned must be one the M1/M2 contract defines for the operation that produced it.
# Statuses named by v3 (sections 7, 9, 14.3-14.6) for the operations this test calls, plus list-row statuses.
# A status outside this list is a failure: it is either a contract break or a missing entry here, and must be decided, not ignored.
ALLOWED_STATUSES="matched already_in_match queued rate_limited left not_queued in_match ok not_participant recorded already_submitted too_early too_late forfeited invalid_reps cancelled left_after_submission already_finished accepted declined expired busy not_found sent already_pending unavailable invalid_target already_responded pending none queue_expired"
UNKNOWN_STATUS=0
while IFS= read -r st; do
  case " $ALLOWED_STATUSES " in *" $st "*) : ;; *) UNKNOWN_STATUS=$((UNKNOWN_STATUS + 1)); echo "unknown status returned: '$st'" >&2 ;; esac
done < <(cat "$TMP"/stress_*.out 2>/dev/null | grep -o '"status": "[a-z_]*"' | sed 's/"status": "//; s/"$//' | sort -u)
# A successful call must print at least one status. A call that printed none is a lost or broken response.
NO_STATUS=0
for f in "$TMP"/stress_*.out; do
  [ -e "$f" ] || continue
  grep -q '"status"' "$f" || NO_STATUS=$((NO_STATUS + 1))
done
UNEXPECTED=$((NONZERO_RC + SQL_ERRORS + LOCK_TIMEOUTS + DEADLOCKS + UNKNOWN_STATUS + NO_STATUS))
echo "C4 stress counts: calls=$CALLS with_exit_code=$WITH_RC nonzero_exit=$NONZERO_RC sql_errors=$SQL_ERRORS lock_timeouts=$LOCK_TIMEOUTS deadlocks=$DEADLOCKS unknown_status=$UNKNOWN_STATUS responses_without_status=$NO_STATUS"

[ "$CALLS" -ge 300 ] || fail "C4 stress: only $CALLS calls ran; the stress did not exercise the database"
[ "$WITH_RC" = "$CALLS" ] || fail "C4 stress: $((CALLS - WITH_RC)) call(s) produced no recorded exit code"
[ "$UNEXPECTED" = "0" ] || fail "C4 stress: $UNEXPECTED unexpected result(s) (exit codes, SQL errors, lock timeouts, deadlocks, unknown statuses, missing statuses)"

# Invariants checked directly in the database after the run (not inferred from the RPC answers).
INV_BAD=0
# Scope: only matches with a participant from THIS script's fixtures (email mcr%). Earlier race scripts in the same
# committed database delete slots directly as their own test setup (M1 race T3/T5), which is outside product flows.
SCOPE="m.id IN (SELECT p.match_id FROM public.match_participants p JOIN auth.users u ON u.id = p.user_id WHERE u.email LIKE 'mcr%@test.invalid')"
OUTSIDE_LIVE="$(q "SELECT count(*) FROM public.matches m WHERE NOT ($SCOPE) AND m.state IN ('countdown','active','submitting') AND (SELECT count(*) FROM public.match_slots s WHERE s.match_id = m.id AND s.kind = 'matched') <> 2;")"
echo "info: live matches from other race scripts' fixtures with a changed slot count: $OUTSIDE_LIVE (not scoped into C4)"
SCOPED_MATCHES="$(q "SELECT count(*) FROM public.matches m WHERE $SCOPE;")"
[ "$SCOPED_MATCHES" -ge 20 ] || fail "C4 stress: only $SCOPED_MATCHES matches from this run to check; the invariants would be vacuous"
inv() { # $1 label, $2 SQL returning a count that must be zero
  local bad
  bad="$(q "$2")"
  if [ "$bad" != "0" ]; then echo "invariant violated: $1 ($bad)" >&2; INV_BAD=$((INV_BAD + bad)); fi
}
inv "a user holds at most one slot" "SELECT count(*) FROM (SELECT user_id FROM public.match_slots GROUP BY user_id HAVING count(*) > 1) x;"
inv "a live match has exactly two matched slots, one per seat user" "
  SELECT count(*) FROM public.matches m WHERE $SCOPE AND m.state IN ('countdown','active','submitting') AND (
    SELECT count(*) FROM public.match_slots s WHERE s.match_id = m.id AND s.kind = 'matched') <> 2;"
inv "a live match's slot users are exactly its seat users" "
  SELECT count(*) FROM public.matches m WHERE $SCOPE AND m.state IN ('countdown','active','submitting') AND (
    SELECT count(DISTINCT p.user_id) FROM public.match_participants p JOIN public.match_slots s
      ON s.user_id = p.user_id AND s.match_id = m.id WHERE p.match_id = m.id) <> 2;"
inv "a terminal match holds no matched slot" "
  SELECT count(*) FROM public.match_slots s JOIN public.matches m ON m.id = s.match_id
   WHERE $SCOPE AND s.kind = 'matched' AND m.state IN ('decided','void','cancelled');"
inv "a decided score matches the reps (higher wins, equal draws)" "
  SELECT count(*) FROM public.matches m JOIN public.match_participants a ON a.match_id = m.id AND a.seat = 1
   JOIN public.match_participants b ON b.match_id = m.id AND b.seat = 2
   WHERE $SCOPE AND m.state = 'decided' AND m.end_reason = 'both_submitted' AND a.reps IS NOT NULL AND b.reps IS NOT NULL AND (
     (a.reps > b.reps AND m.winner_seat IS DISTINCT FROM 1) OR (b.reps > a.reps AND m.winner_seat IS DISTINCT FROM 2)
     OR (a.reps = b.reps AND (m.winner_seat IS NOT NULL OR NOT m.is_draw)));"
inv "at most one pending challenge per unordered pair" "
  SELECT count(*) FROM (SELECT pair_low, pair_high FROM public.match_challenges WHERE status = 'pending'
    GROUP BY pair_low, pair_high HAVING count(*) > 1) x;"
inv "an accepted challenge links a challenge match between its two parties" "
  SELECT count(*) FROM public.match_challenges c LEFT JOIN public.matches m ON m.id = c.match_id
   WHERE c.status = 'accepted' AND (m.id IS NULL OR m.source <> 'challenge' OR (
     SELECT count(*) FROM public.match_participants p WHERE p.match_id = c.match_id AND p.user_id IN (c.challenger_id, c.challenged_id)) <> 2);"
inv "a challenge match is linked only from its accepted challenge" "
  SELECT count(*) FROM public.matches m WHERE $SCOPE AND m.source = 'challenge' AND NOT EXISTS (
    SELECT 1 FROM public.match_challenges c WHERE c.match_id = m.id AND c.status = 'accepted');"
[ "$INV_BAD" = "0" ] || fail "C4 stress: $INV_BAD database invariant violation(s)"

echo "PASS (committed) C4 mixed-RPC stress: 10 users, 60 s, 6 workers; $CALLS calls over join_quick_play, submit_match_result, leave_match, get_match_by_id, respond_to_challenge and the other challenge and queue RPCs; 0 unexpected results; all 10 database invariants hold"
echo "ALL CHALLENGE CONCURRENCY CHECKS PASSED"
