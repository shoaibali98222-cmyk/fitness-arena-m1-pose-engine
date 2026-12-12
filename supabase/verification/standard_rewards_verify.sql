-- =============================================================================
-- Fitness Arena Stage C: verifier for 20261211000100_standard_rewards.sql
--
-- Run ONLY in the dedicated STAGING project (SQL Editor or psql) after the migration, or on a throwaway
-- local cluster with supabase/verification/local/run_local.sh.
-- Everything happens inside ONE transaction that ends in ROLLBACK, so it leaves no data behind and it
-- restores the reward switch to whatever it was. It creates fixture auth.users rows (throwaway ids).
-- It temporarily turns rewards ON and, for the historical scenarios, disables the user triggers of
-- public.workout_submissions; both are undone by the rollback.
-- Any FAIL raises an exception. A clean run prints PASS notices and ends with
-- "ALL STAGE C CHECKS PASSED".
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.check_(p_id text, p_ok boolean, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %: %', p_id, p_detail; END IF;
  RAISE NOTICE 'PASS % %', p_id, p_detail;
END $f$;

-- total_xp must always equal the sum of workout XP and completed-mission XP (achievements pay no XP).
CREATE FUNCTION pg_temp.xp_ok(p_user uuid) RETURNS boolean LANGUAGE sql AS $f$
  SELECT coalesce((SELECT total_xp FROM public.user_progress WHERE user_id = p_user), 0)
       = coalesce((SELECT sum(xp_awarded) FROM public.workout_rewards WHERE user_id = p_user), 0)
       + coalesce((SELECT sum(xp_reward) FROM public.mission_progress WHERE user_id = p_user AND completed_at IS NOT NULL), 0)
$f$;

CREATE FUNCTION pg_temp.xp(p_user uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT coalesce((SELECT total_xp FROM public.user_progress WHERE user_id = p_user), 0)
$f$;
CREATE FUNCTION pg_temp.rewards(p_user uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM public.workout_rewards WHERE user_id = p_user
$f$;
CREATE FUNCTION pg_temp.done(p_user uuid, p_mission text, p_period text DEFAULT NULL) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.mission_progress WHERE user_id = p_user AND mission_id = p_mission
                 AND (p_period IS NULL OR period_key = p_period) AND completed_at IS NOT NULL)
$f$;
CREATE FUNCTION pg_temp.cur(p_user uuid, p_mission text, p_period text) RETURNS integer LANGUAGE sql AS $f$
  SELECT current_value FROM public.mission_progress WHERE user_id = p_user AND mission_id = p_mission AND period_key = p_period
$f$;
CREATE FUNCTION pg_temp.has_ach(p_user uuid, p_id text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.user_achievements WHERE user_id = p_user AND achievement_id = p_id)
$f$;

-- Historical accepted workout (owner rights; user triggers must be disabled by the caller) + reward.
CREATE FUNCTION pg_temp.hist(p_user uuid, p_started timestamptz, p_reps integer) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.workout_submissions
    (id, user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at, status)
  VALUES (v_id, p_user, gen_random_uuid(), 'push_up', p_reps, 60, p_started, p_started + interval '60 seconds', 'accepted');
  PERFORM public.apply_standard_rewards(v_id);
  RETURN v_id;
END $f$;


-- -----------------------------------------------------------------------------
-- PART 1: catalog and privilege checks (read-only)
-- -----------------------------------------------------------------------------
DO $cat$
DECLARE
  t text; r text; n integer; f oid;
BEGIN
  RAISE NOTICE 'INFO reward switch at start of this run: rewards_enabled = %', (SELECT rewards_enabled FROM public.reward_settings);

  FOREACH t IN ARRAY ARRAY['reward_settings', 'reward_mission_defs', 'reward_achievement_defs', 'user_progress',
                           'workout_rewards', 'mission_progress', 'user_achievements'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'FAIL R1.1: RLS is off on %', t;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS R1.1 RLS is on for all 7 reward tables';

  FOREACH t IN ARRAY ARRAY['reward_settings', 'reward_mission_defs', 'reward_achievement_defs', 'user_progress',
                           'workout_rewards', 'mission_progress', 'user_achievements'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_table_privilege(r, 'public.' || t, 'INSERT') OR has_table_privilege(r, 'public.' || t, 'UPDATE')
         OR has_table_privilege(r, 'public.' || t, 'DELETE') OR has_table_privilege(r, 'public.' || t, 'TRUNCATE') THEN
        RAISE EXCEPTION 'FAIL R1.2: % can write %', r, t;
      END IF;
    END LOOP;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') THEN RAISE EXCEPTION 'FAIL R1.2: anon can read %', t; END IF;
    IF NOT has_table_privilege('authenticated', 'public.' || t, 'SELECT') THEN RAISE EXCEPTION 'FAIL R1.2: authenticated cannot read %', t; END IF;
  END LOOP;
  RAISE NOTICE 'PASS R1.2 clients can only SELECT the reward tables; anon sees nothing';

  FOREACH f IN ARRAY ARRAY['public.apply_standard_rewards(uuid)'::regprocedure::oid, 'public.grant_standard_rewards()'::regprocedure::oid,
                           'public.backfill_standard_rewards(uuid)'::regprocedure::oid, 'public.reward_day_hash(text)'::regprocedure::oid,
                           'public.reward_daily_mission_ids(date)'::regprocedure::oid] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN RAISE EXCEPTION 'FAIL R1.3: % can EXECUTE %', r, f::regprocedure; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL R1.3: PUBLIC can EXECUTE %', f::regprocedure;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated', 'public.set_my_timezone(text, boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_my_timezone(text, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL R1.3: set_my_timezone must be executable by authenticated only';
  END IF;
  RAISE NOTICE 'PASS R1.3 reward functions are server-only; set_my_timezone is authenticated-only';

  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.oid IN ('public.apply_standard_rewards(uuid)'::regprocedure,
        'public.grant_standard_rewards()'::regprocedure, 'public.backfill_standard_rewards(uuid)'::regprocedure,
        'public.set_my_timezone(text, boolean)'::regprocedure, 'public.reward_day_hash(text)'::regprocedure,
        'public.reward_daily_mission_ids(date)'::regprocedure) LOOP
    IF (SELECT proconfig IS NULL OR NOT (proconfig @> ARRAY['search_path=""']) FROM pg_proc WHERE oid = f) THEN
      RAISE EXCEPTION 'FAIL R1.4: % lacks an empty search_path', f::regprocedure;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS R1.4 every reward function has an empty search_path';

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.workout_submissions'::regclass
                 AND tgname = 'workout_submissions_rewards' AND tgenabled = 'O' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'FAIL R1.5: reward trigger missing or disabled';
  END IF;
  SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions';
  IF n <> 2 THEN RAISE EXCEPTION 'FAIL R1.5: workout_submissions policies changed (% found)', n; END IF;
  RAISE NOTICE 'PASS R1.5 reward trigger present; workout_submissions policies unchanged';

  SELECT count(*) INTO n FROM public.reward_mission_defs;
  IF n <> 12 THEN RAISE EXCEPTION 'FAIL R1.6: expected 12 mission defs, found %', n; END IF;
  SELECT count(*) INTO n FROM public.reward_achievement_defs;
  IF n <> 13 THEN RAISE EXCEPTION 'FAIL R1.6: expected 13 achievement defs, found %', n; END IF;
  RAISE NOTICE 'PASS R1.6 catalog sizes (12 missions, 13 achievements)';
END
$cat$;

-- R1.7: daily mission rotation equals the TypeScript dailyMissions() for 58 sample days (generated from game/missions.ts).
DO $rot$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(e.d, ', ') INTO bad
  FROM (VALUES
  ('2026-01-01', 'daily-reps-20', 'daily-set-15'),
  ('2026-01-08', 'daily-reps-25', 'daily-set-12'),
  ('2026-01-15', 'daily-reps-20', 'daily-set-10'),
  ('2026-01-22', 'daily-reps-25', 'daily-set-15'),
  ('2026-01-29', 'daily-reps-30', 'daily-set-15'),
  ('2026-02-05', 'daily-reps-20', 'daily-set-12'),
  ('2026-02-12', 'daily-reps-25', 'daily-set-15'),
  ('2026-02-19', 'daily-reps-25', 'daily-set-12'),
  ('2026-02-26', 'daily-reps-25', 'daily-set-12'),
  ('2026-03-05', 'daily-reps-20', 'daily-set-10'),
  ('2026-03-12', 'daily-reps-30', 'daily-set-15'),
  ('2026-03-19', 'daily-reps-25', 'daily-set-15'),
  ('2026-03-26', 'daily-reps-25', 'daily-set-15'),
  ('2026-04-02', 'daily-reps-25', 'daily-set-10'),
  ('2026-04-09', 'daily-reps-25', 'daily-set-15'),
  ('2026-04-16', 'daily-reps-20', 'daily-set-10'),
  ('2026-04-23', 'daily-reps-25', 'daily-set-15'),
  ('2026-04-30', 'daily-reps-20', 'daily-set-10'),
  ('2026-05-07', 'daily-reps-30', 'daily-set-12'),
  ('2026-05-14', 'daily-reps-20', 'daily-set-15'),
  ('2026-05-21', 'daily-reps-25', 'daily-set-10'),
  ('2026-05-28', 'daily-reps-20', 'daily-set-12'),
  ('2026-06-04', 'daily-reps-20', 'daily-set-15'),
  ('2026-06-11', 'daily-reps-20', 'daily-set-15'),
  ('2026-06-18', 'daily-reps-25', 'daily-set-15'),
  ('2026-06-25', 'daily-reps-20', 'daily-set-12'),
  ('2026-07-02', 'daily-reps-30', 'daily-set-10'),
  ('2026-07-09', 'daily-reps-30', 'daily-set-15'),
  ('2026-07-16', 'daily-reps-25', 'daily-set-12'),
  ('2026-07-23', 'daily-reps-30', 'daily-set-12'),
  ('2026-07-30', 'daily-reps-25', 'daily-set-10'),
  ('2026-08-06', 'daily-reps-20', 'daily-set-15'),
  ('2026-08-13', 'daily-reps-20', 'daily-set-10'),
  ('2026-08-20', 'daily-reps-25', 'daily-set-10'),
  ('2026-08-27', 'daily-reps-20', 'daily-set-12'),
  ('2026-09-03', 'daily-reps-20', 'daily-set-15'),
  ('2026-09-10', 'daily-reps-25', 'daily-set-10'),
  ('2026-09-17', 'daily-reps-30', 'daily-set-10'),
  ('2026-09-24', 'daily-reps-25', 'daily-set-12'),
  ('2026-10-01', 'daily-reps-25', 'daily-set-12'),
  ('2026-10-08', 'daily-reps-20', 'daily-set-10'),
  ('2026-10-15', 'daily-reps-20', 'daily-set-12'),
  ('2026-10-22', 'daily-reps-20', 'daily-set-12'),
  ('2026-10-29', 'daily-reps-25', 'daily-set-10'),
  ('2026-11-05', 'daily-reps-30', 'daily-set-15'),
  ('2026-11-12', 'daily-reps-25', 'daily-set-12'),
  ('2026-11-19', 'daily-reps-30', 'daily-set-12'),
  ('2026-11-26', 'daily-reps-20', 'daily-set-15'),
  ('2026-12-03', 'daily-reps-30', 'daily-set-15'),
  ('2026-12-10', 'daily-reps-20', 'daily-set-10'),
  ('2026-12-17', 'daily-reps-30', 'daily-set-15'),
  ('2026-12-24', 'daily-reps-25', 'daily-set-12'),
  ('2026-12-31', 'daily-reps-20', 'daily-set-12'),
  ('2027-01-07', 'daily-reps-30', 'daily-set-15'),
  ('2027-01-14', 'daily-reps-25', 'daily-set-15'),
  ('2027-01-21', 'daily-reps-30', 'daily-set-10'),
  ('2027-01-28', 'daily-reps-30', 'daily-set-12'),
  ('2027-02-04', 'daily-reps-25', 'daily-set-15')
  ) AS e(d, vol, st)
  WHERE (SELECT m.volume_id FROM public.reward_daily_mission_ids(e.d::date) m) IS DISTINCT FROM e.vol
     OR (SELECT m.set_id FROM public.reward_daily_mission_ids(e.d::date) m) IS DISTINCT FROM e.st;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL R1.7: rotation differs from game/missions.ts on %', bad; END IF;
  RAISE NOTICE 'PASS R1.7 daily mission rotation matches game/missions.ts on 58 sample days';
END
$rot$;


-- -----------------------------------------------------------------------------
-- PART 2: fixtures, and rewards switched ON for this transaction.
-- -----------------------------------------------------------------------------
-- Fail closed: the fixed fixture ids must not already exist. A real user with the same id would be modified.
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users
             WHERE id IN ('00000000-0000-4000-8000-0000000c0a01', '00000000-0000-4000-8000-0000000c0b01')) THEN
    RAISE EXCEPTION 'fixture id collision: refusing to run on a database that already has these users';
  END IF;
END
$guard$;

INSERT INTO auth.users (id) VALUES
  ('00000000-0000-4000-8000-0000000c0a01'),  -- A
  ('00000000-0000-4000-8000-0000000c0b01');  -- B
UPDATE public.reward_settings SET rewards_enabled = true;


-- -----------------------------------------------------------------------------
-- PART 3: the real flow (validator -> reward trigger). Times are relative to now(); no assertion here
-- depends on which calendar day they fall on.
-- -----------------------------------------------------------------------------
DO $flow$
DECLARE
  a uuid := '00000000-0000-4000-8000-0000000c0a01';
  b uuid := '00000000-0000-4000-8000-0000000c0b01';
  v_id uuid; v_status text; v_xp0 integer; v_xp1 integer; n0 integer; ok boolean; v_back integer;
BEGIN
  -- R3.01 an accepted Standard workout earns workout XP, a mission, an achievement and a streak.
  INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (gen_random_uuid(), a, gen_random_uuid(), 20, 30, now() - interval '10 hours', now() - interval '10 hours' + interval '30 seconds')
  RETURNING id INTO v_id;
  SELECT status INTO v_status FROM public.workout_submissions WHERE id = v_id;
  PERFORM pg_temp.check_('R3.01a', v_status = 'accepted', 'validator accepted the workout');
  PERFORM pg_temp.check_('R3.01b', pg_temp.rewards(a) = 1 AND (SELECT xp_awarded FROM public.workout_rewards WHERE submission_id = v_id) = 100,
    'accepted 20-rep workout earned 100 workout XP (20 x 5)');
  PERFORM pg_temp.check_('R3.01c', pg_temp.done(a, 'beginner-first-workout', 'onboarding') AND pg_temp.has_ach(a, 'first-workout'),
    'first-workout mission completed and First Steps unlocked');
  PERFORM pg_temp.check_('R3.01d', pg_temp.xp_ok(a) AND pg_temp.xp(a) >= 140,
    'total XP = workout XP + completed mission XP (' || pg_temp.xp(a) || ')');
  PERFORM pg_temp.check_('R3.01e', (SELECT current_streak FROM public.user_progress WHERE user_id = a) = 1, 'streak started at 1');

  -- R3.02 a rejected workout earns nothing.
  v_xp0 := pg_temp.xp(a); n0 := pg_temp.rewards(a);
  INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (gen_random_uuid(), a, gen_random_uuid(), 7, 2, now() - interval '9 hours', now() - interval '9 hours' + interval '2 seconds')
  RETURNING id INTO v_id;
  SELECT status INTO v_status FROM public.workout_submissions WHERE id = v_id;
  PERFORM pg_temp.check_('R3.02', v_status = 'rejected' AND pg_temp.xp(a) = v_xp0 AND pg_temp.rewards(a) = n0,
    'rejected workout: no reward row, no XP change');

  -- R3.03 a pending workout earns nothing (validator disabled so the row stays pending, as old pre-Stage-A rows do).
  ALTER TABLE public.workout_submissions DISABLE TRIGGER workout_submissions_validate;
  INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (gen_random_uuid(), a, gen_random_uuid(), 30, 60, now() - interval '8 hours', now() - interval '8 hours' + interval '60 seconds')
  RETURNING id INTO v_id;
  ALTER TABLE public.workout_submissions ENABLE TRIGGER workout_submissions_validate;
  SELECT status INTO v_status FROM public.workout_submissions WHERE id = v_id;
  PERFORM pg_temp.check_('R3.03a', v_status = 'pending', 'fixture row is pending');
  PERFORM pg_temp.check_('R3.03b', public.apply_standard_rewards(v_id) = false AND pg_temp.xp(a) = v_xp0 AND pg_temp.rewards(a) = n0,
    'pending workout: apply returns false, nothing granted, even when called directly');

  -- R3.04 Beta cannot exist as a server row: only exercise = push_up is storable, and the reward code requires it.
  ok := false;
  BEGIN
    INSERT INTO public.workout_submissions (id, user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at)
    VALUES (gen_random_uuid(), a, gen_random_uuid(), 'beta_push_up', 10, 30, now() - interval '7 hours', now() - interval '7 hours' + interval '30 seconds');
  EXCEPTION WHEN check_violation THEN ok := true; END;
  PERFORM pg_temp.check_('R3.04', ok AND pg_temp.xp(a) = v_xp0, 'a non-Standard exercise cannot be stored, so it can never earn rewards');

  -- R3.05 re-processing an already rewarded workout (retry, replay, double call) earns nothing more.
  SELECT submission_id INTO v_id FROM public.workout_rewards WHERE user_id = a;
  PERFORM pg_temp.check_('R3.05', public.apply_standard_rewards(v_id) = false AND public.apply_standard_rewards(v_id) = false
    AND pg_temp.xp(a) = v_xp0 AND pg_temp.rewards(a) = n0 AND pg_temp.xp_ok(a), 'processing the same workout twice more changes nothing');

  -- R3.06 re-sending the same client_session_id is refused by the unique key and earns nothing.
  ok := false;
  BEGIN
    INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
    SELECT user_id, client_session_id, reps, duration_seconds, started_at, completed_at FROM public.workout_submissions WHERE id = v_id;
  EXCEPTION WHEN unique_violation THEN ok := true; END;
  PERFORM pg_temp.check_('R3.06', ok AND pg_temp.xp(a) = v_xp0 AND pg_temp.rewards(a) = n0, 'duplicate client_session_id: refused, no second reward');

  -- R3.07 with the switch OFF a valid accepted workout earns nothing; R3.08 backfill rewards it once.
  UPDATE public.reward_settings SET rewards_enabled = false;
  INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (gen_random_uuid(), a, gen_random_uuid(), 12, 30, now() - interval '6 hours', now() - interval '6 hours' + interval '30 seconds')
  RETURNING id INTO v_id;
  SELECT status INTO v_status FROM public.workout_submissions WHERE id = v_id;
  PERFORM pg_temp.check_('R3.07', v_status = 'accepted' AND pg_temp.xp(a) = v_xp0 AND pg_temp.rewards(a) = n0,
    'switch off: workout still accepted, but earns nothing');
  UPDATE public.reward_settings SET rewards_enabled = true;
  v_back := public.backfill_standard_rewards(a);
  PERFORM pg_temp.check_('R3.08a', v_back = 1 AND pg_temp.rewards(a) = n0 + 1 AND pg_temp.xp(a) >= v_xp0 + 60 AND pg_temp.xp_ok(a),
    'backfill rewarded exactly the one missing accepted workout (its 60 XP, plus any mission it completed)');
  v_xp1 := pg_temp.xp(a);
  PERFORM pg_temp.check_('R3.08b', public.backfill_standard_rewards(a) = 0 AND pg_temp.rewards(a) = n0 + 1 AND pg_temp.xp(a) = v_xp1 AND pg_temp.xp_ok(a),
    'second backfill for the fixture user rewards nothing (idempotent); its XP and reward count are unchanged');
END
$flow$;


-- -----------------------------------------------------------------------------
-- PART 4: historical scenarios. User triggers are disabled so fixed past dates can be inserted as accepted
-- rows and passed through apply_standard_rewards(), the same function the trigger calls.
-- -----------------------------------------------------------------------------
ALTER TABLE public.workout_submissions DISABLE TRIGGER USER;

INSERT INTO auth.users (id) SELECT ('00000000-0000-4000-8000-0000000d' || lpad(to_hex(i), 4, '0'))::uuid FROM generate_series(1, 20) i;

-- Missions
DO $missions$
DECLARE
  u1 uuid := '00000000-0000-4000-8000-0000000d0001';
  u2 uuid := '00000000-0000-4000-8000-0000000d0002';
  u3 uuid := '00000000-0000-4000-8000-0000000d0003';
  u4 uuid := '00000000-0000-4000-8000-0000000d0004';
  u5 uuid := '00000000-0000-4000-8000-0000000d0005';
  day date := date '2026-03-04';
  vol text; st text; vol_t integer; vol_xp integer; set_t integer; x0 integer;
BEGIN
  SELECT m.volume_id, m.set_id INTO vol, st FROM public.reward_daily_mission_ids(day) m;
  SELECT target, xp_reward INTO vol_t, vol_xp FROM public.reward_mission_defs WHERE id = vol;
  SELECT target INTO set_t FROM public.reward_mission_defs WHERE id = st;

  -- R4.01 daily volume accumulates across workouts and pays once.
  PERFORM pg_temp.hist(u1, timestamptz '2026-03-04 08:00+00', 10);
  PERFORM pg_temp.check_('R4.01a', pg_temp.cur(u1, vol, '2026-03-04') = 10 AND NOT pg_temp.done(u1, vol),
    'after 10 reps the day''s volume mission shows 10/' || vol_t || ' and is not done');
  PERFORM pg_temp.check_('R4.01b', NOT pg_temp.done(u1, 'daily-sessions-2'), 'one session does not complete "2 workouts today"');
  PERFORM pg_temp.hist(u1, timestamptz '2026-03-04 12:00+00', 20);
  PERFORM pg_temp.check_('R4.01c', pg_temp.cur(u1, vol, '2026-03-04') = 30 AND pg_temp.done(u1, vol), 'volume mission completes at 30 reps (target ' || vol_t || ')');
  PERFORM pg_temp.check_('R4.01d', pg_temp.done(u1, 'daily-sessions-2'), 'two sessions complete "2 workouts today"');
  PERFORM pg_temp.check_('R4.01e', pg_temp.done(u1, st) = (20 >= set_t), 'strong-set mission follows best set 20 vs target ' || set_t);
  x0 := pg_temp.xp(u1);
  PERFORM pg_temp.hist(u1, timestamptz '2026-03-04 18:00+00', 5);
  PERFORM pg_temp.check_('R4.01f', pg_temp.xp(u1) = x0 + 25 AND pg_temp.xp_ok(u1), 'a third workout adds only its own 25 XP; completed missions do not pay again');

  -- R4.02 weekly "active days" missions (week = Monday..Sunday), paid once each.
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-02 09:00+00', 5);  -- Mon
  PERFORM pg_temp.check_('R4.02a', pg_temp.cur(u2, 'beginner-two-days', '2026-03-02') = 1 AND NOT pg_temp.done(u2, 'beginner-two-days'), '1 active day: "two days" not done');
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-03 09:00+00', 5);  -- Tue
  PERFORM pg_temp.check_('R4.02b', pg_temp.done(u2, 'beginner-two-days', '2026-03-02') AND NOT pg_temp.done(u2, 'weekly-active-3'), '2 active days: "two days" done, "three days" not');
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-03 15:00+00', 5);  -- Tue again
  PERFORM pg_temp.check_('R4.02c', pg_temp.cur(u2, 'weekly-active-3', '2026-03-02') = 2, 'a second workout the same day does not add an active day');
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-04 09:00+00', 5);  -- Wed
  PERFORM pg_temp.check_('R4.02d', pg_temp.done(u2, 'weekly-active-3', '2026-03-02') AND NOT pg_temp.done(u2, 'weekly-active-5'), '3 active days: "three days" done');
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-05 09:00+00', 5);  -- Thu
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-06 09:00+00', 5);  -- Fri
  PERFORM pg_temp.check_('R4.02e', pg_temp.done(u2, 'weekly-active-5', '2026-03-02') AND pg_temp.xp_ok(u2), '5 active days: "five days" done; XP still consistent');
  PERFORM pg_temp.hist(u2, timestamptz '2026-03-09 09:00+00', 5);  -- next Monday: a NEW week
  PERFORM pg_temp.check_('R4.02f', pg_temp.cur(u2, 'beginner-two-days', '2026-03-09') = 1 AND NOT pg_temp.done(u2, 'beginner-two-days', '2026-03-09')
    AND pg_temp.cur(u2, 'beginner-two-days', '2026-03-02') = 5, 'the next week starts its own progress at 1');

  -- R4.03 Sunday and the following Monday are different weeks.
  PERFORM pg_temp.hist(u3, timestamptz '2026-03-08 20:00+00', 5);  -- Sun
  PERFORM pg_temp.hist(u3, timestamptz '2026-03-09 08:00+00', 5);  -- Mon
  PERFORM pg_temp.check_('R4.03', NOT pg_temp.done(u3, 'beginner-two-days') AND pg_temp.cur(u3, 'beginner-two-days', '2026-03-02') = 1
    AND pg_temp.cur(u3, 'beginner-two-days', '2026-03-09') = 1, 'Sunday + Monday = two different weeks, so neither completes "two days"');

  -- R4.04 first-workout mission is one-time, even across weeks.
  PERFORM pg_temp.check_('R4.04', (SELECT count(*) FROM public.mission_progress WHERE user_id = u2 AND mission_id = 'beginner-first-workout') = 1
    AND pg_temp.done(u2, 'beginner-first-workout', 'onboarding'), 'first-workout mission has a single onboarding row');

  -- R4.05 seven-day streak mission pays once per run and not again while the run continues.
  FOR i IN 0..6 LOOP PERFORM pg_temp.hist(u4, timestamptz '2026-03-02 07:00+00' + i * interval '1 day', 5); END LOOP;
  PERFORM pg_temp.check_('R4.05a', pg_temp.done(u4, 'weekly-streak-7', '2026-03-02'), 'seven consecutive days complete the streak mission');
  x0 := pg_temp.xp(u4);
  PERFORM pg_temp.hist(u4, timestamptz '2026-03-09 07:00+00', 5);
  PERFORM pg_temp.check_('R4.05b', pg_temp.xp(u4) = x0 + 25 AND (SELECT count(*) FROM public.mission_progress WHERE user_id = u4 AND mission_id = 'weekly-streak-7') = 1
    AND pg_temp.xp_ok(u4), 'day 8 of the same run adds no second streak-mission payout (only its own 25 XP; week missions aside)');
END
$missions$;


-- Streaks and time zones
DO $streaks$
DECLARE
  s1 uuid := '00000000-0000-4000-8000-0000000d0006';  -- several workouts one day
  s2 uuid := '00000000-0000-4000-8000-0000000d0007';  -- consecutive days
  s3 uuid := '00000000-0000-4000-8000-0000000d0008';  -- gap resets current, keeps longest
  s4 uuid := '00000000-0000-4000-8000-0000000d0009';  -- late submission fills a gap
  kol uuid := '00000000-0000-4000-8000-0000000d000a'; -- Asia/Kolkata
  utc uuid := '00000000-0000-4000-8000-0000000d000b'; -- default zone, same instants
  ny  uuid := '00000000-0000-4000-8000-0000000d000c'; -- America/New_York across spring-forward
  tzu uuid := '00000000-0000-4000-8000-0000000d000d'; -- zone change policy
  tz text; ok boolean; frozen date;
BEGIN
  -- R6.01 several workouts on one day are one streak day.
  PERFORM pg_temp.hist(s1, timestamptz '2026-03-04 06:00+00', 5);
  PERFORM pg_temp.hist(s1, timestamptz '2026-03-04 12:00+00', 5);
  PERFORM pg_temp.hist(s1, timestamptz '2026-03-04 20:00+00', 5);
  PERFORM pg_temp.check_('R6.01', (SELECT current_streak FROM public.user_progress WHERE user_id = s1) = 1
    AND (SELECT longest_streak FROM public.user_progress WHERE user_id = s1) = 1 AND pg_temp.rewards(s1) = 3 AND NOT pg_temp.has_ach(s1, 'streak-3'),
    'three workouts on one day: streak 1, three workouts counted');

  -- R6.02 consecutive days extend the streak.
  PERFORM pg_temp.hist(s2, timestamptz '2026-03-02 09:00+00', 5);
  PERFORM pg_temp.hist(s2, timestamptz '2026-03-03 09:00+00', 5);
  PERFORM pg_temp.check_('R6.02a', (SELECT current_streak FROM public.user_progress WHERE user_id = s2) = 2 AND NOT pg_temp.has_ach(s2, 'streak-3'), 'two consecutive days: streak 2, Streak-3 still locked');
  PERFORM pg_temp.hist(s2, timestamptz '2026-03-04 09:00+00', 5);
  PERFORM pg_temp.check_('R6.02b', (SELECT current_streak FROM public.user_progress WHERE user_id = s2) = 3 AND pg_temp.has_ach(s2, 'streak-3')
    AND (SELECT unlocked_on FROM public.user_achievements WHERE user_id = s2 AND achievement_id = 'streak-3') = date '2026-03-04',
    'third consecutive day: streak 3 and On a Roll unlocks on that day');

  -- R6.03 a missed day resets the current streak but never the longest.
  PERFORM pg_temp.hist(s3, timestamptz '2026-03-02 09:00+00', 5);
  PERFORM pg_temp.hist(s3, timestamptz '2026-03-03 09:00+00', 5);
  PERFORM pg_temp.hist(s3, timestamptz '2026-03-04 09:00+00', 5);
  PERFORM pg_temp.hist(s3, timestamptz '2026-03-06 09:00+00', 5);  -- 03-05 missed
  PERFORM pg_temp.check_('R6.03', (SELECT current_streak FROM public.user_progress WHERE user_id = s3) = 1
    AND (SELECT longest_streak FROM public.user_progress WHERE user_id = s3) = 3 AND pg_temp.has_ach(s3, 'streak-3'),
    'after a gap: current 1, longest stays 3, earned achievement stays');

  -- R6.04 a late (but accepted) submission for the missing day reconnects the run.
  PERFORM pg_temp.hist(s4, timestamptz '2026-03-02 09:00+00', 5);
  PERFORM pg_temp.hist(s4, timestamptz '2026-03-04 09:00+00', 5);
  PERFORM pg_temp.check_('R6.04a', (SELECT current_streak FROM public.user_progress WHERE user_id = s4) = 1, 'gap on 03-03: current streak 1');
  PERFORM pg_temp.hist(s4, timestamptz '2026-03-03 09:00+00', 5);
  PERFORM pg_temp.check_('R6.04b', (SELECT current_streak FROM public.user_progress WHERE user_id = s4) = 3
    AND (SELECT last_active_day FROM public.user_progress WHERE user_id = s4) = date '2026-03-04', 'out-of-order submission fills the gap: streak 3, last day unchanged');

  -- R6.05 time zone boundary. 18:00Z and 19:00Z straddle midnight in Kolkata (UTC+5:30) but not in UTC.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', kol, 'role', 'authenticated')::text, true);
  tz := public.set_my_timezone('Asia/Kolkata');
  RESET ROLE;
  PERFORM pg_temp.check_('R6.05a', tz = 'Asia/Kolkata', 'set_my_timezone stored Asia/Kolkata for the caller');
  PERFORM pg_temp.hist(kol, timestamptz '2026-03-10 18:00+00', 5);   -- 23:30 IST on 03-10
  PERFORM pg_temp.hist(kol, timestamptz '2026-03-10 19:00+00', 5);   -- 00:30 IST on 03-11
  PERFORM pg_temp.hist(utc, timestamptz '2026-03-10 18:00+00', 5);
  PERFORM pg_temp.hist(utc, timestamptz '2026-03-10 19:00+00', 5);
  PERFORM pg_temp.check_('R6.05b', (SELECT array_agg(activity_day ORDER BY activity_day) FROM public.workout_rewards WHERE user_id = kol)
      = ARRAY[date '2026-03-10', date '2026-03-11'] AND (SELECT current_streak FROM public.user_progress WHERE user_id = kol) = 2,
    'Kolkata: the same two instants are two calendar days, streak 2');
  PERFORM pg_temp.check_('R6.05c', (SELECT array_agg(DISTINCT activity_day) FROM public.workout_rewards WHERE user_id = utc) = ARRAY[date '2026-03-10']
      AND (SELECT current_streak FROM public.user_progress WHERE user_id = utc) = 1
      AND (SELECT timezone FROM public.user_progress WHERE user_id = utc) = 'UTC',
    'default UTC account: the same instants are one day, streak 1');

  -- R6.06 daylight-saving change: New York springs forward on 2026-03-08. Days stay consecutive.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', ny, 'role', 'authenticated')::text, true);
  PERFORM public.set_my_timezone('America/New_York');
  RESET ROLE;
  PERFORM pg_temp.hist(ny, timestamptz '2026-03-08 04:30+00', 5);   -- 23:30 EST on 03-07
  PERFORM pg_temp.hist(ny, timestamptz '2026-03-08 05:30+00', 5);   -- 00:30 EST on 03-08
  PERFORM pg_temp.hist(ny, timestamptz '2026-03-09 03:30+00', 5);   -- 23:30 EDT on 03-08
  PERFORM pg_temp.hist(ny, timestamptz '2026-03-09 04:30+00', 5);   -- 00:30 EDT on 03-09
  PERFORM pg_temp.check_('R6.06', (SELECT array_agg(DISTINCT activity_day ORDER BY activity_day) FROM public.workout_rewards WHERE user_id = ny)
      = ARRAY[date '2026-03-07', date '2026-03-08', date '2026-03-09'] AND (SELECT current_streak FROM public.user_progress WHERE user_id = ny) = 3,
    'New York across spring-forward: 03-07, 03-08, 03-09, streak 3');

  -- R6.07 time zone policy: validated, limited, and past days stay frozen.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tzu, 'role', 'authenticated')::text, true);
  ok := false;
  BEGIN PERFORM public.set_my_timezone('Not/AZone'); EXCEPTION WHEN invalid_parameter_value THEN ok := true; END;
  PERFORM pg_temp.check_('R6.07a', ok, 'an unknown zone name is refused');
  ok := false;
  BEGIN PERFORM public.set_my_timezone('posix/UTC'); EXCEPTION WHEN invalid_parameter_value THEN ok := true; END;
  PERFORM pg_temp.check_('R6.07b', ok, 'alias directories (posix/...) are refused');
  PERFORM public.set_my_timezone('Asia/Kolkata');
  RESET ROLE;
  PERFORM pg_temp.hist(tzu, timestamptz '2026-03-10 19:00+00', 5);   -- 03-11 in Kolkata
  SELECT activity_day INTO frozen FROM public.workout_rewards WHERE user_id = tzu;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tzu, 'role', 'authenticated')::text, true);
  tz := public.set_my_timezone('Pacific/Auckland');
  PERFORM pg_temp.check_('R6.07c', tz = 'Asia/Kolkata', 'a second change inside 7 days is ignored (zone stays Asia/Kolkata)');
  RESET ROLE;
  UPDATE public.user_progress SET timezone_set_at = now() - interval '8 days' WHERE user_id = tzu;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tzu, 'role', 'authenticated')::text, true);
  tz := public.set_my_timezone('Pacific/Auckland');
  RESET ROLE;
  PERFORM pg_temp.check_('R6.07d', tz = 'Pacific/Auckland', 'after 7 days the zone can change');
  PERFORM pg_temp.check_('R6.07e', (SELECT activity_day FROM public.workout_rewards WHERE user_id = tzu) = frozen,
    'changing the zone never rewrites an already rewarded day');
  ok := false;
  SET LOCAL ROLE anon;
  BEGIN PERFORM public.set_my_timezone('UTC'); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  RESET ROLE;
  PERFORM pg_temp.check_('R6.07f', ok, 'a signed-out (anon) caller cannot set a zone');

  -- R6.08 "only if unset" detects once and never moves an already chosen zone, even after 7 days.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tzu, 'role', 'authenticated')::text, true);
  RESET ROLE;
  UPDATE public.user_progress SET timezone_set_at = now() - interval '30 days' WHERE user_id = tzu;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tzu, 'role', 'authenticated')::text, true);
  tz := public.set_my_timezone('Europe/London', true);
  RESET ROLE;
  PERFORM pg_temp.check_('R6.08', tz = 'Pacific/Auckland', 'p_only_if_unset = true leaves an already chosen zone alone');
END
$streaks$;

-- Achievements
DO $ach$
DECLARE
  t1 uuid := '00000000-0000-4000-8000-0000000d000e';
  t2 uuid := '00000000-0000-4000-8000-0000000d000f';
  t3 uuid := '00000000-0000-4000-8000-0000000d0010';
  i integer;
BEGIN
  -- R5.01 volume: 99 reps does not unlock Century, 100 does, once.
  PERFORM pg_temp.hist(t1, timestamptz '2026-03-02 09:00+00', 40);
  PERFORM pg_temp.hist(t1, timestamptz '2026-03-02 12:00+00', 40);
  PERFORM pg_temp.hist(t1, timestamptz '2026-03-02 15:00+00', 19);
  PERFORM pg_temp.check_('R5.01a', NOT pg_temp.has_ach(t1, 'reps-100') AND pg_temp.has_ach(t1, 'first-workout'), '99 total reps: Century locked, First Steps unlocked');
  PERFORM pg_temp.hist(t1, timestamptz '2026-03-03 09:00+00', 1);
  PERFORM pg_temp.check_('R5.01b', pg_temp.has_ach(t1, 'reps-100') AND (SELECT unlocked_on FROM public.user_achievements WHERE user_id = t1 AND achievement_id = 'reps-100') = date '2026-03-03',
    'the 100th rep unlocks Century on the day it happened');
  PERFORM pg_temp.hist(t1, timestamptz '2026-03-04 09:00+00', 30);
  PERFORM pg_temp.check_('R5.01c', (SELECT count(*) FROM public.user_achievements WHERE user_id = t1 AND achievement_id = 'reps-100') = 1 AND NOT pg_temp.has_ach(t1, 'reps-500'),
    'further workouts do not duplicate an unlock or unlock a higher tier early');

  -- R5.02 best set is one workout, not a total.
  PERFORM pg_temp.hist(t2, timestamptz '2026-03-02 09:00+00', 19);
  PERFORM pg_temp.hist(t2, timestamptz '2026-03-02 12:00+00', 19);
  PERFORM pg_temp.check_('R5.02a', NOT pg_temp.has_ach(t2, 'set-20'), 'two 19-rep sets are not a 20-rep set');
  PERFORM pg_temp.hist(t2, timestamptz '2026-03-02 15:00+00', 20);
  PERFORM pg_temp.check_('R5.02b', pg_temp.has_ach(t2, 'set-20') AND NOT pg_temp.has_ach(t2, 'set-30'), 'a 20-rep set unlocks Solid Set only');

  -- R5.03 workout count.
  FOR i IN 1..9 LOOP PERFORM pg_temp.hist(t3, timestamptz '2026-03-02 06:00+00' + i * interval '1 hour', 3); END LOOP;
  PERFORM pg_temp.check_('R5.03a', NOT pg_temp.has_ach(t3, 'workouts-10'), 'nine workouts: Habit Forming locked');
  PERFORM pg_temp.hist(t3, timestamptz '2026-03-02 20:00+00', 3);
  PERFORM pg_temp.check_('R5.03b', pg_temp.has_ach(t3, 'workouts-10') AND NOT pg_temp.has_ach(t3, 'workouts-25'), 'the tenth workout unlocks Habit Forming');

  -- R5.04 achievements never pay XP, and XP stays consistent for every fixture user.
  PERFORM pg_temp.check_('R5.04', NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text LIKE '00000000-0000-4000-8000-0000000d%' AND NOT pg_temp.xp_ok(u.id)),
    'for every fixture user total XP = workout XP + completed mission XP (achievements add none)');
END
$ach$;

ALTER TABLE public.workout_submissions ENABLE TRIGGER USER;


-- -----------------------------------------------------------------------------
-- PART 5: isolation and client-role access
-- -----------------------------------------------------------------------------
DO $iso$
DECLARE
  a uuid := '00000000-0000-4000-8000-0000000c0a01';
  b uuid := '00000000-0000-4000-8000-0000000c0b01';
  xa integer; ra integer; ach_a integer; n integer; ok boolean;
BEGIN
  xa := pg_temp.xp(a); ra := pg_temp.rewards(a); SELECT count(*) INTO ach_a FROM public.user_achievements WHERE user_id = a;

  -- R7.01 B earns through the real flow; A's state does not move.
  INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (b, gen_random_uuid(), 40, 60, now() - interval '30 hours', now() - interval '30 hours' + interval '60 seconds');
  PERFORM pg_temp.check_('R7.01', pg_temp.rewards(b) = 1 AND pg_temp.xp(b) >= 200 AND pg_temp.xp(a) = xa AND pg_temp.rewards(a) = ra
    AND (SELECT count(*) FROM public.user_achievements WHERE user_id = a) = ach_a, 'B''s accepted workout rewards B and leaves A unchanged');

  -- R7.02 reading as B returns only B's rows from every reward table.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  SELECT (SELECT count(*) FROM public.user_progress WHERE user_id <> b) + (SELECT count(*) FROM public.workout_rewards WHERE user_id <> b)
       + (SELECT count(*) FROM public.mission_progress WHERE user_id <> b) + (SELECT count(*) FROM public.user_achievements WHERE user_id <> b) INTO n;
  PERFORM pg_temp.check_('R7.02a', n = 0, 'as B, no row of any reward table belongs to another user');
  SELECT count(*) INTO n FROM public.user_progress;
  PERFORM pg_temp.check_('R7.02b', n = 1, 'as B, user_progress shows exactly B''s own row');
  SELECT count(*) INTO n FROM public.workout_rewards WHERE user_id = a;
  PERFORM pg_temp.check_('R7.02c', n = 0, 'as B, asking for A''s rewards by id returns nothing');

  -- R7.03 B cannot write rewards, call the reward functions, or touch A's zone.
  ok := false; BEGIN INSERT INTO public.user_achievements (user_id, achievement_id, unlocked_on) VALUES (b, 'set-50', current_date); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03a', ok, 'client INSERT into user_achievements denied');
  ok := false; BEGIN UPDATE public.user_progress SET total_xp = 999999 WHERE user_id = b; EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03b', ok, 'client UPDATE of its own XP denied');
  ok := false; BEGIN UPDATE public.mission_progress SET completed_at = now(), current_value = target WHERE user_id = b; EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03c', ok, 'client UPDATE of mission progress denied');
  ok := false; BEGIN DELETE FROM public.workout_rewards WHERE user_id = b; EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03d', ok, 'client DELETE of reward rows denied');
  ok := false; BEGIN UPDATE public.reward_settings SET rewards_enabled = false; EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03e', ok, 'client cannot flip the reward switch');
  ok := false; BEGIN PERFORM public.apply_standard_rewards(gen_random_uuid()); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  PERFORM pg_temp.check_('R7.03f', ok, 'client cannot call apply_standard_rewards');
  ok := NOT has_function_privilege('authenticated', 'public.backfill_standard_rewards(uuid)', 'EXECUTE');
  PERFORM pg_temp.check_('R7.03g', ok, 'client cannot call backfill_standard_rewards');
  PERFORM public.set_my_timezone('Europe/London');
  RESET ROLE;
  PERFORM pg_temp.check_('R7.03h', (SELECT timezone FROM public.user_progress WHERE user_id = b) = 'Europe/London'
    AND (SELECT timezone FROM public.user_progress WHERE user_id = a) = 'UTC', 'set_my_timezone changed only the caller''s row');

  -- R7.04 anon (signed out) reads nothing.
  SET LOCAL ROLE anon;
  ok := false; BEGIN PERFORM 1 FROM public.user_progress; EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  RESET ROLE;
  PERFORM pg_temp.check_('R7.04', ok, 'anon cannot read reward tables');
END
$iso$;


-- -----------------------------------------------------------------------------
-- PART 6: a reward failure must never block or undo the workout decision.
-- -----------------------------------------------------------------------------
DO $fail$
DECLARE
  f uuid := '00000000-0000-4000-8000-0000000c0f01';
  v_id uuid; v_status text;
BEGIN
  INSERT INTO auth.users (id) VALUES (f);
  ALTER TABLE public.user_progress ADD CONSTRAINT boom CHECK (total_xp = 0) NOT VALID;  -- makes every XP update fail
  INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
  VALUES (gen_random_uuid(), f, gen_random_uuid(), 10, 30, now() - interval '3 hours', now() - interval '3 hours' + interval '30 seconds')
  RETURNING id INTO v_id;
  SELECT status INTO v_status FROM public.workout_submissions WHERE id = v_id;
  PERFORM pg_temp.check_('R8.01a', v_status = 'accepted', 'reward code failed, yet the workout is still accepted');
  PERFORM pg_temp.check_('R8.01b', pg_temp.rewards(f) = 0 AND NOT EXISTS (SELECT 1 FROM public.mission_progress WHERE user_id = f)
    AND NOT EXISTS (SELECT 1 FROM public.user_achievements WHERE user_id = f) AND pg_temp.xp(f) = 0,
    'the failed reward left no partial state (rolled back as a unit)');
  ALTER TABLE public.user_progress DROP CONSTRAINT boom;
  PERFORM pg_temp.check_('R8.02', public.backfill_standard_rewards(f) = 1 AND pg_temp.rewards(f) = 1 AND pg_temp.xp_ok(f) AND pg_temp.xp(f) >= 90,
    'after the fault is gone, backfill grants the workout once');
END
$fail$;


DO $done$
BEGIN
  RAISE NOTICE 'ALL STAGE C CHECKS PASSED';
END
$done$;

ROLLBACK;
