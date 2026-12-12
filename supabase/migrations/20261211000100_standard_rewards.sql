BEGIN;
-- =============================================================================
-- Migration: 20261211000100_standard_rewards.sql
-- Fitness Arena, Stage C: server-side rewards for VALIDATED Standard workouts.
--
-- STAGING ONLY. Do not apply to production without explicit approval.
-- The feature ships SWITCHED OFF: public.reward_settings.rewards_enabled is false, so applying this
-- migration changes nothing for any user until an operator turns the switch on (see "Turning it on").
--
-- Source of truth
--   A workout earns rewards only when its public.workout_submissions row has status = 'accepted'.
--   Stage A (20261208000400) is the ONLY thing that can set that status, once, inside its validator.
--   Beta workouts never reach this database (Beta is local-only), and pending / rejected rows are
--   never selected by the reward code.
--
-- How a reward is granted
--   AFTER UPDATE trigger on workout_submissions, fired only on the pending -> accepted transition,
--   calls public.apply_standard_rewards(submission_id) in the same transaction as the decision.
--   The function reads the submission itself (it trusts nothing passed in), takes a per-user lock,
--   and then, for that one workout:
--     1. inserts one workout_rewards row (PRIMARY KEY submission_id: a workout is rewarded once, ever),
--     2. recomputes the streak from the user's distinct rewarded days,
--     3. updates mission progress and completes missions (XP once per user + mission + period),
--     4. unlocks achievements (once per user + achievement),
--     5. adds the XP to user_progress.total_xp.
--   A failure inside the reward code is logged as a WARNING and rolled back as a unit (sub-transaction),
--   so a reward bug can never block or reject a workout. The workout stays accepted, unrewarded, and
--   public.backfill_standard_rewards() grants it later. Serialization failures (40001) and deadlocks are
--   NOT swallowed: they propagate so the client retries, exactly as in Stage A.
--
-- XP rule (provisional balance, same numbers as game/levels.ts)
--   workout XP = reps * 5. Mission XP = the mission's xp_reward, granted once when it completes.
--   Achievements grant no XP (they have none in the existing catalog). XP is never taken from the client.
--
-- Time zone policy
--   Every account has ONE time zone (public.user_progress.timezone, an IANA name from pg_timezone_names,
--   default 'UTC'). A workout's "activity day" is (started_at AT TIME ZONE that zone)::date, computed by the
--   server when the workout is rewarded and then FROZEN in workout_rewards.activity_day. Changing the zone
--   later never rewrites past days. The weeks used by missions start on Monday of the activity day.
--   The zone is set through public.set_my_timezone(): validated against pg_timezone_names, and an already
--   chosen zone can change at most once every 7 days, so it cannot be used to mint extra streak days.
--   The app calls it with p_only_if_unset = true (detect once, never silently follow the browser later).
--
-- Streaks
--   A streak is a run of consecutive activity days. Several workouts on one day are one day. user_progress
--   stores the run that ends on the latest rewarded day (current_streak), the best run (longest_streak) and
--   last_active_day. Whether the current run is still alive "today" is decided when it is displayed
--   (alive if last_active_day is today or yesterday in the account's zone).
--
-- What this does NOT do
--   - It does not change workout_submissions, its policies, grants, or either Stage A function.
--   - It grants clients SELECT on their own rows only. No client can INSERT / UPDATE / DELETE any reward table.
--   - It does not reward workouts accepted before it was switched on, unless backfill_standard_rewards() is run.
--   - ACCEPTED STILL MEANS "PASSED PLAUSIBILITY CHECKS", not "proved". Rewards inherit that limit.
--
-- Turning it on (staging, after verification):
--   UPDATE public.reward_settings SET rewards_enabled = true, updated_at = now();
--   Optionally grant earlier accepted workouts:  SELECT public.backfill_standard_rewards();
-- Turning it off again stops NEW awards; it does not remove anything already granted.
--
-- Rollback (reference only):
--   DROP TRIGGER workout_submissions_rewards ON public.workout_submissions;
--   DROP FUNCTION public.grant_standard_rewards(); DROP FUNCTION public.backfill_standard_rewards(uuid);
--   DROP FUNCTION public.apply_standard_rewards(uuid); DROP FUNCTION public.set_my_timezone(text, boolean);
--   DROP FUNCTION public.reward_daily_mission_ids(date); DROP FUNCTION public.reward_day_hash(text);
--   DROP TABLE public.user_achievements, public.mission_progress, public.workout_rewards,
--     public.user_progress, public.reward_achievement_defs, public.reward_mission_defs, public.reward_settings;
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
DECLARE
  t text;
BEGIN
  IF to_regclass('public.workout_submissions') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.workout_submissions does not exist';
  END IF;
  IF to_regprocedure('public.validate_workout_submission()') IS NULL
     OR to_regprocedure('public.enforce_submission_decision_rules()') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: Stage A (20261208000400) is not applied';
  END IF;
  FOREACH t IN ARRAY ARRAY['reward_settings', 'reward_mission_defs', 'reward_achievement_defs', 'user_progress',
                           'workout_rewards', 'mission_progress', 'user_achievements'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      RAISE EXCEPTION 'precondition failed: public.% already exists (already applied, or partial state)', t;
    END IF;
  END LOOP;
  IF to_regprocedure('public.apply_standard_rewards(uuid)') IS NOT NULL
     OR to_regprocedure('public.set_my_timezone(text, boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: a reward function already exists';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.workout_submissions'::regclass) <> current_user THEN
    RAISE EXCEPTION 'precondition failed: the table owner is not the migration role; definer functions would run with the wrong rights';
  END IF;
END
$pre$;


-- -----------------------------------------------------------------------------
-- 1. Switch and catalog (reference data, written only by this migration).
-- -----------------------------------------------------------------------------
CREATE TABLE public.reward_settings (
  singleton       boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  rewards_enabled boolean     NOT NULL DEFAULT false,
  ruleset         text        NOT NULL DEFAULT 'standard-v1',
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.reward_settings DEFAULT VALUES;

-- Mirrors game/missions.ts, game/missionTiers.ts. test/rewards-catalog-parity.test.ts fails if they drift.
CREATE TABLE public.reward_mission_defs (
  id        text    PRIMARY KEY,
  family    text    NOT NULL CHECK (family IN ('daily_volume', 'daily_set', 'daily_sessions', 'onboarding', 'week_active_days', 'run_streak')),
  target    integer NOT NULL CHECK (target > 0),
  xp_reward integer NOT NULL CHECK (xp_reward >= 0),
  sort      integer NOT NULL
);

INSERT INTO public.reward_mission_defs (id, family, target, xp_reward, sort) VALUES
  ('daily-reps-20',          'daily_volume',     20,  60, 0),
  ('daily-reps-25',          'daily_volume',     25,  80, 1),
  ('daily-reps-30',          'daily_volume',     30, 100, 2),
  ('daily-set-10',           'daily_set',        10,  60, 0),
  ('daily-set-12',           'daily_set',        12,  80, 1),
  ('daily-set-15',           'daily_set',        15, 100, 2),
  ('daily-sessions-2',       'daily_sessions',    2,  70, 0),
  ('beginner-first-workout', 'onboarding',        1,  40, 0),
  ('beginner-two-days',      'week_active_days',  2,  60, 0),
  ('weekly-active-3',        'week_active_days',  3, 120, 1),
  ('weekly-active-5',        'week_active_days',  5, 180, 2),
  ('weekly-streak-7',        'run_streak',        7, 150, 0);

-- Mirrors game/achievements.ts.
CREATE TABLE public.reward_achievement_defs (
  id     text    PRIMARY KEY,
  metric text    NOT NULL CHECK (metric IN ('total_workouts', 'total_reps', 'best_set', 'longest_streak')),
  target integer NOT NULL CHECK (target > 0)
);

INSERT INTO public.reward_achievement_defs (id, metric, target) VALUES
  ('first-workout', 'total_workouts',   1),
  ('workouts-10',   'total_workouts',  10),
  ('workouts-25',   'total_workouts',  25),
  ('streak-3',      'longest_streak',   3),
  ('streak-7',      'longest_streak',   7),
  ('streak-14',     'longest_streak',  14),
  ('streak-30',     'longest_streak',  30),
  ('reps-100',      'total_reps',     100),
  ('reps-500',      'total_reps',     500),
  ('reps-1000',     'total_reps',    1000),
  ('set-20',        'best_set',        20),
  ('set-30',        'best_set',        30),
  ('set-50',        'best_set',        50);


-- -----------------------------------------------------------------------------
-- 2. Per-user reward state. Written only by the definer functions below.
-- -----------------------------------------------------------------------------
CREATE TABLE public.user_progress (
  user_id          uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  timezone         text        NOT NULL DEFAULT 'UTC',
  timezone_set_at  timestamptz,
  total_xp         integer     NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  total_workouts   integer     NOT NULL DEFAULT 0 CHECK (total_workouts >= 0),
  total_reps       integer     NOT NULL DEFAULT 0 CHECK (total_reps >= 0),
  best_set         integer     NOT NULL DEFAULT 0 CHECK (best_set >= 0),
  current_streak   integer     NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
  longest_streak   integer     NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
  last_active_day  date,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- One row per rewarded workout. The primary key IS the duplicate guard.
CREATE TABLE public.workout_rewards (
  submission_id uuid        PRIMARY KEY REFERENCES public.workout_submissions(id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  activity_day  date        NOT NULL,
  reps          integer     NOT NULL CHECK (reps > 0),
  xp_awarded    integer     NOT NULL CHECK (xp_awarded >= 0),
  ruleset       text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workout_rewards_user_day_idx ON public.workout_rewards (user_id, activity_day);

-- period_key: the day (daily), the Monday of the week (weekly), 'onboarding', or the first day of the streak run.
CREATE TABLE public.mission_progress (
  user_id       uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  mission_id    text        NOT NULL REFERENCES public.reward_mission_defs(id),
  period_key    text        NOT NULL,
  current_value integer     NOT NULL CHECK (current_value >= 0),
  target        integer     NOT NULL CHECK (target > 0),
  xp_reward     integer     NOT NULL CHECK (xp_reward >= 0),
  completed_at  timestamptz,
  PRIMARY KEY (user_id, mission_id, period_key)
);

CREATE TABLE public.user_achievements (
  user_id        uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  achievement_id text        NOT NULL REFERENCES public.reward_achievement_defs(id),
  unlocked_on    date        NOT NULL,
  unlocked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, achievement_id)
);


-- -----------------------------------------------------------------------------
-- 3. RLS and privileges. Clients can only READ their own rows. Nothing can be written by a client role.
-- -----------------------------------------------------------------------------
ALTER TABLE public.reward_settings         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_mission_defs     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_achievement_defs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_progress           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workout_rewards         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mission_progress        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_achievements       ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reward_settings, public.reward_mission_defs, public.reward_achievement_defs,
  public.user_progress, public.workout_rewards, public.mission_progress, public.user_achievements
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.reward_settings, public.reward_mission_defs, public.reward_achievement_defs,
  public.user_progress, public.workout_rewards, public.mission_progress, public.user_achievements
  TO authenticated;

CREATE POLICY "Signed-in users can read the reward switch" ON public.reward_settings
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Signed-in users can read mission definitions" ON public.reward_mission_defs
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Signed-in users can read achievement definitions" ON public.reward_achievement_defs
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Users can read own progress" ON public.user_progress
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can read own workout rewards" ON public.workout_rewards
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can read own mission progress" ON public.mission_progress
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can read own achievements" ON public.user_achievements
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);


-- -----------------------------------------------------------------------------
-- 4. Daily mission rotation. Must equal dailyMissions() in game/missions.ts (FNV-1a over the day text).
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.reward_day_hash(p_text text)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $fn$
DECLARE
  h bigint := 2166136261;
  b bytea  := pg_catalog.convert_to(p_text, 'UTF8');
  i integer;
BEGIN
  FOR i IN 0 .. pg_catalog.length(b) - 1 LOOP
    h := h # pg_catalog.get_byte(b, i)::bigint;
    h := (h * 16777619) & 4294967295;
  END LOOP;
  RETURN h;
END
$fn$;

CREATE FUNCTION public.reward_daily_mission_ids(p_day date)
RETURNS TABLE (volume_id text, set_id text, sessions_id text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
  SELECT
    (SELECT d.id FROM public.reward_mission_defs d WHERE d.family = 'daily_volume'
      ORDER BY d.sort OFFSET (public.reward_day_hash(pg_catalog.to_char(p_day, 'YYYY-MM-DD') || 'v')
        % (SELECT pg_catalog.count(*) FROM public.reward_mission_defs WHERE family = 'daily_volume')) LIMIT 1),
    (SELECT d.id FROM public.reward_mission_defs d WHERE d.family = 'daily_set'
      ORDER BY d.sort OFFSET (public.reward_day_hash(pg_catalog.to_char(p_day, 'YYYY-MM-DD') || 's')
        % (SELECT pg_catalog.count(*) FROM public.reward_mission_defs WHERE family = 'daily_set')) LIMIT 1),
    (SELECT d.id FROM public.reward_mission_defs d WHERE d.family = 'daily_sessions' ORDER BY d.sort LIMIT 1)
$fn$;

REVOKE ALL ON FUNCTION public.reward_day_hash(text), public.reward_daily_mission_ids(date)
  FROM PUBLIC, anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 5. The reward core. Idempotent per submission. Reads the submission itself.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.apply_standard_rewards(p_submission_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  xp_per_rep constant integer := 5;   -- game/levels.ts XP_PER_REP

  v_enabled  boolean;
  v_ruleset  text;
  s          record;
  v_tz       text;
  v_day      date;
  v_week     date;
  v_xp       integer;
  v_bonus    integer := 0;

  v_workouts integer;
  v_reps     bigint;
  v_best     integer;

  v_longest  integer;
  v_current  integer;
  v_last     date;
  v_run_from date;
  v_run_len  integer;

  v_day_reps integer;
  v_day_best integer;
  v_day_n    integer;
  v_week_n   integer;

  v_vol      text;
  v_set      text;
  v_sessions text;
BEGIN
  SELECT rewards_enabled, ruleset INTO v_enabled, v_ruleset FROM public.reward_settings;
  IF NOT coalesce(v_enabled, false) THEN
    RETURN false;
  END IF;

  -- Only a server-accepted Standard push-up counts. Anything else (pending, rejected, unknown id) earns nothing.
  SELECT w.id, w.user_id, w.reps, w.started_at INTO s
  FROM public.workout_submissions w
  WHERE w.id = p_submission_id AND w.status = 'accepted' AND w.exercise = 'push_up';
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Serialise reward processing per user. The progress row is also a row lock that raises 40001 under
  -- REPEATABLE READ if another transaction changed it after our snapshot, instead of computing on stale data.
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:rewards:' || s.user_id::text, 0));
  INSERT INTO public.user_progress AS up (user_id) VALUES (s.user_id)
  ON CONFLICT (user_id) DO UPDATE SET updated_at = now()
  RETURNING up.timezone INTO v_tz;

  v_day  := (s.started_at AT TIME ZONE v_tz)::date;
  v_week := v_day - ((extract(isodow FROM v_day)::integer) - 1);   -- Monday of that week
  v_xp   := s.reps * xp_per_rep;

  -- 1. The duplicate guard: a workout is rewarded once, whatever calls this and however often.
  INSERT INTO public.workout_rewards (submission_id, user_id, activity_day, reps, xp_awarded, ruleset)
  VALUES (s.id, s.user_id, v_day, s.reps, v_xp, v_ruleset)
  ON CONFLICT (submission_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- 2. Aggregates over this user's rewarded workouts only.
  SELECT count(*), coalesce(sum(reps), 0), coalesce(max(reps), 0)
    INTO v_workouts, v_reps, v_best
  FROM public.workout_rewards WHERE user_id = s.user_id;

  -- Streaks: runs of consecutive distinct days. Several workouts on one day count once.
  WITH days AS (SELECT DISTINCT activity_day AS d FROM public.workout_rewards WHERE user_id = s.user_id),
       g    AS (SELECT d, d - (row_number() OVER (ORDER BY d))::integer AS grp FROM days),
       runs AS (SELECT min(d) AS a, max(d) AS b, count(*)::integer AS n FROM g GROUP BY grp)
  SELECT (SELECT max(n) FROM runs),
         (SELECT n FROM runs ORDER BY b DESC LIMIT 1),
         (SELECT max(b) FROM runs),
         (SELECT a FROM runs WHERE v_day BETWEEN a AND b),
         (SELECT n FROM runs WHERE v_day BETWEEN a AND b)
    INTO v_longest, v_current, v_last, v_run_from, v_run_len;

  -- 3. Missions.
  SELECT count(*), coalesce(sum(reps), 0), coalesce(max(reps), 0)
    INTO v_day_n, v_day_reps, v_day_best
  FROM public.workout_rewards WHERE user_id = s.user_id AND activity_day = v_day;

  SELECT count(DISTINCT activity_day) INTO v_week_n
  FROM public.workout_rewards
  WHERE user_id = s.user_id AND activity_day >= v_week AND activity_day < v_week + 7;

  SELECT m.volume_id, m.set_id, m.sessions_id INTO v_vol, v_set, v_sessions
  FROM public.reward_daily_mission_ids(v_day) AS m;

  INSERT INTO public.mission_progress AS mp (user_id, mission_id, period_key, current_value, target, xp_reward)
  SELECT s.user_id, d.id, x.period_key, x.cur, d.target, d.xp_reward
  FROM public.reward_mission_defs d
  JOIN (
    SELECT v_vol AS mission_id, v_day::text AS period_key, v_day_reps AS cur
    UNION ALL SELECT v_set, v_day::text, v_day_best
    UNION ALL SELECT v_sessions, v_day::text, v_day_n
    UNION ALL SELECT d2.id, 'onboarding', v_workouts FROM public.reward_mission_defs d2 WHERE d2.family = 'onboarding'
    UNION ALL SELECT d2.id, v_week::text, v_week_n FROM public.reward_mission_defs d2 WHERE d2.family = 'week_active_days'
    UNION ALL SELECT d2.id, v_run_from::text, v_run_len FROM public.reward_mission_defs d2 WHERE d2.family = 'run_streak'
  ) AS x ON x.mission_id = d.id
  ON CONFLICT (user_id, mission_id, period_key) DO UPDATE SET current_value = EXCLUDED.current_value;

  -- Completion is a one-way flip guarded by "completed_at IS NULL", so each mission period pays out once.
  WITH done AS (
    UPDATE public.mission_progress AS mp
       SET completed_at = now()
     WHERE mp.user_id = s.user_id AND mp.completed_at IS NULL AND mp.current_value >= mp.target
    RETURNING mp.xp_reward
  )
  SELECT coalesce(sum(xp_reward), 0) INTO v_bonus FROM done;

  -- 4. Achievements: once per user and achievement.
  INSERT INTO public.user_achievements (user_id, achievement_id, unlocked_on)
  SELECT s.user_id, a.id, v_day
  FROM public.reward_achievement_defs a
  JOIN (VALUES ('total_workouts', v_workouts::bigint), ('total_reps', v_reps),
               ('best_set', v_best::bigint), ('longest_streak', v_longest::bigint)) AS m(metric, val)
    ON m.metric = a.metric
  WHERE m.val >= a.target
  ON CONFLICT (user_id, achievement_id) DO NOTHING;

  -- 5. State.
  UPDATE public.user_progress
     SET total_xp        = total_xp + v_xp + v_bonus,
         total_workouts  = v_workouts,
         total_reps      = v_reps,
         best_set        = v_best,
         current_streak  = coalesce(v_current, 0),
         longest_streak  = coalesce(v_longest, 0),
         last_active_day = v_last,
         updated_at      = now()
   WHERE user_id = s.user_id;

  RETURN true;
END
$fn$;

-- Trigger wrapper: a reward failure never blocks or reverses the workout decision.
CREATE FUNCTION public.grant_standard_rewards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  BEGIN
    PERFORM public.apply_standard_rewards(NEW.id);
  EXCEPTION
    WHEN serialization_failure OR deadlock_detected THEN
      RAISE;
    WHEN OTHERS THEN
      RAISE WARNING 'standard rewards failed for submission % (SQLSTATE %): %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END
$fn$;

CREATE TRIGGER workout_submissions_rewards
  AFTER UPDATE OF status ON public.workout_submissions
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status = 'accepted')
  EXECUTE FUNCTION public.grant_standard_rewards();

-- Operator tool (SQL editor / psql as the table owner). Idempotent: rewards accepted workouts that have
-- none yet, oldest first. Returns how many workouts were newly rewarded.
CREATE FUNCTION public.backfill_standard_rewards(p_user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  r record;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT w.id FROM public.workout_submissions w
    WHERE w.status = 'accepted' AND (p_user_id IS NULL OR w.user_id = p_user_id)
      AND NOT EXISTS (SELECT 1 FROM public.workout_rewards x WHERE x.submission_id = w.id)
    ORDER BY w.started_at, w.id
  LOOP
    IF public.apply_standard_rewards(r.id) THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION public.apply_standard_rewards(uuid), public.grant_standard_rewards(),
  public.backfill_standard_rewards(uuid) FROM PUBLIC, anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 6. Time zone choice for the signed-in user. The only reward-related write a client can cause.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.set_my_timezone(p_timezone text, p_only_if_unset boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_tz  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_timezone IS NULL OR p_timezone !~ '^[A-Za-z0-9_+/-]{1,64}$'
     OR p_timezone ~ '^(posix|right)/' OR p_timezone = 'Factory'
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_timezone) THEN
    RAISE EXCEPTION 'unknown time zone' USING ERRCODE = '22023';
  END IF;

  -- Serialise with reward processing so a zone change cannot land in the middle of a reward.
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:rewards:' || v_uid::text, 0));

  INSERT INTO public.user_progress AS up (user_id, timezone, timezone_set_at)
  VALUES (v_uid, p_timezone, now())
  ON CONFLICT (user_id) DO UPDATE
     SET timezone = EXCLUDED.timezone, timezone_set_at = now(), updated_at = now()
   WHERE up.timezone_set_at IS NULL
      OR (NOT p_only_if_unset AND up.timezone <> EXCLUDED.timezone AND up.timezone_set_at <= now() - interval '7 days');

  SELECT timezone INTO v_tz FROM public.user_progress WHERE user_id = v_uid;
  RETURN v_tz;
END
$fn$;

REVOKE ALL ON FUNCTION public.set_my_timezone(text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_my_timezone(text, boolean) TO authenticated;


-- -----------------------------------------------------------------------------
-- 7. POST-CHECKS.
-- -----------------------------------------------------------------------------
DO $post$
DECLARE
  t text;
  r text;
  f oid;
BEGIN
  IF (SELECT rewards_enabled FROM public.reward_settings) THEN
    RAISE EXCEPTION 'post-check failed: rewards must ship switched off';
  END IF;

  FOREACH t IN ARRAY ARRAY['reward_settings', 'reward_mission_defs', 'reward_achievement_defs', 'user_progress',
                           'workout_rewards', 'mission_progress', 'user_achievements'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'post-check failed: RLS is off on %', t;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_table_privilege(r, 'public.' || t, 'INSERT') OR has_table_privilege(r, 'public.' || t, 'UPDATE')
         OR has_table_privilege(r, 'public.' || t, 'DELETE') OR has_table_privilege(r, 'public.' || t, 'TRUNCATE') THEN
        RAISE EXCEPTION 'post-check failed: % can write %', r, t;
      END IF;
    END LOOP;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') THEN
      RAISE EXCEPTION 'post-check failed: anon can read %', t;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY['public.apply_standard_rewards(uuid)'::regprocedure::oid,
                           'public.grant_standard_rewards()'::regprocedure::oid,
                           'public.backfill_standard_rewards(uuid)'::regprocedure::oid,
                           'public.reward_day_hash(text)'::regprocedure::oid,
                           'public.reward_daily_mission_ids(date)'::regprocedure::oid] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: % can EXECUTE %', r, f::regprocedure;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check failed: PUBLIC can EXECUTE %', f::regprocedure;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('authenticated', 'public.set_my_timezone(text, boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_my_timezone(text, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check failed: set_my_timezone must be executable by authenticated only';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.workout_submissions'::regclass
                 AND tgname = 'workout_submissions_rewards' AND tgenabled = 'O' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'post-check failed: the reward trigger is missing or disabled';
  END IF;

  -- Stage A and F5 are untouched.
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions') <> 2 THEN
    RAISE EXCEPTION 'post-check failed: workout_submissions policies changed';
  END IF;
END
$post$;

COMMIT;
