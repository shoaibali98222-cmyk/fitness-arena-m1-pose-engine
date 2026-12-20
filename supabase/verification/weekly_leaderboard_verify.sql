-- =============================================================================
-- Fitness Arena Rankings: verifier for 20261219000100_weekly_pushup_leaderboard.sql
--
-- THROWAWAY LOCAL cluster (run by supabase/verification/local/run_local.sh), or the dedicated STAGING project.
-- One transaction that ends in ROLLBACK: it leaves no data behind. It creates fixture auth.users rows with
-- throwaway ids. For the historical scenarios it temporarily disables the user triggers of
-- public.workout_submissions (owner rights, this transaction only, as standard_rewards_verify.sql does);
-- the real validator path is exercised separately in PART 5 with the triggers enabled. Any FAIL raises an exception.
--
-- Run with psql -v ON_ERROR_STOP=1 (or the Supabase SQL editor). Any failure aborts the transaction, so the final
-- 'ALL WEEKLY LEADERBOARD CHECKS PASSED' row can only appear if every check passed.
--
-- Calculation scenarios use a FIXED week in 2031 so they are deterministic on any run date and cannot collide with
-- real data in Staging. Scenarios that need the CURRENT week (the client RPC) assert only on this transaction's
-- own fixture users, never on absolute ranks.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.check_(p_id text, p_ok boolean, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %: %', p_id, p_detail; END IF;
  RAISE NOTICE 'PASS % %', p_id, p_detail;
END $f$;

CREATE FUNCTION pg_temp.u(i integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT format('d0000000-0000-4000-8000-%s', lpad(i::text, 12, '0'))::uuid
$f$;

-- A historical workout row (owner rights; the user triggers must be disabled by the caller).
CREATE FUNCTION pg_temp.seed(p_user uuid, p_reps integer, p_completed timestamptz,
                             p_status text DEFAULT 'accepted', p_session uuid DEFAULT gen_random_uuid())
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.workout_submissions
    (id, user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at, status, rejection_reason)
  VALUES (v_id, p_user, p_session, 'push_up', p_reps, 60, p_completed - interval '60 seconds', p_completed, p_status,
          CASE WHEN p_status = 'rejected' THEN 'rep_rate_too_high' END);
  RETURN v_id;
END $f$;

-- User ids of the internal ranking at an instant, best first.
CREATE FUNCTION pg_temp.order_at(p_at timestamptz) RETURNS uuid[] LANGUAGE sql AS $f$
  SELECT coalesce(array_agg(out_user_id ORDER BY out_rank), ARRAY[]::uuid[]) FROM public.weekly_pushup_ranking(p_at)
$f$;

CREATE FUNCTION pg_temp.reps_of(p_user uuid, p_at timestamptz) RETURNS bigint LANGUAGE sql AS $f$
  SELECT out_reps FROM public.weekly_pushup_ranking(p_at) WHERE out_user_id = p_user
$f$;

-- The client RPC (or any statement returning jsonb) as an authenticated user.
CREATE FUNCTION pg_temp.run(p_user uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO r;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN r;
END $f$;

-- Runs a statement as an authenticated identity (p_user NULL = a session with no subject).
-- Returns 'allowed' or 'refused:<SQLSTATE>'.
CREATE FUNCTION pg_temp.attempt_as(p_user uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
                     CASE WHEN p_user IS NULL THEN '{"role":"authenticated"}'
                          ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE p_sql;
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '{}', true);
    RETURN 'allowed';
  EXCEPTION WHEN others THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '{}', true);
    RETURN 'refused:' || SQLSTATE;
  END;
END $f$;

CREATE FUNCTION pg_temp.attempt_anon(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE anon;
  BEGIN
    EXECUTE p_sql;
    RESET ROLE;
    RETURN 'allowed';
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'refused:' || SQLSTATE;
  END;
END $f$;

CREATE FUNCTION pg_temp.count_as(p_user uuid, p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO n;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN n;
END $f$;

-- Rows an authenticated user can see for a query. A permission-denied error counts as 0 visible rows: both mean the
-- user cannot read that data, and the test should not depend on which of the two mechanisms the schema uses.
CREATE FUNCTION pg_temp.visible_as(p_user uuid, p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE p_sql INTO n;
  EXCEPTION WHEN insufficient_privilege THEN n := 0;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN n;
END $f$;

-- The sorted key list of a jsonb object, for exact-shape assertions.
CREATE FUNCTION pg_temp.keys_of(j jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(j) AS k
$f$;


-- -----------------------------------------------------------------------------
-- PART 1: catalog and privilege checks (read-only)
-- -----------------------------------------------------------------------------
DO $cat$
DECLARE
  f oid; r text; v_src text; tok text;
BEGIN
  -- W1.1 all four objects exist; every one has an empty search_path; the RPC is SECURITY DEFINER.
  FOREACH f IN ARRAY ARRAY['public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid,
                           'public.get_weekly_pushup_leaderboard(integer)'::regprocedure::oid] LOOP
    IF (SELECT p.proconfig IS NULL OR NOT (p.proconfig @> ARRAY['search_path=""']) FROM pg_proc p WHERE p.oid = f) THEN
      RAISE EXCEPTION 'FAIL W1.1: % lacks an empty search_path', f::regprocedure;
    END IF;
  END LOOP;
  PERFORM pg_temp.check_('W1.1', (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.get_weekly_pushup_leaderboard(integer)'::regprocedure),
                         'the four leaderboard functions pin an empty search_path; the RPC is SECURITY DEFINER');

  -- W1.2 privileges: anon, service_role and PUBLIC execute nothing; authenticated executes only the RPC.
  FOREACH f IN ARRAY ARRAY['public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid,
                           'public.get_weekly_pushup_leaderboard(integer)'::regprocedure::oid] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN RAISE EXCEPTION 'FAIL W1.2: % can EXECUTE %', r, f::regprocedure; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL W1.2: PUBLIC can EXECUTE %', f::regprocedure;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid,
                           'public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') THEN RAISE EXCEPTION 'FAIL W1.2: authenticated can EXECUTE internal %', f::regprocedure; END IF;
  END LOOP;
  PERFORM pg_temp.check_('W1.2', has_function_privilege('authenticated', 'public.get_weekly_pushup_leaderboard(integer)', 'EXECUTE'),
                         'only the RPC is executable by authenticated; anon, service_role and PUBLIC execute nothing');

  -- W1.3a: check RLS is enabled, without assuming policy names or a fixed policy count.
  -- W5.08 separately verifies that authenticated users cannot read other users' rows.
  PERFORM pg_temp.check_('W1.3a',
    (SELECT count(*) = 2 AND bool_and(c.relrowsecurity)
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN ('workout_submissions', 'profiles')),
    'RLS is enabled on both workout_submissions and profiles');

  PERFORM pg_temp.check_('W1.3b', NOT has_table_privilege('anon', 'public.workout_submissions', 'SELECT')
                                  AND NOT has_table_privilege('anon', 'public.profiles', 'SELECT'),
                         'anon still reads neither workout_submissions nor profiles');
  PERFORM pg_temp.check_('W1.3c', NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                              WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm')
                                                AND (c.relname ILIKE '%leaderboard%' OR c.relname ILIKE 'weekly\_pushup%')),
                         'the leaderboard adds no table, view or materialised view that could hold or leak totals');

  -- W1.3d the RPC is SECURITY DEFINER and must read every athlete's rows. That only works if its owner is not
  -- subject to RLS on the two tables it reads: the owner bypasses RLS (superuser or BYPASSRLS), or owns both tables
  -- and neither has FORCE ROW LEVEL SECURITY. Otherwise the board would silently show only the caller's own rows.
  PERFORM pg_temp.check_('W1.3d',
    (SELECT bool_and(o.rolsuper OR o.rolbypassrls
                     OR (t.relowner = fo.proowner AND NOT t.relforcerowsecurity))
       FROM pg_class t
       JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = 'public' AND t.relname IN ('workout_submissions', 'profiles')
       CROSS JOIN (SELECT proowner FROM pg_proc WHERE oid = 'public.get_weekly_pushup_leaderboard(integer)'::regprocedure) AS fo
       JOIN pg_roles o ON o.oid = fo.proowner),
    'the RPC owner is not restricted by RLS on workout_submissions and profiles, so the global board is complete');

  -- W1.4 by construction the functions read only the Standard table and the public handle.
  SELECT string_agg(pg_get_functiondef(x.oid), E'\n') INTO v_src
    FROM (VALUES ('public.weekly_pushup_week_bounds(timestamptz)'::regprocedure::oid),
                 ('public.weekly_pushup_ranking(timestamptz)'::regprocedure::oid),
                 ('public.weekly_pushup_leaderboard_at(uuid,timestamptz,integer)'::regprocedure::oid),
                 ('public.get_weekly_pushup_leaderboard(integer)'::regprocedure::oid)) AS x(oid);
  FOREACH tok IN ARRAY ARRAY['email', 'raw_user_meta_data', 'display_name', 'auth.users', 'phone', 'matches', 'match_participants',
                             'match_slots', 'match_challenges', 'workout_rewards', 'user_progress', 'beta'] LOOP
    IF position(tok IN lower(v_src)) > 0 THEN RAISE EXCEPTION 'FAIL W1.4: leaderboard function source mentions %', tok; END IF;
  END LOOP;
  PERFORM pg_temp.check_('W1.4', position('public.workout_submissions' IN v_src) > 0 AND position('handle' IN v_src) > 0,
                         'the functions mention no email, display name, auth.users, Multiplayer, reward or Beta object');
END $cat$;


-- -----------------------------------------------------------------------------
-- PART 2: week bounds (pure; fixed instants)
-- -----------------------------------------------------------------------------
DO $b$
DECLARE
  b record; tz text; at_ timestamptz; n integer := 0; v_tz0 text := current_setting('TimeZone');
BEGIN
  SELECT * INTO b FROM public.weekly_pushup_week_bounds('2026-12-16 12:00:00+00');
  PERFORM pg_temp.check_('W2.01', b.out_week_start = '2026-12-14 00:00:00+00' AND b.out_week_end = '2026-12-21 00:00:00+00',
                         'a Wednesday belongs to the week Monday 00:00 UTC to the next Monday 00:00 UTC');

  SELECT * INTO b FROM public.weekly_pushup_week_bounds('2026-12-21 00:00:00+00');
  PERFORM pg_temp.check_('W2.02', b.out_week_start = '2026-12-21 00:00:00+00' AND b.out_week_end = '2026-12-28 00:00:00+00',
                         'Monday 00:00:00 UTC exactly starts the NEW week');

  SELECT * INTO b FROM public.weekly_pushup_week_bounds('2026-12-20 23:59:59.999999+00');
  PERFORM pg_temp.check_('W2.03', b.out_week_start = '2026-12-14 00:00:00+00' AND b.out_week_end = '2026-12-21 00:00:00+00',
                         'Sunday 23:59:59.999999 UTC is still the OLD week');

  -- Session TimeZone and daylight saving must never move a boundary: every week is exactly 168 hours and starts
  -- on a Monday at 00:00 UTC, in every zone, across US and EU clock changes.
  FOREACH tz IN ARRAY ARRAY['UTC', 'America/New_York', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Australia/Lord_Howe'] LOOP
    PERFORM set_config('TimeZone', tz, true);
    FOREACH at_ IN ARRAY ARRAY['2027-03-10 12:00:00+00'::timestamptz,
                               '2027-03-24 12:00:00+00',
                               '2026-10-30 12:00:00+00',
                               '2026-10-27 12:00:00+00'] LOOP
      SELECT * INTO b FROM public.weekly_pushup_week_bounds(at_);
      IF b.out_week_end - b.out_week_start <> interval '168 hours'
         OR extract(isodow FROM b.out_week_start AT TIME ZONE 'UTC') <> 1
         OR (b.out_week_start AT TIME ZONE 'UTC')::time <> time '00:00'
         OR b.out_week_start > at_ OR b.out_week_end <= at_ THEN
        RAISE EXCEPTION 'FAIL W2.04: bad window for % in zone %: % .. %', at_, tz, b.out_week_start, b.out_week_end;
      END IF;
      n := n + 1;
    END LOOP;
  END LOOP;
  PERFORM set_config('TimeZone', v_tz0, true);
  PERFORM pg_temp.check_('W2.04', n = 24, 'six session time zones x four clock-change weeks: always 168 hours, Monday 00:00 UTC');

  SELECT * INTO b FROM public.weekly_pushup_week_bounds('2027-01-01 10:00:00+00');
  PERFORM pg_temp.check_('W2.05a', b.out_week_start = '2026-12-28 00:00:00+00' AND b.out_week_end = '2027-01-04 00:00:00+00',
                         'a week may span New Year');
  SELECT * INTO b FROM public.weekly_pushup_week_bounds('2028-02-29 09:00:00+00');
  PERFORM pg_temp.check_('W2.05b', b.out_week_start = '2028-02-28 00:00:00+00' AND b.out_week_end = '2028-03-06 00:00:00+00',
                         'a week containing 29 February is handled');
END $b$;


-- -----------------------------------------------------------------------------
-- PART 3: calculation, exclusions, ordering and tie-breaks (fixed week in 2031)
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE fx AS
  SELECT b.out_week_start AS ws, b.out_week_end AS we, timestamptz '2031-03-12 12:00:00+00' AS at_
    FROM public.weekly_pushup_week_bounds('2031-03-12 12:00:00+00') AS b;

INSERT INTO auth.users (id)
  SELECT pg_temp.u(i) FROM generate_series(1, 12) AS i;
UPDATE auth.users SET email = 'user-' || right(id::text, 4) || '-private@example.test' WHERE id IN (SELECT pg_temp.u(i) FROM generate_series(1, 12) i);

DO $prof$
BEGIN
  IF (SELECT count(*) FROM public.profiles WHERE id IN (SELECT pg_temp.u(i) FROM generate_series(1, 12) i)) <> 12 THEN
    RAISE EXCEPTION 'FAIL W3.00: inserting into auth.users did not create the 12 fixture profiles; this verifier assumes the signup trigger creates public.profiles rows';
  END IF;
  RAISE NOTICE 'PASS W3.00 the 12 fixture users each have a profile row';
END $prof$;

-- Public handles for most users; user 3 has none (and a real-looking display name that must never be shown).
UPDATE public.profiles SET handle = 'alpha_1'   WHERE id = pg_temp.u(1);
UPDATE public.profiles SET handle = 'bravo_2'   WHERE id = pg_temp.u(2);
UPDATE public.profiles SET handle = 'delta_4'   WHERE id = pg_temp.u(4);
UPDATE public.profiles SET handle = 'foxtrot_6' WHERE id = pg_temp.u(6);
UPDATE public.profiles SET handle = 'golf_8'    WHERE id = pg_temp.u(8);
UPDATE public.profiles SET display_name = 'Jane Q Privatename' WHERE id = pg_temp.u(3);

ALTER TABLE public.workout_submissions DISABLE TRIGGER USER;

DO $seed$
DECLARE
  w record; s uuid := '10000000-0000-4000-8000-000000000001';
BEGIN
  SELECT * INTO w FROM fx;
  -- u1: 30 + 20 accepted (last completed Tuesday 09:00); a rejected 500 and a pending 400 must not count.
  PERFORM pg_temp.seed(pg_temp.u(1), 30, w.ws + interval '8 hours');
  PERFORM pg_temp.seed(pg_temp.u(1), 20, w.ws + interval '1 day 9 hours', 'accepted', s);
  PERFORM pg_temp.seed(pg_temp.u(1), 500, w.ws + interval '2 days', 'rejected');
  PERFORM pg_temp.seed(pg_temp.u(1), 400, w.ws + interval '2 days 1 hour', 'pending');
  -- u2 and u3: also 50, both completed at the same instant, Wednesday 10:00 (later than u1's last workout).
  PERFORM pg_temp.seed(pg_temp.u(2), 50, w.ws + interval '2 days 10 hours');
  PERFORM pg_temp.seed(pg_temp.u(3), 50, w.ws + interval '2 days 10 hours');
  -- u4: the leader with 70.
  PERFORM pg_temp.seed(pg_temp.u(4), 70, w.ws + interval '3 days');
  -- u5: workouts that sit just OUTSIDE the window on both sides.
  PERFORM pg_temp.seed(pg_temp.u(5), 99, w.ws - interval '1 microsecond');
  PERFORM pg_temp.seed(pg_temp.u(5), 98, w.we);
  -- u6: workouts exactly AT the first instant and one microsecond before the last instant: both inside.
  PERFORM pg_temp.seed(pg_temp.u(6), 10, w.ws);
  PERFORM pg_temp.seed(pg_temp.u(6), 5,  w.we - interval '1 microsecond');
  -- u7: only rejected and pending rows.
  PERFORM pg_temp.seed(pg_temp.u(7), 60, w.ws + interval '1 day', 'rejected');
  PERFORM pg_temp.seed(pg_temp.u(7), 61, w.ws + interval '1 day 2 hours', 'pending');
  -- Multiplayer scores must never enter this board.
  INSERT INTO public.matches (id, source, state, created_at, countdown_seconds, match_seconds, submit_grace_seconds,
                              starts_at, ends_at, submit_deadline, end_reason, winner_seat, is_draw, finalized_at)
  VALUES ('20000000-0000-4000-8000-000000000001', 'quick_play', 'decided', w.ws + interval '4 days', 5, 60, 15,
          w.ws + interval '4 days 5 seconds', w.ws + interval '4 days 65 seconds', w.ws + interval '4 days 80 seconds',
          'both_submitted', 2, false, w.ws + interval '4 days 70 seconds');
  INSERT INTO public.match_participants (match_id, seat, user_id, reps, submitted_at) VALUES
    ('20000000-0000-4000-8000-000000000001', 1, pg_temp.u(1), 90, w.ws + interval '4 days 66 seconds'),
    ('20000000-0000-4000-8000-000000000001', 2, pg_temp.u(8), 99, w.ws + interval '4 days 66 seconds');
END $seed$;

ALTER TABLE public.workout_submissions ENABLE TRIGGER USER;

DO $calc$
DECLARE
  w record; ord uuid[]; before_total bigint; ok boolean; n bigint;
BEGIN
  SELECT * INTO w FROM fx;
  ord := pg_temp.order_at(w.at_);

  PERFORM pg_temp.check_('W3.01', pg_temp.reps_of(pg_temp.u(1), w.at_) = 50 AND pg_temp.reps_of(pg_temp.u(4), w.at_) = 70,
                         'accepted Standard workouts are summed per athlete (30 + 20 = 50; 70)');
  PERFORM pg_temp.check_('W3.02', pg_temp.reps_of(pg_temp.u(1), w.at_) = 50,
                         'a rejected 500-rep submission adds nothing');
  PERFORM pg_temp.check_('W3.03', pg_temp.reps_of(pg_temp.u(1), w.at_) = 50 AND NOT (pg_temp.u(7) = ANY (ord)),
                         'a pending submission adds nothing; an athlete with only rejected or pending rows is not listed');

  -- W3.04 Beta cannot exist as a server row.
  -- The validator trigger is disabled for this one insert so that the table's own CHECK constraint is what is tested;
  -- with the trigger on, a validator that rejects an explicit status could raise first and hide the constraint.
  ok := false;
  ALTER TABLE public.workout_submissions DISABLE TRIGGER USER;
  BEGIN
    INSERT INTO public.workout_submissions (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at, status)
    VALUES (pg_temp.u(9), gen_random_uuid(), 'beta_push_up', 10, 60, w.ws + interval '1 day', w.ws + interval '1 day 1 minute', 'accepted');
  EXCEPTION WHEN check_violation THEN ok := true;
  END;
  ALTER TABLE public.workout_submissions ENABLE TRIGGER USER;
  PERFORM pg_temp.check_('W3.04', ok AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                                                     WHERE table_schema = 'public' AND table_name = 'workout_submissions'
                                                       AND column_name ~* '(beta|source|mode)'),
                         'a Beta (non-Standard) workout cannot be stored, so it can never be counted');

  PERFORM pg_temp.check_('W3.05', NOT (pg_temp.u(8) = ANY (ord)) AND pg_temp.reps_of(pg_temp.u(1), w.at_) = 50
                                  AND EXISTS (SELECT 1 FROM public.match_participants WHERE reps = 90 AND user_id = pg_temp.u(1)),
                         'Multiplayer scores are not counted: u8 is absent and u1 stays at 50');

  -- W3.06 the same session cannot be stored twice.
  before_total := pg_temp.reps_of(pg_temp.u(1), w.at_);
  -- Trigger disabled for the same reason as W3.04: the UNIQUE (user_id, client_session_id) constraint is under test.
  ok := false;
  ALTER TABLE public.workout_submissions DISABLE TRIGGER USER;
  BEGIN
    PERFORM pg_temp.seed(pg_temp.u(1), 20, w.ws + interval '1 day 9 hours', 'accepted', '10000000-0000-4000-8000-000000000001');
  EXCEPTION WHEN unique_violation THEN ok := true;
  END;
  ALTER TABLE public.workout_submissions ENABLE TRIGGER USER;
  PERFORM pg_temp.check_('W3.06', ok AND pg_temp.reps_of(pg_temp.u(1), w.at_) = before_total,
                         'a second row for the same client session is refused and the total is unchanged');

  PERFORM pg_temp.check_('W3.07a', NOT (pg_temp.u(5) = ANY (ord)),
                         'workouts outside the week are excluded');
  PERFORM pg_temp.check_('W3.07b', pg_temp.reps_of(pg_temp.u(6), w.at_) = 15,
                         'workouts at the first instant and the last microsecond of the week are included');

  PERFORM pg_temp.check_('W3.08', ord = ARRAY[pg_temp.u(4), pg_temp.u(1), pg_temp.u(2), pg_temp.u(3), pg_temp.u(6)],
                         'ranking is by weekly total, highest first: 70, 50, 50, 50, 15');
  PERFORM pg_temp.check_('W3.09a', array_position(ord, pg_temp.u(1)) < array_position(ord, pg_temp.u(2)),
                         'tie on 50: the athlete whose last workout was completed earlier ranks above u2');
  PERFORM pg_temp.check_('W3.09b', array_position(ord, pg_temp.u(2)) < array_position(ord, pg_temp.u(3)),
                         'tie on total and completion time: the lower user id ranks first');
  SELECT count(*), count(DISTINCT out_rank) INTO n, before_total FROM public.weekly_pushup_ranking(w.at_);
  PERFORM pg_temp.check_('W3.10', n = 5 AND before_total = 5 AND (SELECT max(out_rank) FROM public.weekly_pushup_ranking(w.at_)) = 5,
                         'five athletes, five distinct ranks 1..5: no shared ranks');
  PERFORM pg_temp.check_('W3.10b', pg_temp.order_at(w.at_) = ord,
                         'the same inputs give the same order on a second call');

  PERFORM pg_temp.check_('W3.11a', cardinality(pg_temp.order_at('2035-06-06 12:00:00+00')) = 0,
                         'a week with no accepted workouts ranks nobody');
  PERFORM pg_temp.check_('W3.11b', public.weekly_pushup_leaderboard_at(pg_temp.u(1), '2035-06-06 12:00:00+00', 50)
                                   @> '{"status":"ok","total_athletes":0,"entries":[],"me":null}'::jsonb
                                   AND (public.weekly_pushup_leaderboard_at(pg_temp.u(1), '2035-06-06 12:00:00+00', 50) -> 'me') = 'null'::jsonb,
                         'the empty leaderboard is a normal ok answer');
END $calc$;


-- -----------------------------------------------------------------------------
-- PART 4: the public-safe JSON (internal function, fixed week)
-- -----------------------------------------------------------------------------
DO $json$
DECLARE
  w record; j jsonb; j2 jsonb; txt text; uid uuid; bad text;
BEGIN
  SELECT * INTO w FROM fx;
  j := public.weekly_pushup_leaderboard_at(pg_temp.u(1), w.at_, 50);

  PERFORM pg_temp.check_('W4.01a', pg_temp.keys_of(j) = 'entries,limit,me,server_now,status,total_athletes,week_end,week_start',
                         'the answer has exactly the documented top-level fields');
  PERFORM pg_temp.check_('W4.01b', (SELECT bool_and(pg_temp.keys_of(e) = 'is_self,name,rank,reps') FROM jsonb_array_elements(j -> 'entries') e)
                                   AND pg_temp.keys_of(j -> 'me') = 'rank,reps',
                         'each entry has only rank, name, reps and is_self; the position has only rank and reps');
  PERFORM pg_temp.check_('W4.02', j ->> 'week_start' = '2031-03-10T00:00:00Z' AND j ->> 'week_end' = '2031-03-17T00:00:00Z'
                                  AND j ->> 'server_now' = '2031-03-12T12:00:00Z',
                         'the window is returned as explicit UTC ISO strings');
  PERFORM pg_temp.check_('W4.03', (SELECT array_agg(e ->> 'name' ORDER BY (e ->> 'rank')::int) FROM jsonb_array_elements(j -> 'entries') e)
                                  = ARRAY['delta_4', 'alpha_1', 'bravo_2', 'Athlete', 'foxtrot_6'],
                         'names are public handles; an athlete without a handle is Athlete');
  PERFORM pg_temp.check_('W4.04a', (SELECT count(*) FROM jsonb_array_elements(j -> 'entries') e WHERE (e ->> 'is_self')::boolean) = 1
                                   AND (SELECT (e ->> 'name') FROM jsonb_array_elements(j -> 'entries') e WHERE (e ->> 'is_self')::boolean) = 'alpha_1',
                         'exactly the caller''s own row is flagged is_self');
  PERFORM pg_temp.check_('W4.04b', (j -> 'me') = '{"rank":2,"reps":50}'::jsonb AND (j ->> 'total_athletes')::int = 5,
                         'the caller''s position is rank 2 of 5 with 50 reps');

  -- W4.05 privacy: nothing identifying appears anywhere in the answer, for any caller.
  FOR uid IN SELECT pg_temp.u(i) FROM generate_series(1, 12) i LOOP
    txt := public.weekly_pushup_leaderboard_at(uid, w.at_, 100)::text;
    FOREACH bad IN ARRAY ARRAY[uid::text, 'private@example.test', 'Jane Q Privatename', 'Privatename', 'd0000000-0000-4000-8000'] LOOP
      IF position(lower(bad) IN lower(txt)) > 0 THEN RAISE EXCEPTION 'FAIL W4.05: the answer contains "%"', bad; END IF;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.check_('W4.05', true, 'no user id, email or display name appears in the answer');

  -- W4.06 limits and the caller's position outside the visible rows.
  j2 := public.weekly_pushup_leaderboard_at(pg_temp.u(6), w.at_, 2);
  PERFORM pg_temp.check_('W4.06a', jsonb_array_length(j2 -> 'entries') = 2 AND (j2 ->> 'total_athletes')::int = 5
                                   AND (j2 -> 'me') = '{"rank":5,"reps":15}'::jsonb
                                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j2 -> 'entries') e WHERE (e ->> 'is_self')::boolean),
                         'with a limit of 2 the caller ranked 5th still gets their own position');
  PERFORM pg_temp.check_('W4.06b', jsonb_array_length(public.weekly_pushup_leaderboard_at(pg_temp.u(1), w.at_, 0) -> 'entries') = 1
                                   AND (public.weekly_pushup_leaderboard_at(pg_temp.u(1), w.at_, -5) ->> 'limit')::int = 1
                                   AND (public.weekly_pushup_leaderboard_at(pg_temp.u(1), w.at_, 100000) ->> 'limit')::int = 100
                                   AND (public.weekly_pushup_leaderboard_at(pg_temp.u(1), w.at_, NULL) ->> 'limit')::int = 50,
                         'the row limit is clamped to 1..100 and defaults to 50');

  -- W4.07 a caller with no qualifying workouts.
  j2 := public.weekly_pushup_leaderboard_at(pg_temp.u(7), w.at_, 50);
  PERFORM pg_temp.check_('W4.07', (j2 -> 'me') = 'null'::jsonb
                                  AND jsonb_array_length(j2 -> 'entries') = 5
                                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j2 -> 'entries') e WHERE (e ->> 'is_self')::boolean),
                         'a caller with no accepted workouts has a null position and no row marked as theirs');

  -- W4.08 the board is the same for every caller except the is_self flag.
  PERFORM pg_temp.check_('W4.08',
    (SELECT jsonb_agg(e - 'is_self' ORDER BY (e ->> 'rank')::int) FROM jsonb_array_elements(public.weekly_pushup_leaderboard_at(pg_temp.u(2), w.at_, 50) -> 'entries') e)
    = (SELECT jsonb_agg(e - 'is_self' ORDER BY (e ->> 'rank')::int) FROM jsonb_array_elements(j -> 'entries') e),
    'two different callers see identical rows apart from their own is_self flag');
END $json$;


-- -----------------------------------------------------------------------------
-- PART 5: the client RPC, through the REAL validator path (triggers enabled) and real roles
-- -----------------------------------------------------------------------------
DO $rpc$
DECLARE
  v_ws timestamptz;
  v_we timestamptz;
  v_completed timestamptz;
  j jsonb;
  j2 jsonb;
  st text;
  a uuid := pg_temp.u(10);
  b uuid := pg_temp.u(11);
  c uuid := pg_temp.u(12);
  v_empty boolean;
BEGIN
  SELECT out_week_start, out_week_end INTO v_ws, v_we
    FROM public.weekly_pushup_week_bounds(now());

  -- Choose a completion instant that is ALWAYS inside the current UTC week.
  -- On Monday's first minutes, use week_start + 1 second. This is only 1 second
  -- in the future, within the validator's documented 5-minute clock-skew allowance.
  -- Otherwise use a completion time 9 minutes in the past.
  -- A 60-second workout ending at this instant passes the validator's duration,
  -- elapsed-time and completed-time checks.
  v_completed := greatest(v_ws + interval '1 second', now() - interval '9 minutes');

  -- W5.00 an empty CURRENT week (only checkable on an otherwise empty database, such as the local cluster).
  SELECT NOT EXISTS (SELECT 1 FROM public.workout_submissions WHERE status = 'accepted' AND completed_at >= v_ws AND completed_at < v_we)
    INTO v_empty;
  IF v_empty THEN
    j := pg_temp.run(c, 'SELECT public.get_weekly_pushup_leaderboard(50)');
    PERFORM pg_temp.check_('W5.00', j @> '{"status":"ok","total_athletes":0,"entries":[]}'::jsonb AND (j -> 'me') = 'null'::jsonb,
                           'the RPC on an empty current week returns ok with no athletes and no position');
  ELSE
    RAISE NOTICE 'INFO W5.00 skipped: this database already has accepted workouts in the current week';
  END IF;

  -- W5.01 a real client insert is validated by the real trigger and then counted.
  st := pg_temp.attempt_as(a, format(
    'INSERT INTO public.workout_submissions (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at) VALUES (%L, gen_random_uuid(), %L, %L, %L, %L, %L)',
    a, 'push_up', 20, 60, v_completed - interval '60 seconds', v_completed
  ));
  PERFORM pg_temp.check_('W5.01a', st = 'allowed' AND (SELECT status FROM public.workout_submissions WHERE user_id = a) = 'accepted',
                         'a client-inserted workout is accepted by the real validator');
  j := pg_temp.run(a, 'SELECT public.get_weekly_pushup_leaderboard(100)');
  PERFORM pg_temp.check_('W5.01b', (j -> 'me' ->> 'reps')::int = 20
                                   AND ((j ->> 'total_athletes')::int > 100  -- a busy live week may push the fixture below the 100 visible rows
                                        OR EXISTS (SELECT 1 FROM jsonb_array_elements(j -> 'entries') e WHERE (e ->> 'is_self')::boolean AND (e ->> 'reps')::int = 20)),
                         'the accepted workout appears for its owner as 20 reps with an is_self row');

  -- W5.02 the second workout overlaps the first accepted workout and must be rejected.
  -- The first range is [v_completed - 60 seconds, v_completed].
  -- The second range is [v_completed - 30 seconds, v_completed + 30 seconds].
  st := pg_temp.attempt_as(a, format(
    'INSERT INTO public.workout_submissions (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at) VALUES (%L, gen_random_uuid(), %L, %L, %L, %L, %L)',
    a, 'push_up', 30, 60, v_completed - interval '30 seconds', v_completed + interval '30 seconds'
  ));
  PERFORM pg_temp.check_('W5.02a', st = 'allowed' AND (SELECT count(*) FROM public.workout_submissions WHERE user_id = a AND status = 'rejected' AND rejection_reason = 'overlaps_accepted_workout') = 1,
                         'an overlapping second workout is rejected as overlaps_accepted_workout');
  j := pg_temp.run(a, 'SELECT public.get_weekly_pushup_leaderboard(100)');
  PERFORM pg_temp.check_('W5.02b', (j -> 'me' ->> 'reps')::int = 20,
                         'the overlapping workout does not inflate the weekly total');

  -- W5.03 500 reps in 60 seconds exceeds the validator's rep-rate threshold and is rejected.
  st := pg_temp.attempt_as(b, format(
    'INSERT INTO public.workout_submissions (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at) VALUES (%L, gen_random_uuid(), %L, %L, %L, %L, %L)',
    b, 'push_up', 500, 60, v_completed - interval '60 seconds', v_completed
  ));
  j2 := pg_temp.run(b, 'SELECT public.get_weekly_pushup_leaderboard(100)');
  PERFORM pg_temp.check_('W5.03', st = 'allowed' AND (SELECT status FROM public.workout_submissions WHERE user_id = b) = 'rejected'
                                  AND (j2 -> 'me') = 'null'::jsonb,
                         'a rejected implausible workout is not counted and its owner has no position');

  -- W5.04 callers see the same board; only their own flag differs.
  PERFORM pg_temp.check_('W5.04',
    (SELECT jsonb_agg(e - 'is_self' ORDER BY (e ->> 'rank')::int) FROM jsonb_array_elements(j -> 'entries') e)
    = (SELECT jsonb_agg(e - 'is_self' ORDER BY (e ->> 'rank')::int) FROM jsonb_array_elements(j2 -> 'entries') e),
    'the RPC gives two different signed-in users the same rows');

  PERFORM pg_temp.check_('W5.05', pg_temp.keys_of(j) = 'entries,limit,me,server_now,status,total_athletes,week_end,week_start'
                                    AND j ->> 'week_start' = to_char(v_ws AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                                    AND j ->> 'week_end' = to_char(v_we AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                         'the RPC reports the current server-side window, Monday 00:00 UTC to the next Monday 00:00 UTC');

  -- W5.06 authentication boundaries.
  PERFORM pg_temp.check_('W5.06a', pg_temp.attempt_anon('SELECT public.get_weekly_pushup_leaderboard(5)') = 'refused:42501',
                         'anon cannot call the leaderboard RPC (permission denied)');
  PERFORM pg_temp.check_('W5.06b', pg_temp.attempt_as(NULL, 'SELECT public.get_weekly_pushup_leaderboard(5)') = 'refused:28000',
                         'a session without a subject is refused (not authenticated)');
  PERFORM pg_temp.check_('W5.06c', pg_temp.attempt_as(a, 'SELECT public.get_weekly_pushup_leaderboard(5)') = 'allowed',
                         'a signed-in user can call the RPC');

  -- W5.07 a client cannot reach the internal functions.
  PERFORM pg_temp.check_('W5.07',
    pg_temp.attempt_as(a, 'SELECT public.weekly_pushup_ranking(now())') = 'refused:42501'
    AND pg_temp.attempt_as(a, format('SELECT public.weekly_pushup_leaderboard_at(%L, now(), 50)', pg_temp.u(1))) = 'refused:42501'
    AND pg_temp.attempt_as(a, 'SELECT * FROM public.weekly_pushup_week_bounds(now())') = 'refused:42501'
    AND pg_temp.attempt_anon('SELECT public.weekly_pushup_ranking(now())') = 'refused:42501',
    'authenticated and anon cannot execute any internal function');
  PERFORM pg_temp.check_('W5.07b', pg_temp.attempt_as(a, 'SELECT public.get_weekly_pushup_leaderboard(5, 6)') LIKE 'refused:%'
                                   AND pg_temp.attempt_as(a, 'SELECT public.get_weekly_pushup_leaderboard(p_user => gen_random_uuid())') LIKE 'refused:%',
                         'the RPC accepts no user, week or time argument');

  -- W5.08 the leaderboard did not loosen table access: users still read only their own rows.
  PERFORM pg_temp.check_('W5.08a', pg_temp.visible_as(a, format('SELECT count(*) FROM public.workout_submissions WHERE user_id = %L', pg_temp.u(1))) = 0
                                   AND pg_temp.visible_as(a, format('SELECT count(*) FROM public.workout_submissions WHERE user_id = %L', pg_temp.u(4))) = 0,
                         'a user still cannot read another user''s workout rows');
  PERFORM pg_temp.check_('W5.08b', pg_temp.visible_as(a, format('SELECT count(*) FROM public.profiles WHERE id <> %L', a)) = 0,
                         'a user still cannot read another user''s profile row');
  -- W5.08c clients cannot rewrite or self-accept submissions. Judged by the resulting DATA, not by whether the
  -- statement raised: under RLS an UPDATE with no matching policy silently changes 0 rows, which is equally safe.
  st := pg_temp.attempt_as(a, 'UPDATE public.workout_submissions SET reps = 99999');
  PERFORM pg_temp.check_('W5.08c1', NOT EXISTS (SELECT 1 FROM public.workout_submissions WHERE reps = 99999),
                         'a client UPDATE of workout_submissions changes no row');
  st := pg_temp.attempt_as(a, format(
    'INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at, status) VALUES (%L, %L, 10, 60, now(), now(), %L)',
    a, '30000000-0000-4000-8000-000000000001', 'accepted'));
  PERFORM pg_temp.check_('W5.08c2', st LIKE 'refused:%'
                                    OR NOT EXISTS (SELECT 1 FROM public.workout_submissions
                                                    WHERE client_session_id = '30000000-0000-4000-8000-000000000001' AND status = 'accepted'),
                         'a client cannot insert a submission as already accepted (refused, or not left accepted)');

  -- W5.09 the SECURITY DEFINER RPC sees OTHER athletes' accepted rows although the caller's own RLS would hide them:
  -- c has no workouts, yet the board c receives counts a's accepted workout and flags nobody as c.
  j2 := pg_temp.run(c, 'SELECT public.get_weekly_pushup_leaderboard(100)');
  PERFORM pg_temp.check_('W5.09', (j2 ->> 'total_athletes')::int >= 1 AND (j2 -> 'me') = 'null'::jsonb
                                  AND (j2 ->> 'total_athletes')::int = (j ->> 'total_athletes')::int
                                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j2 -> 'entries') e WHERE (e ->> 'is_self')::boolean),
                         'a caller with no workouts still sees the global board: the RPC reads past the caller''s own RLS');
END $rpc$;

SELECT 'ALL WEEKLY LEADERBOARD CHECKS PASSED' AS result;

ROLLBACK;