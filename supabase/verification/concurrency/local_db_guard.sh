#!/usr/bin/env bash
# =============================================================================
# Strict "throwaway LOCAL PostgreSQL only" guard. SOURCED by rewards_race_verify.sh; never executed on its own.
#
#   assert_local_database_url "<url>"   returns 0 only for an unambiguous local target, otherwise prints
#                                       "REFUSED: ..." to stderr and returns 2.
#
# It is an ALLOW-list over a parsed URL, not a pattern match on the raw string:
#   * only  postgresql://  or  postgres://  URLs (keyword/value strings such as "host=... dbname=..." are refused)
#   * the host must be EXACTLY  localhost  |  127.0.0.1  |  [::1]   (so localhost.example.com, 127.0.0.1.evil.net,
#     localhost@evil.com, a trailing dot, upper case, percent-encoding, several hosts, or a missing host are refused)
#   * OR a Unix socket directory given as  ?host=/abs/path  that is a plain absolute path, has no "..", exists, and
#     really contains a PostgreSQL socket file (.s.PGSQL.<port>)
#   * a database name is required; only the query parameters host, port, user, sslmode, connect_timeout and
#     application_name are accepted (hostaddr, service, options, dbname ... are refused, each at most once)
#   * ambient libpq variables that can silently redirect a connection (PGHOST, PGHOSTADDR, PGSERVICE,
#     PGSERVICEFILE) must be unset
#   * anything naming a Supabase project, host or pooler is refused outright (defence in depth; the allow-list
#     above would refuse it anyway)
# There is deliberately NO override, flag or environment variable that relaxes any of this.
# =============================================================================

_ldg_refuse() { printf 'REFUSED: %s Nothing was run.\n' "$1" >&2; }

# Succeeds only for a plain absolute directory that really holds a PostgreSQL Unix socket.
_ldg_socket_dir_ok() {
  local d="$1" port="${2-}" s
  [[ "$d" =~ ^/[A-Za-z0-9_./-]*$ ]] || return 1       # absolute, plain characters only
  [[ "$d/" != *"/../"* && "$d/" != *"/./"* && "$d" != *"//"* ]] || return 1
  [ -d "$d" ] || return 1
  if [ -n "$port" ]; then
    [ -S "$d/.s.PGSQL.$port" ]
    return
  fi
  for s in "$d"/.s.PGSQL.[0-9]*; do
    [ -S "$s" ] && return 0
  done
  return 1
}

assert_local_database_url() {
  local url="${1-}" rest query authority path userinfo hostport host port
  local re_safe='^[]A-Za-z0-9[_~:/?@=&.-]+$'
  local re_db='^[A-Za-z0-9_-]+$' re_port='^[0-9]{1,5}$' re_user='^[A-Za-z0-9_.~-]*(:[A-Za-z0-9_.~-]*)?$'
  local re_val='^[A-Za-z0-9_./:-]*$'
  local v q_host="" q_port="" q_seen="" pair key val

  [ -n "$url" ] || { _ldg_refuse "DATABASE_URL is empty."; return 2; }

  # 1. Supabase names are refused outright, whatever else the string looks like.
  case "$url" in
    *tdekxvvexuocbtjuxydz*|*plecvvlwqvduzvwzigym*|*supabase.co*|*supabase.com*|*pooler*)
      _ldg_refuse "DATABASE_URL looks like a Supabase project. This script commits data and enables rewards; it only runs on a throwaway local PostgreSQL."
      return 2 ;;
  esac

  # 2. Ambient libpq variables could redirect the connection behind the URL's back.
  local pgvar
  for pgvar in PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE; do
    if [ -n "${!pgvar-}" ]; then
      _ldg_refuse "environment variable $pgvar is set and could redirect the connection. Unset it and retry."
      return 2
    fi
  done

  # 3. Character allow-list (no spaces, quotes, backslashes, newlines, '%', '#', ',' or other tricks).
  [[ "$url" =~ $re_safe ]] || { _ldg_refuse "DATABASE_URL contains characters that are not accepted (spaces, quotes, '%', '#', ',' or control characters)."; return 2; }

  # 4. Only URL form. Keyword/value strings are ambiguous and are refused.
  case "$url" in
    postgresql://*) rest="${url#postgresql://}" ;;
    postgres://*)   rest="${url#postgres://}" ;;
    *) _ldg_refuse "DATABASE_URL must be a postgresql:// or postgres:// URL (keyword/value connection strings are not accepted)."; return 2 ;;
  esac

  # 5. Split  authority / path ? query
  query=""
  if [[ "$rest" == *\?* ]]; then
    query="${rest#*\?}"
    rest="${rest%%\?*}"
    [[ "$query" != *\?* ]] || { _ldg_refuse "malformed DATABASE_URL (more than one '?')."; return 2; }
  fi
  [[ "$rest" == */* ]] || { _ldg_refuse "DATABASE_URL has no database name."; return 2; }
  authority="${rest%%/*}"
  path="${rest#*/}"
  [[ "$path" =~ $re_db ]] || { _ldg_refuse "DATABASE_URL must end in /<database> with a plain database name."; return 2; }

  # 6. authority = [userinfo@]hostport  (at most ONE '@', so localhost@evil.com style tricks cannot hide a host)
  userinfo=""; hostport="$authority"
  if [[ "$authority" == *@* ]]; then
    userinfo="${authority%%@*}"
    hostport="${authority#*@}"
    [[ "$hostport" != *@* ]] || { _ldg_refuse "malformed DATABASE_URL (more than one '@')."; return 2; }
    [[ "$userinfo" =~ $re_user ]] || { _ldg_refuse "malformed user information in DATABASE_URL."; return 2; }
  fi

  host=""; port=""
  if [[ "$hostport" == \[* ]]; then
    # bracketed IPv6 literal: exactly [::1] optionally followed by :port
    case "$hostport" in
      "[::1]")   host="::1" ;;
      "[::1]:"*) host="::1"; port="${hostport#"[::1]:"}"; [[ "$port" =~ $re_port ]] || { _ldg_refuse "malformed port in DATABASE_URL."; return 2; } ;;
      *) _ldg_refuse "only the exact IPv6 loopback [::1] is accepted."; return 2 ;;
    esac
  else
    if [[ "$hostport" == *:* ]]; then
      host="${hostport%%:*}"
      port="${hostport#*:}"
      [[ "$port" =~ $re_port ]] || { _ldg_refuse "malformed port in DATABASE_URL."; return 2; }
    else
      host="$hostport"
    fi
  fi

  # 7. Query parameters: whitelist, no duplicates.
  if [ -n "$query" ]; then
    local -a pairs
    IFS='&' read -r -a pairs <<< "$query"
    for pair in "${pairs[@]}"; do
      [[ "$pair" == *=* ]] || { _ldg_refuse "malformed query parameter in DATABASE_URL."; return 2; }
      key="${pair%%=*}"; val="${pair#*=}"
      [[ "$val" =~ $re_val ]] || { _ldg_refuse "malformed value for '$key' in DATABASE_URL."; return 2; }
      case " $q_seen " in *" $key "*) _ldg_refuse "parameter '$key' appears more than once in DATABASE_URL."; return 2 ;; esac
      q_seen="$q_seen $key"
      case "$key" in
        host) q_host="$val" ;;
        port) q_port="$val"; [[ "$q_port" =~ $re_port ]] || { _ldg_refuse "malformed port in DATABASE_URL."; return 2; } ;;
        user|sslmode|connect_timeout|application_name) ;;
        *) _ldg_refuse "query parameter '$key' is not accepted (only host, port, user, sslmode, connect_timeout, application_name)."; return 2 ;;
      esac
    done
  fi

  # 8. Exactly one explicit way of naming the host.
  if [ -n "$port" ] && [ -n "$q_port" ]; then
    _ldg_refuse "the port is given twice in DATABASE_URL."; return 2
  fi
  [ -n "$port" ] || port="$q_port"

  if [ -n "$host" ] && [ -n "$q_host" ]; then
    _ldg_refuse "the host is given twice in DATABASE_URL (ambiguous)."; return 2
  fi
  if [ -z "$host" ] && [ -z "$q_host" ]; then
    _ldg_refuse "DATABASE_URL names no host. A missing host would fall back to ambient defaults, so an explicit local host or socket directory is required."
    return 2
  fi
  [ -n "$host" ] || host="$q_host"

  case "$host" in
    localhost|127.0.0.1|::1) return 0 ;;
    /*)
      if _ldg_socket_dir_ok "$host" "$port"; then return 0; fi
      _ldg_refuse "'$host' is not a validated local PostgreSQL socket directory (must be a plain absolute path, no '..', existing, and containing a .s.PGSQL.<port> socket)."
      return 2 ;;
    *)
      _ldg_refuse "host '$host' is not local. Only exactly localhost, 127.0.0.1, ::1 or a validated Unix socket directory are accepted."
      return 2 ;;
  esac
}
