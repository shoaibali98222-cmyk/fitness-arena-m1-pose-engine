-- =============================================================================
-- Fitness Arena Stage A: verifier for 20261208000400_workout_submission_validation.sql
--
-- Run ONLY in the dedicated STAGING project (SQL Editor or psql), after the migration.
-- Part 1 is read-only catalog inspection.
-- Parts 2-5 insert fixture rows inside one transaction that ends in ROLLBACK, so it
--   leaves no data behind. It creates fixture auth.users rows; on staging, use throwaway
--   users and let the rollback remove them.
-- The concurrency race test is a SEPARATE script (supabase/verification/concurrency/),
--   because it needs two committed connections and cannot be rolled back.
-- Any FAIL raises an exception. A clean run prints PASS notices and ends with
-- "ALL STAGE A CHECKS PASSED" and the transaction is rolled back.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- PART 1: catalog checks (read-only)
-- -----------------------------------------------------------------------------
DO $cat$
DECLARE
  n integer;
  f record;
BEGIN
  -- Both functions exist, are SECURITY DEFINER only for the validator, and have an empty search_path.
  SELECT count(*) INTO n FROM pg_proc
   WHERE oid IN ('public.validate_workout_submission()'::regprocedure,
                 'public.enforce_submission_decision_rules()'::regprocedure);
  IF n <> 2 THEN RAISE EXCEPTION 'FAIL P1.1: expected 2 Stage A functions, found %', n; END IF;
  RAISE NOTICE 'PASS P1.1 both Stage A functions exist';

  SELECT prosecdef INTO STRICT f FROM pg_proc WHERE oid = 'public.validate_workout_submission()'::regprocedure;
  IF NOT f.prosecdef THEN RAISE EXCEPTION 'FAIL P1.2: validator is not SECURITY DEFINER'; END IF;
  SELECT prosecdef INTO STRICT f FROM pg_proc WHERE oid = 'public.enforce_submission_decision_rules()'::regprocedure;
  IF f.prosecdef THEN RAISE EXCEPTION 'FAIL P1.2: guard must not be SECURITY DEFINER'; END IF;
  RAISE NOTICE 'PASS P1.2 security modes correct';

  FOR f IN SELECT proname, proconfig FROM pg_proc
           WHERE oid IN ('public.validate_workout_submission()'::regprocedure,
                         'public.enforce_submission_decision_rules()'::regprocedure) LOOP
    IF f.proconfig IS NULL OR NOT (f.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'FAIL P1.3: % lacks empty search_path', f.proname;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS P1.3 both functions use empty search_path';

  -- No client role can execute either function directly.
  SELECT count(*) INTO n FROM pg_proc p
   WHERE p.oid IN ('public.validate_workout_submission()'::regprocedure,
                   'public.enforce_submission_decision_rules()'::regprocedure)
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('service_role', p.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'));
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL P1.4: a client-facing role can execute a Stage A function'; END IF;
  RAISE NOTICE 'PASS P1.4 no client role can execute Stage A functions';

  -- Triggers present, enabled, correct timing.
  SELECT count(*) INTO n FROM pg_trigger
   WHERE tgrelid = 'public.workout_submissions'::regclass AND NOT tgisinternal
     AND tgname IN ('workout_submissions_validate', 'workout_submissions_decision_guard')
     AND tgenabled = 'O';
  IF n <> 2 THEN RAISE EXCEPTION 'FAIL P1.5: expected 2 enabled Stage A triggers, found %', n; END IF;
  RAISE NOTICE 'PASS P1.5 both triggers present and enabled';

  -- Policies and privileges unchanged from F5.
  SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions';
  IF n <> 2 THEN RAISE EXCEPTION 'FAIL P1.6: expected 2 policies, found %', n; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions'
             AND cmd NOT IN ('SELECT', 'INSERT')) THEN
    RAISE EXCEPTION 'FAIL P1.6: unexpected UPDATE/DELETE/ALL policy';
  END IF;
  RAISE NOTICE 'PASS P1.6 policies unchanged (SELECT and INSERT only)';

  IF has_table_privilege('anon', 'public.workout_submissions', 'UPDATE')
     OR has_table_privilege('anon', 'public.workout_submissions', 'DELETE')
     OR has_table_privilege('authenticated', 'public.workout_submissions', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.workout_submissions', 'DELETE')
     OR has_table_privilege('anon', 'public.workout_submissions', 'SELECT')
     OR has_table_privilege('anon', 'public.workout_submissions', 'INSERT') THEN
    RAISE EXCEPTION 'FAIL P1.7: client table privileges differ from the audited F5 state';
  END IF;
  RAISE NOTICE 'PASS P1.7 client table privileges unchanged';

  -- Lock table exists, RLS on, no client privileges.
  IF to_regclass('public.submission_decision_locks') IS NULL THEN
    RAISE EXCEPTION 'FAIL P1.8: submission_decision_locks is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.submission_decision_locks'::regclass) THEN
    RAISE EXCEPTION 'FAIL P1.8: RLS not enabled on submission_decision_locks';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r
             WHERE has_table_privilege(r, 'public.submission_decision_locks', 'SELECT')
                OR has_table_privilege(r, 'public.submission_decision_locks', 'INSERT')
                OR has_table_privilege(r, 'public.submission_decision_locks', 'UPDATE')
                OR has_table_privilege(r, 'public.submission_decision_locks', 'DELETE')) THEN
    RAISE EXCEPTION 'FAIL P1.8: a client role has a privilege on submission_decision_locks';
  END IF;
  RAISE NOTICE 'PASS P1.8 decision lock table is server-only';
END
$cat$;


-- -----------------------------------------------------------------------------
-- PART 2: behaviour tests (fixtures rolled back at the end)
-- -----------------------------------------------------------------------------
-- Fixture users. Inside this transaction only.
INSERT INTO auth.users (id)
VALUES ('00000000-0000-4000-8000-00000000a001'),
       ('00000000-0000-4000-8000-00000000a002');

-- Helper: insert one pending row and check the resulting status and reason.
CREATE TEMP TABLE t_results (case_name text, status text, reason text) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.try_submit(
  p_case text, p_user uuid, p_reps integer, p_duration integer,
  p_started timestamptz, p_completed timestamptz, p_expect text, p_expect_reason text)
RETURNS void LANGUAGE plpgsql AS $t$
DECLARE
  v_id uuid := gen_random_uuid();
  v_status text;
  v_reason text;
BEGIN
  INSERT INTO public.workout_submissions
    (id, user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at)
  VALUES (v_id, p_user, gen_random_uuid(), 'push_up', p_reps, p_duration, p_started, p_completed);

  SELECT status, rejection_reason INTO v_status, v_reason
  FROM public.workout_submissions WHERE id = v_id;

  INSERT INTO t_results VALUES (p_case, v_status, v_reason);

  IF v_status <> p_expect OR v_reason IS DISTINCT FROM p_expect_reason THEN
    RAISE EXCEPTION 'FAIL %: expected % / %, got % / %',
      p_case, p_expect, coalesce(p_expect_reason, 'NULL'), v_status, coalesce(v_reason, 'NULL');
  END IF;
  RAISE NOTICE 'PASS %: % / %', p_case, v_status, coalesce(v_reason, 'NULL');
END
$t$;

-- All workouts sit inside the last 72 hours. Slot k starts at base + k * 3 hours,
-- so the 2-hour elapsed cap cannot clash with a neighbouring case.
DO $cases$
DECLARE
  a    uuid := '00000000-0000-4000-8000-00000000a001';
  b    uuid := '00000000-0000-4000-8000-00000000a002';
  base timestamptz := now() - interval '60 hours';
  s    timestamptz;
BEGIN
  -- Slot 0: valid workout (accepted). Ends base+30s.
  PERFORM pg_temp.try_submit('P2.01 valid workout', a, 20, 30,
    base, base + interval '30 seconds', 'accepted', NULL);

  -- Slot 1: duration below 2s
  s := base + interval '3 hours';
  PERFORM pg_temp.try_submit('P2.02 duration below 2s', a, 1, 1,
    s, s + interval '1 second', 'rejected', 'duration_too_short');

  -- Slot 2: duration above 1800s
  s := base + interval '6 hours';
  PERFORM pg_temp.try_submit('P2.03 duration above 1800s', a, 10, 1801,
    s, s + interval '1801 seconds', 'rejected', 'duration_too_long');

  -- Slot 3: elapsed above 7200s (duration itself is fine)
  s := base + interval '9 hours';
  PERFORM pg_temp.try_submit('P2.04 elapsed above 7200s', a, 10, 60,
    s, s + interval '7201 seconds', 'rejected', 'elapsed_too_long');

  -- Slot 4: 100s of active time in a 50s window
  s := base + interval '12 hours';
  PERFORM pg_temp.try_submit('P2.05 duration exceeds elapsed', a, 10, 100,
    s, s + interval '50 seconds', 'rejected', 'duration_exceeds_elapsed');

  -- Slot 5: reps above 1000
  s := base + interval '15 hours';
  PERFORM pg_temp.try_submit('P2.06 reps above 1000', a, 1001, 1500,
    s, s + interval '1500 seconds', 'rejected', 'reps_over_limit');

  -- Slot 6: 2s workout allows (2+1)*2 = 6 reps. 6 accepted.
  s := base + interval '18 hours';
  PERFORM pg_temp.try_submit('P2.07 rate exactly at limit', a, 6, 2,
    s, s + interval '2 seconds', 'accepted', NULL);

  -- Slot 7: 7 reps in 2s is over the limit.
  s := base + interval '21 hours';
  PERFORM pg_temp.try_submit('P2.08 rate just over limit', a, 7, 2,
    s, s + interval '2 seconds', 'rejected', 'rep_rate_too_high');

  -- Clock sanity (uses real now)
  PERFORM pg_temp.try_submit('P2.09 completed in future', a, 10, 30,
    now() + interval '1 hour' - interval '30 seconds', now() + interval '1 hour', 'rejected', 'completed_in_future');

  -- Completed 73 hours ago: older than the 72-hour window. Outside the 60h base on purpose.
  PERFORM pg_temp.try_submit('P2.10 completed 73h ago', a, 10, 30,
    now() - interval '73 hours' - interval '30 seconds', now() - interval '73 hours', 'rejected', 'completed_too_old');

  -- Overlaps P2.01 (base..base+30s): rejected.
  PERFORM pg_temp.try_submit('P2.11 overlaps accepted', a, 10, 30,
    base + interval '10 seconds', base + interval '40 seconds', 'rejected', 'overlaps_accepted_workout');

  -- Touches P2.01 end exactly: allowed.
  PERFORM pg_temp.try_submit('P2.12 touching boundary allowed', a, 10, 10,
    base + interval '30 seconds', base + interval '40 seconds', 'accepted', NULL);

  -- Same window as P2.01 but another user: allowed (overlap is per user).
  PERFORM pg_temp.try_submit('P2.13 same window other user', b, 10, 30,
    base, base + interval '30 seconds', 'accepted', NULL);

  -- Slot 10: overlaps only the rejected P2.11 window, not any accepted one. Rejected rows do not block.
  s := base + interval '30 hours';
  PERFORM pg_temp.try_submit('P2.14 rejected row does not block', a, 10, 30,
    s, s + interval '30 seconds', 'accepted', NULL);
END
$cases$;


-- -----------------------------------------------------------------------------
-- PART 3: decision guard tests
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
  v_acc uuid;
  v_ok  boolean;
  v_cnt integer;
BEGIN
  SELECT id INTO STRICT v_acc FROM public.workout_submissions
   WHERE user_id = '00000000-0000-4000-8000-00000000a001' AND status = 'accepted'
   ORDER BY started_at LIMIT 1;

  -- P3.01: a decided row cannot change status.
  v_ok := false;
  BEGIN
    UPDATE public.workout_submissions SET status = 'rejected', rejection_reason = 'x' WHERE id = v_acc;
  EXCEPTION WHEN sqlstate '42501' THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P3.01: decided row status changed'; END IF;
  RAISE NOTICE 'PASS P3.01 decided row status cannot change';

  -- P3.02: workout data is immutable.
  v_ok := false;
  BEGIN
    UPDATE public.workout_submissions SET reps = 999 WHERE id = v_acc;
  EXCEPTION WHEN sqlstate '42501' THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P3.02: workout data changed'; END IF;
  RAISE NOTICE 'PASS P3.02 workout data immutable';

  -- P3.03: with the validator disabled, a row stays pending. Only the validator
  -- (trigger depth >= 2) may decide it, so a direct decision must fail.
  ALTER TABLE public.workout_submissions DISABLE TRIGGER workout_submissions_validate;
  INSERT INTO public.workout_submissions
    (id, user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at)
  VALUES ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000a002',
          gen_random_uuid(), 'push_up', 5, 10, now() - interval '1 hour', now() - interval '1 hour' + interval '10 seconds');
  ALTER TABLE public.workout_submissions ENABLE TRIGGER workout_submissions_validate;

  v_ok := false;
  BEGIN
    UPDATE public.workout_submissions SET status = 'accepted' WHERE id = '00000000-0000-4000-8000-00000000c001';
  EXCEPTION WHEN sqlstate '42501' THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P3.03: pending row decided outside the validator'; END IF;
  RAISE NOTICE 'PASS P3.03 pending row cannot be decided outside the validator';

  -- P3.04: deleting an auth user cascades to their submissions (the real account-deletion path).
  -- Uses a dedicated fixture user, so it does not depend on the data above.
  INSERT INTO auth.users (id) VALUES ('00000000-0000-4000-8000-00000000e001');
  INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES ('00000000-0000-4000-8000-00000000e001', gen_random_uuid(), 10, 30,
          now() - interval '4 hours', now() - interval '4 hours' + interval '30 seconds');
  SELECT count(*) INTO v_cnt FROM public.workout_submissions WHERE user_id = '00000000-0000-4000-8000-00000000e001';
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'FAIL P3.04: setup created % submissions, expected 1', v_cnt; END IF;

  DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000e001';

  SELECT count(*) INTO v_cnt FROM public.workout_submissions WHERE user_id = '00000000-0000-4000-8000-00000000e001';
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL P3.04: cascade left % submissions behind', v_cnt; END IF;
  RAISE NOTICE 'PASS P3.04 deleting an auth user cascades to their submissions';

  -- P3.05: a direct DELETE of a single row is still permitted for the owner.
  DELETE FROM public.workout_submissions WHERE id = '00000000-0000-4000-8000-00000000c001';
  RAISE NOTICE 'PASS P3.05 owner-role DELETE of a row still works';
END
$guard$;


-- -----------------------------------------------------------------------------
-- PART 4: client-role path (what the app actually does). Runs as 'authenticated'
-- with a JWT subject set the way Supabase does it, then returns to the owner role.
-- -----------------------------------------------------------------------------
DO $client$
DECLARE
  me    uuid := '00000000-0000-4000-8000-00000000d001';
  other uuid := '00000000-0000-4000-8000-00000000d002';
  v_ok  boolean;
  v_cnt integer;
  v_st  text;
BEGIN
  INSERT INTO auth.users (id) VALUES (me), (other);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', me, 'role', 'authenticated')::text, true);

  -- P4.01 own valid pending insert is accepted by the validator.
  INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (me, gen_random_uuid(), 10, 30, now() - interval '2 hours', now() - interval '2 hours' + interval '30 seconds');
  SELECT status INTO v_st FROM public.workout_submissions WHERE user_id = me;
  IF v_st <> 'accepted' THEN RAISE EXCEPTION 'FAIL P4.01: own valid insert status %', v_st; END IF;
  RAISE NOTICE 'PASS P4.01 own valid insert accepted by validator';

  -- P4.02 insert for another user is refused by RLS.
  v_ok := false;
  BEGIN
    INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
    VALUES (other, gen_random_uuid(), 10, 30, now() - interval '5 hours', now() - interval '5 hours' + interval '30 seconds');
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P4.02: cross-user insert allowed'; END IF;
  RAISE NOTICE 'PASS P4.02 cross-user insert refused';

  -- P4.03 client cannot set status on insert.
  v_ok := false;
  BEGIN
    INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at, status)
    VALUES (me, gen_random_uuid(), 10, 30, now() - interval '6 hours', now() - interval '6 hours' + interval '30 seconds', 'accepted');
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P4.03: client set status on insert'; END IF;
  RAISE NOTICE 'PASS P4.03 client-set status refused';

  -- P4.04 client cannot UPDATE or DELETE.
  v_ok := false;
  BEGIN
    UPDATE public.workout_submissions SET status = 'accepted' WHERE user_id = me;
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P4.04: client UPDATE allowed'; END IF;
  v_ok := false;
  BEGIN
    DELETE FROM public.workout_submissions WHERE user_id = me;
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'FAIL P4.04: client DELETE allowed'; END IF;
  RAISE NOTICE 'PASS P4.04 client UPDATE and DELETE denied';

  -- P4.05 client sees only its own rows.
  SELECT count(*) INTO v_cnt FROM public.workout_submissions;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'FAIL P4.05: client sees % rows, expected 1', v_cnt; END IF;
  RAISE NOTICE 'PASS P4.05 client sees only own rows';

  RESET ROLE;
END
$client$;


-- -----------------------------------------------------------------------------
-- PART 5: summary, then roll everything back so staging is left unchanged.
-- -----------------------------------------------------------------------------
SELECT case_name, status, reason FROM t_results ORDER BY case_name;
DO $sum$ BEGIN RAISE NOTICE 'ALL STAGE A CHECKS PASSED (transaction will be rolled back)'; END $sum$;

ROLLBACK;
