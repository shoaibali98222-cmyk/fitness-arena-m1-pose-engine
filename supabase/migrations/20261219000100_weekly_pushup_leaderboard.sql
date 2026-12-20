BEGIN;
-- =============================================================================
-- Migration: 20261219000100_weekly_pushup_leaderboard.sql
-- Fitness Arena Rankings: the Weekly Push-up Leaderboard (global).
--
-- STAGING ONLY. Do not apply to production without explicit approval.
--
-- What this adds
--   1. public.get_weekly_pushup_leaderboard(p_limit)  the ONLY client entry point (authenticated only).
--   2. Three internal functions that the RPC calls. No client role can execute them:
--        weekly_pushup_week_bounds(p_at)                      Monday 00:00 UTC .. next Monday 00:00 UTC
--        weekly_pushup_ranking(p_at)                          one ranked row per athlete (carries user ids)
--        weekly_pushup_leaderboard_at(p_caller, p_at, p_limit) the public-safe JSON for one caller and instant
--      The week and the caller are parameters of the INTERNAL functions only. The client RPC always uses the
--      current server time and auth.uid(), so a client can neither pick a past week nor read as another user.
--   3. One partial index on workout_submissions so the weekly scan reads only accepted rows of the window.
--
-- Calculation (exact)
--   weekly total = SUM(reps) over rows of public.workout_submissions where
--       status = 'accepted' AND exercise = 'push_up'
--       AND completed_at >= week_start AND completed_at < week_end        (half-open window)
--   week_start = Monday 00:00:00 UTC of the instant now(); week_end = week_start + 7 days. Both are computed
--   on a UTC timestamp, never on a timestamptz plus an interval, so the session TimeZone and daylight saving
--   cannot change them: every week is exactly 168 hours.
--   A workout belongs to the week in which it was COMPLETED (completed_at, which the validator bounds against
--   now()). A workout completed late on Sunday but synced after Monday 00:00 UTC therefore counts for the week
--   that has already ended, and never reaches the current board.
--
-- Why only Standard workouts can be counted (no extra filter is needed, and none can be bypassed)
--   * public.workout_submissions is the Standard store: exercise is CHECKed to 'push_up', and only the validator
--     trigger can move a row out of 'pending' (see 20261208000400). Pending and rejected rows are excluded here.
--   * Beta practice is local-only. It has no server table and no column that could mark a row as Beta.
--   * Multiplayer scores live in public.matches / public.match_participants. Nothing here reads those tables.
--   * The same workout cannot be counted twice: UNIQUE (user_id, client_session_id) refuses a second row for a
--     session, and the validator rejects any workout that overlaps an accepted one. SUM runs over unique rows.
--
-- Ranking and tie-break (deterministic, one distinct rank per athlete, no shared ranks)
--   1. higher weekly total first
--   2. then the athlete whose latest counted workout was completed EARLIER (reached the total first)
--   3. then the lower user id (arbitrary, but stable, and never shown)
--
-- Privacy
--   The RPC returns only: status, week_start, week_end, server_now, limit, total_athletes,
--   entries[{rank, name, reps, is_self}] and me{rank, reps}. It returns no user id, no email, no display name and
--   no raw workout row. name is the athlete's public HANDLE (profiles.handle), or the fixed word 'Athlete' when
--   no handle is set. display_name is deliberately not used: it is free text and may be a real name.
--
-- What this does NOT do
--   * No existing function, trigger, policy, grant or constraint is changed. No table is added or altered.
--   * No friends ranking: there is no friend relationship system, and challenge recipients are not friends.
--   * It does not touch Multiplayer, rewards, rating or any Realtime setting.
--
-- Rollback (manual, in this order):
--   DROP FUNCTION public.get_weekly_pushup_leaderboard(integer);
--   DROP FUNCTION public.weekly_pushup_leaderboard_at(uuid, timestamptz, integer);
--   DROP FUNCTION public.weekly_pushup_ranking(timestamptz);
--   DROP FUNCTION public.weekly_pushup_week_bounds(timestamptz);
--   DROP INDEX public.workout_submissions_accepted_completed_idx;
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.workout_submissions') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.workout_submissions and public.profiles must exist';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'handle') THEN
    RAISE EXCEPTION 'precondition failed: profiles.handle is missing; apply 20261215000100 first';
  END IF;
  IF to_regprocedure('public.validate_workout_submission()') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: the submission validator is missing; apply 20261208000400 first';
  END IF;
  IF to_regclass('public.workout_submissions_accepted_completed_idx') IS NOT NULL
     OR to_regprocedure('public.weekly_pushup_week_bounds(timestamptz)') IS NOT NULL
     OR to_regprocedure('public.weekly_pushup_ranking(timestamptz)') IS NOT NULL
     OR to_regprocedure('public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)') IS NOT NULL
     OR to_regprocedure('public.get_weekly_pushup_leaderboard(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: a weekly leaderboard object already exists';
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- 1. Index: the weekly scan reads accepted rows by completion time, and nothing else.
-- -----------------------------------------------------------------------------
CREATE INDEX workout_submissions_accepted_completed_idx
  ON public.workout_submissions (completed_at) INCLUDE (user_id, reps)
  WHERE status = 'accepted';

-- -----------------------------------------------------------------------------
-- 2. Week bounds (internal). Computed on a UTC timestamp so TimeZone and DST cannot move them.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.weekly_pushup_week_bounds(p_at timestamptz)
RETURNS TABLE (out_week_start timestamptz, out_week_end timestamptz)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
  SELECT w.s AT TIME ZONE 'UTC',
         (w.s + interval '7 days') AT TIME ZONE 'UTC'
    FROM (SELECT date_trunc('week', p_at AT TIME ZONE 'UTC') AS s) AS w
$fn$;

-- -----------------------------------------------------------------------------
-- 3. Ranking (internal). Carries user ids, so it is never reachable by a client role.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.weekly_pushup_ranking(p_at timestamptz)
RETURNS TABLE (out_rank bigint, out_user_id uuid, out_reps bigint, out_last_completed_at timestamptz, out_name text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
  WITH b AS (
    SELECT out_week_start AS ws, out_week_end AS we FROM public.weekly_pushup_week_bounds(p_at)
  ),
  t AS (
    SELECT s.user_id,
           sum(s.reps)::bigint     AS reps,
           max(s.completed_at)     AS last_completed_at
      FROM public.workout_submissions AS s
     CROSS JOIN b
     WHERE s.status = 'accepted'
       AND s.exercise = 'push_up'
       AND s.completed_at >= b.ws
       AND s.completed_at <  b.we
     GROUP BY s.user_id
  )
  SELECT row_number() OVER (ORDER BY t.reps DESC, t.last_completed_at ASC, t.user_id ASC),
         t.user_id,
         t.reps,
         t.last_completed_at,
         coalesce(pr.handle, 'Athlete')
    FROM t
    LEFT JOIN public.profiles AS pr ON pr.id = t.user_id
$fn$;

-- -----------------------------------------------------------------------------
-- 4. Public-safe leaderboard for one caller and one instant (internal).
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.weekly_pushup_leaderboard_at(p_caller uuid, p_at timestamptz, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $fn$
DECLARE
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 100));
  v_ws    timestamptz;
  v_we    timestamptz;
  v_body  jsonb;
  v_fmt   constant text := 'YYYY-MM-DD"T"HH24:MI:SS"Z"';
BEGIN
  SELECT b.out_week_start, b.out_week_end INTO v_ws, v_we FROM public.weekly_pushup_week_bounds(p_at) AS b;

  WITH r AS MATERIALIZED (SELECT * FROM public.weekly_pushup_ranking(p_at))
  SELECT jsonb_build_object(
           'total_athletes', (SELECT count(*) FROM r),
           'entries', coalesce((SELECT jsonb_agg(jsonb_build_object('rank',    r.out_rank,
                                                                    'name',    r.out_name,
                                                                    'reps',    r.out_reps,
                                                                    'is_self', coalesce(r.out_user_id = p_caller, false))
                                                 ORDER BY r.out_rank)
                                  FROM r WHERE r.out_rank <= v_limit), '[]'::jsonb),
           'me', (SELECT jsonb_build_object('rank', r.out_rank, 'reps', r.out_reps)
                    FROM r WHERE r.out_user_id = p_caller))
    INTO v_body;

  RETURN jsonb_build_object('status',     'ok',
                            'week_start', to_char(v_ws AT TIME ZONE 'UTC', v_fmt),
                            'week_end',   to_char(v_we AT TIME ZONE 'UTC', v_fmt),
                            'server_now', to_char(p_at AT TIME ZONE 'UTC', v_fmt),
                            'limit',      v_limit) || v_body;
END
$fn$;

-- -----------------------------------------------------------------------------
-- 5. The client RPC. Identity comes only from the session; time comes only from the server.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.get_weekly_pushup_leaderboard(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  RETURN public.weekly_pushup_leaderboard_at(v_caller, now(), p_limit);
END
$fn$;

-- -----------------------------------------------------------------------------
-- 6. Privileges. Internal functions are closed to every client role; the RPC is authenticated-only.
--    Supabase's default privileges grant new functions to anon/authenticated/service_role, so each is revoked.
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.weekly_pushup_week_bounds(timestamptz),
                       public.weekly_pushup_ranking(timestamptz),
                       public.weekly_pushup_leaderboard_at(uuid, timestamptz, integer),
                       public.get_weekly_pushup_leaderboard(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_weekly_pushup_leaderboard(integer) TO authenticated;

-- -----------------------------------------------------------------------------
-- 7. Post-checks (fail the migration rather than ship a wrong privilege).
-- -----------------------------------------------------------------------------
DO $post$
DECLARE
  f oid;
  r text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid,
                           'public.get_weekly_pushup_leaderboard(integer)'::regprocedure::oid] LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check failed: PUBLIC can EXECUTE %', f::regprocedure;
    END IF;
    IF (SELECT p.proconfig IS NULL OR NOT (p.proconfig @> ARRAY['search_path=""']) FROM pg_proc p WHERE p.oid = f) THEN
      RAISE EXCEPTION 'post-check failed: % lacks an empty search_path', f::regprocedure;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: % can EXECUTE %', r, f::regprocedure;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH f IN ARRAY ARRAY['public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check failed: authenticated can EXECUTE internal %', f::regprocedure;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('authenticated', 'public.get_weekly_pushup_leaderboard(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check failed: authenticated cannot EXECUTE the leaderboard RPC';
  END IF;
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.get_weekly_pushup_leaderboard(integer)'::regprocedure) THEN
    RAISE EXCEPTION 'post-check failed: the leaderboard RPC must be SECURITY DEFINER';
  END IF;
END
$post$;

COMMIT;
