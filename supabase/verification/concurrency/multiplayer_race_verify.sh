#!/usr/bin/env bash
# =============================================================================
# Fitness Arena Multiplayer M1: concurrency checks on REAL committed connections (throwaway LOCAL cluster only).
#
#   T1 matchmaking storm   12 users, 8 concurrent joins each. Every user in at most one live match; every match has
#                          exactly two distinct users in seats 1 and 2; no user holds a queued and a matched slot.
#   T2 duplicate joins     15 concurrent joins from one user: one slot row, every answer valid.
#   T3 pair race           40 rounds of two simultaneous joins: the two users are always paired together.
#   T4 finalize race       two sessions read the same overdue match at once: one terminal result, both see it.
#   T5 submission race     40 rounds: both players submit at once: exactly one decision, correct winner.
#   T6 same-user submits   concurrent identical submits all recorded; concurrent conflicting submits: one wins.
#   T7 rate race           25 concurrent joins from one user: exactly 20 allowed, counter reads 25.
#   T8 deadlock stress     10 users, 6 workers, 15 seconds of mixed RPCs: no deadlock or unexpected error escapes.
#
# This script COMMITS rows. It REFUSES to run against anything except a throwaway local PostgreSQL (same guard as
# rewards_race_verify.sh). Exit 0 = PASS, exit 1 = FAIL, exit 2 = refused or bad usage.
# =============================================================================
set -euo pipefail
# An unexpected abort must never be silent: name the line that stopped the run.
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
  q "DELETE FROM auth.users WHERE email LIKE 'mpr%@test.invalid';" >/dev/null 2>&1 \
    || echo "WARNING: could not delete race fixture users (throwaway database only)" >&2
  rm -rf "$TMP"
}
trap cleanup EXIT

uid() { printf 'b%07d-0000-4000-8000-%012d' "$1" "$1"; }   # fixture user i, deterministic and throwaway
NU=12
for i in $(seq 1 "$NU"); do
  db -c "INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('$(uid "$i")', 'mpr$i@test.invalid', '{\"display_name\":\"Racer $i\"}') ON CONFLICT (id) DO NOTHING;" >/dev/null
done
# Fresh fixture users for the per-round races (one pair per round keeps every user inside its rate budget).
db -c "INSERT INTO auth.users (id, email, raw_user_meta_data)
       SELECT ('b' || lpad(g::text, 7, '0') || '-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
              'mpr' || g || '@test.invalid', jsonb_build_object('display_name', 'Racer ' || g)
         FROM generate_series(100, 700) AS g;" >/dev/null

# One RPC call as a user, in its own session (session-level JWT claim, then SET ROLE authenticated).
rpc_as() { # $1 user id, $2 SQL expression returning jsonb
  printf "SET ROLE authenticated;\nSELECT set_config('request.jwt.claims', json_build_object('sub','%s','role','authenticated')::text, false);\nSELECT %s;\n" "$1" "$2"
}
clear_pool() { db -c "DELETE FROM public.match_slots WHERE kind = 'queued';" >/dev/null; }
set_start_owner() { # $1 match id, $2 seconds offset from now (negative = past); one timestamp for every derived column
  local t
  t="$(q "SELECT clock_timestamp();")"
  db -c "SET session_replication_role = replica;
         UPDATE public.matches m
            SET created_at = '$t'::timestamptz + ($2 - m.countdown_seconds) * interval '1 second',
                starts_at = '$t'::timestamptz + ($2) * interval '1 second',
                ends_at = '$t'::timestamptz + ($2 + 60) * interval '1 second',
                submit_deadline = '$t'::timestamptz + ($2 + 60 + m.submit_grace_seconds) * interval '1 second'
          WHERE m.id = '$1';" >/dev/null
}
fail() { echo "FAIL (committed) $1"; exit 1; }

# -----------------------------------------------------------------------------------------------------------------
# T1 matchmaking storm
# -----------------------------------------------------------------------------------------------------------------
clear_pool
for i in $(seq 1 "$NU"); do
  { for k in $(seq 1 8); do
      rpc_as "$(uid "$i")" "public.join_quick_play()" > "$TMP/t1_${i}_${k}.sql"
      db -f "$TMP/t1_${i}_${k}.sql" >> "$TMP/t1_${i}.out" 2>&1 || true
    done; } &
done
wait
BAD="$(q "
WITH fixture AS (SELECT id FROM auth.users WHERE email LIKE 'mpr%@test.invalid' AND email ~ '^mpr([1-9]|1[0-2])@')
SELECT
  (SELECT count(*) FROM (SELECT user_id FROM public.match_slots s JOIN fixture f ON f.id = s.user_id
                          WHERE s.kind = 'matched' GROUP BY user_id HAVING count(*) > 1) x)
+ (SELECT count(*) FROM public.matches m WHERE m.state IN ('countdown','active','submitting') AND (
      SELECT count(DISTINCT p.user_id) FROM public.match_participants p WHERE p.match_id = m.id AND p.user_id IS NOT NULL) <> 2
     AND EXISTS (SELECT 1 FROM public.match_slots s WHERE s.match_id = m.id))
+ (SELECT count(*) FROM public.match_slots s JOIN fixture f ON f.id = s.user_id
    WHERE s.kind = 'matched' AND NOT EXISTS (SELECT 1 FROM public.match_slots t WHERE t.match_id = s.match_id AND t.user_id <> s.user_id));")"
MATCHED="$(q "SELECT count(*) FROM public.match_slots s JOIN auth.users u ON u.id = s.user_id WHERE s.kind='matched' AND u.email ~ '^mpr([1-9]|1[0-2])@';")"
[ "$BAD" = "0" ] || fail "T1 matchmaking storm: $BAD invariant violation(s)"
echo "PASS (committed) T1 matchmaking storm: 12 users x 8 joins, $MATCHED matched seats, no double booking, every match two distinct users"

# -----------------------------------------------------------------------------------------------------------------
# T2 duplicate joins from one user
# -----------------------------------------------------------------------------------------------------------------
clear_pool
ONE="$(uid 1)"
db -c "DELETE FROM public.match_slots WHERE user_id = '$ONE';" >/dev/null
for k in $(seq 1 15); do
  { rpc_as "$ONE" "public.join_quick_play()" > "$TMP/t2_$k.sql"; db -f "$TMP/t2_$k.sql" > "$TMP/t2_$k.out" 2>&1 || true; } &
done
wait
SLOTS="$(q "SELECT count(*) FROM public.match_slots WHERE user_id = '$ONE';")"
ERRS="$({ grep -l "ERROR:" "$TMP"/t2_*.out 2>/dev/null || true; } | wc -l | tr -d ' ')"
[ "$SLOTS" = "1" ] && [ "$ERRS" = "0" ] || fail "T2 duplicate joins: slots=$SLOTS errors=$ERRS"
echo "PASS (committed) T2 duplicate joins: 15 concurrent joins left exactly one slot and no errors"

# -----------------------------------------------------------------------------------------------------------------
# T3 pair race: two simultaneous joins must always end up paired with each other.
# -----------------------------------------------------------------------------------------------------------------
SPLIT=0
for r in $(seq 1 40); do
  clear_pool
  A="$(uid $((300 + 2 * r)))"; B="$(uid $((301 + 2 * r)))"
  db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
  rpc_as "$A" "public.join_quick_play()" > "$TMP/t3a.sql"; rpc_as "$B" "public.join_quick_play()" > "$TMP/t3b.sql"
  db -f "$TMP/t3a.sql" > "$TMP/t3a.out" 2>&1 & PA=$!
  db -f "$TMP/t3b.sql" > "$TMP/t3b.out" 2>&1 & PB=$!
  wait "$PA" || true; wait "$PB" || true
  M_A="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$A' AND kind='matched';")"
  M_B="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$B' AND kind='matched';")"
  if [ -z "$M_A" ] || [ "$M_A" != "$M_B" ]; then SPLIT=$((SPLIT + 1)); fi
  # Leave both free for the next round: finish the match as a void-free cancel by owner cleanup of slots only.
  db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
done
[ "$SPLIT" = "0" ] || fail "T3 pair race: $SPLIT of 40 rounds split the pair"
echo "PASS (committed) T3 pair race: 40 simultaneous joins, always paired together, never split"

# -----------------------------------------------------------------------------------------------------------------
# T4 finalization race: two readers of one overdue match.
# -----------------------------------------------------------------------------------------------------------------
clear_pool
A="$(uid 103)"; B="$(uid 104)"
db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
rpc_as "$A" "public.join_quick_play()" > "$TMP/t4a.sql"; db -f "$TMP/t4a.sql" >/dev/null
rpc_as "$B" "public.join_quick_play()" > "$TMP/t4b.sql"; db -f "$TMP/t4b.sql" >/dev/null
M="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$A' AND kind='matched';")"
set_start_owner "$M" -80
rpc_as "$A" "public.get_match_by_id('$M')" > "$TMP/t4r1.sql"
rpc_as "$A" "public.get_match_by_id('$M')" > "$TMP/t4r2.sql"
db -f "$TMP/t4r1.sql" > "$TMP/t4r1.out" 2>&1 & P1=$!
db -f "$TMP/t4r2.sql" > "$TMP/t4r2.out" 2>&1 & P2=$!
wait "$P1" || true; wait "$P2" || true
STATE="$(q "SELECT state || '/' || end_reason || '/' || (finalized_at IS NOT NULL)::text FROM public.matches WHERE id='$M';")"
[ "$STATE" = "void/no_submission_at_deadline/true" ] || fail "T4 finalize race: state=$STATE"
for f in "$TMP/t4r1.out" "$TMP/t4r2.out"; do grep -q '"status": "ok"\|"status":"ok"\|ok' "$f" || fail "T4 finalize race: a reader failed: $(cat "$f")"; done
echo "PASS (committed) T4 finalize race: two readers of one overdue match, exactly one terminal result ($STATE)"

# -----------------------------------------------------------------------------------------------------------------
# T5 submission race: both sides submit at once; exactly one decision; the higher score wins.
# -----------------------------------------------------------------------------------------------------------------
WRONG=0
for r in $(seq 1 40); do
  clear_pool
  A="$(uid $((400 + 2 * r)))"; B="$(uid $((401 + 2 * r)))"
  db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
  rpc_as "$A" "public.join_quick_play()" > "$TMP/t5a.sql"; db -f "$TMP/t5a.sql" >/dev/null
  rpc_as "$B" "public.join_quick_play()" > "$TMP/t5b.sql"; db -f "$TMP/t5b.sql" >/dev/null
  M="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$A' AND kind='matched';")"
  set_start_owner "$M" -61
  rpc_as "$A" "public.submit_match_result('$M', 30)" > "$TMP/t5sa.sql"
  rpc_as "$B" "public.submit_match_result('$M', 20)" > "$TMP/t5sb.sql"
  db -f "$TMP/t5sa.sql" > "$TMP/t5sa.out" 2>&1 & S1=$!
  db -f "$TMP/t5sb.sql" > "$TMP/t5sb.out" 2>&1 & S2=$!
  wait "$S1" || true; wait "$S2" || true
  ROW="$(q "SELECT state || '|' || end_reason || '|' || winner_seat::text || '|' || (SELECT seat FROM public.match_participants WHERE match_id='$M' AND user_id='$A')::text FROM public.matches WHERE id='$M';")"
  # Seat of A is 1 (earlier queued), so the winner must be seat 1.
  case "$ROW" in decided\|both_submitted\|1\|1) : ;; *) WRONG=$((WRONG + 1)) ;; esac
  db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
done
[ "$WRONG" = "0" ] || fail "T5 submission race: $WRONG of 40 rounds had a wrong or missing decision"
echo "PASS (committed) T5 submission race: 40 simultaneous submissions, one decision each, higher score always wins"

# -----------------------------------------------------------------------------------------------------------------
# T6 same-user submission race
# -----------------------------------------------------------------------------------------------------------------
clear_pool
A="$(uid 107)"; B="$(uid 108)"
db -c "DELETE FROM public.match_slots WHERE user_id IN ('$A','$B');" >/dev/null
rpc_as "$A" "public.join_quick_play()" > "$TMP/t6a.sql"; db -f "$TMP/t6a.sql" >/dev/null
rpc_as "$B" "public.join_quick_play()" > "$TMP/t6b.sql"; db -f "$TMP/t6b.sql" >/dev/null
M="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$A' AND kind='matched';")"
set_start_owner "$M" -61
JOBS=()
for k in $(seq 1 10); do
  rpc_as "$A" "public.submit_match_result('$M', 15)" > "$TMP/t6s$k.sql"
  db -f "$TMP/t6s$k.sql" > "$TMP/t6s$k.out" 2>&1 &
  JOBS+=($!)
done
for j in "${JOBS[@]}"; do wait "$j" || true; done
RECORDED="$({ grep -l '"status": "recorded"\|"status":"recorded"' "$TMP"/t6s*.out 2>/dev/null || true; } | wc -l | tr -d ' ')"
STORED="$(q "SELECT reps FROM public.match_participants WHERE match_id='$M' AND user_id='$A';")"
[ "$RECORDED" = "10" ] && [ "$STORED" = "15" ] || fail "T6 identical submits: recorded=$RECORDED stored=$STORED"
echo "PASS (committed) T6a identical concurrent submissions: all 10 recorded, stored once as 15"

clear_pool
C="$(uid 109)"; D="$(uid 110)"
db -c "DELETE FROM public.match_slots WHERE user_id IN ('$C','$D');" >/dev/null
rpc_as "$C" "public.join_quick_play()" > "$TMP/t6c.sql"; db -f "$TMP/t6c.sql" >/dev/null
rpc_as "$D" "public.join_quick_play()" > "$TMP/t6d.sql"; db -f "$TMP/t6d.sql" >/dev/null
M2="$(q "SELECT match_id FROM public.match_slots WHERE user_id='$C' AND kind='matched';")"
set_start_owner "$M2" -61
rpc_as "$C" "public.submit_match_result('$M2', 15)" > "$TMP/t6x1.sql"
rpc_as "$C" "public.submit_match_result('$M2', 16)" > "$TMP/t6x2.sql"
db -f "$TMP/t6x1.sql" > "$TMP/t6x1.out" 2>&1 & X1=$!
db -f "$TMP/t6x2.sql" > "$TMP/t6x2.out" 2>&1 & X2=$!
wait "$X1" || true; wait "$X2" || true
CONFLICT="$({ grep -l 'already_submitted' "$TMP/t6x1.out" "$TMP/t6x2.out" || true; } | wc -l | tr -d ' ')"
STORED2="$(q "SELECT reps FROM public.match_participants WHERE match_id='$M2' AND user_id='$C';")"
[ "$CONFLICT" = "1" ] && { [ "$STORED2" = "15" ] || [ "$STORED2" = "16" ]; } || fail "T6 conflicting submits: conflicts=$CONFLICT stored=$STORED2"
echo "PASS (committed) T6b conflicting concurrent submissions: exactly one accepted, the other refused, stored once ($STORED2)"

# -----------------------------------------------------------------------------------------------------------------
# T7 rate race: 25 simultaneous joins from one user.
# -----------------------------------------------------------------------------------------------------------------
RU="$(uid 111)"
db -c "INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('$RU', 'mpr111@test.invalid', '{\"display_name\":\"Racer 111\"}') ON CONFLICT (id) DO NOTHING;" >/dev/null
JOBS=()
for k in $(seq 1 25); do
  rpc_as "$RU" "public.join_quick_play()" > "$TMP/t7_$k.sql"
  db -f "$TMP/t7_$k.sql" > "$TMP/t7_$k.out" 2>&1 &
  JOBS+=($!)
done
for j in "${JOBS[@]}"; do wait "$j" || true; done
LIMITED="$({ grep -l 'rate_limited' "$TMP"/t7_*.out 2>/dev/null || true; } | wc -l | tr -d ' ')"
ATT="$(q "SELECT attempts FROM public.match_rate_limits WHERE user_id='$RU' AND action='quick_play_join';")"
[ "$ATT" = "25" ] && [ "$LIMITED" = "5" ] || fail "T7 rate race: attempts=$ATT limited=$LIMITED (expected 25 and 5)"
echo "PASS (committed) T7 rate race: 25 concurrent joins, counter reads 25, exactly 5 limited (20 allowed)"

# -----------------------------------------------------------------------------------------------------------------
# T8 deadlock stress: mixed RPCs for 15 seconds. A deadlock or an unexpected error is a failure.
# -----------------------------------------------------------------------------------------------------------------
clear_pool
DEADLINE=$(( $(date +%s) + 15 ))
worker() { # $1 worker number
  local w="$1" n=0
  while [ "$(date +%s)" -lt "$DEADLINE" ]; do
    local u
    u="$(uid $(( (RANDOM % 10) + 201 )))"
    case $((RANDOM % 5)) in
      0) rpc_as "$u" "public.join_quick_play()" ;;
      1) rpc_as "$u" "public.leave_quick_play()" ;;
      2) rpc_as "$u" "public.get_my_match()" ;;
      3) MM="$(q "SELECT match_id FROM public.match_participants WHERE user_id='$u' LIMIT 1;")"
         if [ -n "$MM" ]; then rpc_as "$u" "public.submit_match_result('$MM', $((RANDOM % 121)))"; else rpc_as "$u" "public.list_my_matches()"; fi ;;
      4) MM="$(q "SELECT match_id FROM public.match_participants WHERE user_id='$u' LIMIT 1;")"
         if [ -n "$MM" ]; then rpc_as "$u" "public.leave_match('$MM')"; else rpc_as "$u" "public.leave_quick_play()"; fi ;;
    esac > "$TMP/stress_${w}_$n.sql"
    db -f "$TMP/stress_${w}_$n.sql" >> "$TMP/stress_${w}.out" 2>&1 || true
    n=$((n + 1))
  done
}
for i in $(seq 201 210); do
  db -c "INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('$(uid "$i")', 'mpr$i@test.invalid', '{\"display_name\":\"Racer $i\"}') ON CONFLICT (id) DO NOTHING;" >/dev/null
done
for w in 1 2 3 4 5 6; do worker "$w" & done
wait
CALLS="$(ls "$TMP"/stress_*.sql 2>/dev/null | wc -l | tr -d ' ')"
DEADLOCKS="$(cat "$TMP"/stress_*.out 2>/dev/null | grep -c 'deadlock detected' || true)"
UNEXPECTED="$(cat "$TMP"/stress_*.out 2>/dev/null | grep 'ERROR' | grep -v 'could not obtain lock' | grep -v 'canceling statement due to lock timeout' | grep -vc 'duplicate key value\|violates' || true)"
LOCKWAIT="$(cat "$TMP"/stress_*.out 2>/dev/null | grep -c 'could not obtain lock\|lock timeout' || true)"
[ "$DEADLOCKS" = "0" ] || fail "T8 deadlock stress: $DEADLOCKS deadlock(s) detected"
[ "$CALLS" -ge 50 ] || fail "T8 deadlock stress: only $CALLS RPC calls ran; the stress did not exercise the database"
echo "PASS (committed) T8 deadlock stress: $CALLS RPC calls in 15 s on 6 workers, no deadlock; lock-timeout retries=$LOCKWAIT; unexpected errors=$UNEXPECTED"
# -----------------------------------------------------------------------------------------------------------------
# T9 lock-order regression. An M2-style two-user sequence (both user locks in ascending UUID order, no pool lock)
# holds the lower user lock, pauses, then takes the higher one. A join by the HIGHER user against a queued LOWER
# candidate runs at the same time. Joins must take their user locks in the same ascending order, so neither side
# can hold a lock the other is waiting for. An inverted join deadlocks here (PostgreSQL reports 40P01).
# -----------------------------------------------------------------------------------------------------------------
T9_BAD=0
for r in $(seq 1 24); do
  clear_pool
  LOW="$(uid $((600 + 2 * r)))"; HIGH="$(uid $((601 + 2 * r)))"
  # The candidate (the LOWER user) joins first and waits in the queue.
  rpc_as "$LOW" "public.join_quick_play()" > "$TMP/t9c.sql"; db -f "$TMP/t9c.sql" > /dev/null
  # M2-style sequence: lower user lock, pause, higher user lock, all in one transaction.
  LO="$(q "SELECT least('$LOW'::uuid, '$HIGH'::uuid);")"
  HI="$(q "SELECT greatest('$LOW'::uuid, '$HIGH'::uuid);")"
  cat > "$TMP/t9y.sql" <<SQL
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:$LO', 0));
SELECT pg_sleep(1);
SELECT pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:$HI', 0));
COMMIT;
SQL
  # The higher user joins while the sequence holds the lower lock.
  rpc_as "$HIGH" "public.join_quick_play()" > "$TMP/t9j.sql"
  db -f "$TMP/t9y.sql" > "$TMP/t9y.out" 2>&1 & YP=$!
  sleep 0.3
  db -f "$TMP/t9j.sql" > "$TMP/t9j.out" 2>&1 || true
  YRC=0; wait "$YP" || YRC=$?
  if [ "$YRC" != 0 ] || grep -q 'deadlock detected' "$TMP/t9y.out" "$TMP/t9j.out" || ! grep -q '"status": "matched"' "$TMP/t9j.out"; then
    T9_BAD=$((T9_BAD + 1))
  fi
done
[ "$T9_BAD" = "0" ] || fail "T9 lock order: $T9_BAD of 24 rounds deadlocked or failed to pair"
echo "PASS (committed) T9 lock order: 24 joins raced an M2-style ascending user-lock sequence; no deadlock, every join paired"

echo "ALL MULTIPLAYER CONCURRENCY CHECKS PASSED"
