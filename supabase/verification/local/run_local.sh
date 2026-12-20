#!/usr/bin/env bash
# =============================================================================
# Runs every migration and the verification scripts on a THROWAWAY local PostgreSQL cluster (Linux/macOS/WSL).
# Nothing here touches Supabase. It needs the PostgreSQL server binaries (initdb, pg_ctl, psql) installed.
#
#   bash supabase/verification/local/run_local.sh            # all verifiers
#
# Exit 0 = every script passed. The cluster lives in a temp directory and is deleted on exit.
# =============================================================================
set -euo pipefail
# This script talks ONLY to the throwaway cluster it creates below (via its own Unix socket directory). Clear ambient
# libpq variables so nothing from the caller's shell can redirect a connection elsewhere.
unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

BIN=""
for d in $(ls -d /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql*/bin /usr/local/opt/postgresql*/bin 2>/dev/null | sort -rV) ""; do
  if [ -n "$d" ] && [ -x "$d/initdb" ]; then BIN="$d"; break; fi
  if [ -z "$d" ] && command -v initdb >/dev/null 2>&1; then BIN="$(dirname "$(command -v initdb)")"; fi
done
[ -n "$BIN" ] || { echo "PostgreSQL server binaries (initdb, pg_ctl, psql) not found." >&2; exit 2; }

TMP="$(mktemp -d)"; chmod 755 "$TMP"
RUN=()
if [ "$(id -u)" = 0 ]; then RUN=(runuser -u postgres --); chown postgres "$TMP"; fi
PGDATA="$TMP/data"; SOCK="$TMP"
cleanup() { "${RUN[@]}" "$BIN/pg_ctl" -D "$PGDATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

"${RUN[@]}" "$BIN/initdb" -D "$PGDATA" -A trust -U postgres >/dev/null
"${RUN[@]}" "$BIN/pg_ctl" -D "$PGDATA" -o "-k $SOCK -c listen_addresses='' -c fsync=off" -w -l "$TMP/log" start >/dev/null
PSQL=("${RUN[@]}" "$BIN/psql" -h "$SOCK" -U postgres -X -q -v ON_ERROR_STOP=1)

"${PSQL[@]}" -d postgres -c "CREATE DATABASE fa" >/dev/null
P=("${PSQL[@]}" -d fa)
"${P[@]}" -f "$ROOT/supabase/verification/local/stubs.sql"
for m in "$ROOT"/supabase/migrations/*.sql; do
  case "$(basename "$m")" in 20261211*) "${P[@]}" -f "$ROOT/supabase/verification/local/cloud_defaults.sql" ;; esac
  echo "migration: $(basename "$m")"; "${P[@]}" -f "$m" >/dev/null
done

# The exit status of each verifier is captured directly (never through a pipeline), because with `set -o pipefail`
# a trailing `|| true` would overwrite PIPESTATUS and make a failing verifier look like a pass.
for v in workout_submission_validation_verify standard_rewards_verify multiplayer_quick_play_verify multiplayer_friend_challenges_verify weekly_leaderboard_verify; do
  echo "== $v"
  rc=0
  # psql prints RAISE NOTICE lines on stderr. A non-zero exit (any FAIL / ERROR) fails the run.
  "${P[@]}" -f "$ROOT/supabase/verification/$v.sql" > "$TMP/$v.out" 2>&1 || rc=$?
  { grep -E "PASS|FAIL|ALL .* PASSED|ERROR" "$TMP/$v.out" || true; } | sed -E 's/^psql:[^ ]+ NOTICE:  //'
  if [ "$rc" != 0 ]; then
    echo "FAILED: $v (psql exit $rc). Last lines of output:" >&2
    tail -n 25 "$TMP/$v.out" >&2
    exit 1
  fi
done
# Concurrency checks need COMMITTED rows from two real connections, so they run only here, on the throwaway cluster
# (the script itself refuses any non-local database, validating the parsed host before every connection).
for mode in committed repeatable; do
  echo "== rewards_race_verify ($mode)"
  rc=0
  "${RUN[@]}" env PATH="$BIN:$PATH" DATABASE_URL="postgresql:///fa?host=$SOCK&user=postgres" \
    bash "$ROOT/supabase/verification/concurrency/rewards_race_verify.sh" "$mode" > "$TMP/race_$mode.out" 2>&1 || rc=$?
  { grep -E "^PASS|^FAIL|REFUSED|^WARNING" "$TMP/race_$mode.out" || true; }
  if [ "$rc" != 0 ]; then
    echo "FAILED: rewards_race_verify ($mode) (exit $rc). Last lines of output:" >&2
    tail -n 25 "$TMP/race_$mode.out" >&2
    exit 1
  fi
done
# Multiplayer M1 concurrency checks (committed connections, same local-only guard).
echo "== multiplayer_race_verify"
rc=0
"${RUN[@]}" env PATH="$BIN:$PATH" DATABASE_URL="postgresql:///fa?host=$SOCK&user=postgres" \
  bash "$ROOT/supabase/verification/concurrency/multiplayer_race_verify.sh" > "$TMP/mp_race.out" 2>&1 || rc=$?
{ grep -E "^PASS|^FAIL|REFUSED|^WARNING|^ALL" "$TMP/mp_race.out" || true; }
if [ "$rc" != 0 ]; then
  echo "FAILED: multiplayer_race_verify (exit $rc). Last lines of output:" >&2
  tail -n 25 "$TMP/mp_race.out" >&2
  exit 1
fi
# Multiplayer M2 challenge concurrency checks (committed connections, same local-only guard).
echo "== multiplayer_challenge_race_verify"
rc=0
"${RUN[@]}" env PATH="$BIN:$PATH" DATABASE_URL="postgresql:///fa?host=$SOCK&user=postgres" \
  bash "$ROOT/supabase/verification/concurrency/multiplayer_challenge_race_verify.sh" > "$TMP/mc_race.out" 2>&1 || rc=$?
{ grep -E "^PASS|^FAIL|REFUSED|^WARNING|^ALL" "$TMP/mc_race.out" || true; }
if [ "$rc" != 0 ]; then
  echo "FAILED: multiplayer_challenge_race_verify (exit $rc). Last lines of output:" >&2
  tail -n 25 "$TMP/mc_race.out" >&2
  exit 1
fi
echo "ALL LOCAL VERIFIERS PASSED"