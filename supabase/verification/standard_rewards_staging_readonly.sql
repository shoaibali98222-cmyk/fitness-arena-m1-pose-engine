-- =============================================================================
-- Fitness Arena Stage C: READ-ONLY verification for the STAGING project.
--
--   TARGET PROJECT : plecvvlwqvduzvwzigym  (Staging)            <-- the SQL Editor header must show this reference
--   NEVER RUN ON   : tdekxvvexuocbtjuxydz  (Production)
--
-- This is ONE SELECT statement. It contains no INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, GRANT, REVOKE, SET,
-- BEGIN or COMMIT, so it cannot change anything, cannot enable rewards, takes no table locks beyond a normal read,
-- and needs no cleanup. It reads only system catalogs and a few counts. (query_to_xml() below executes only the
-- SELECT strings written in this file.)
--
-- HOW TO USE: Supabase Dashboard -> project plecvvlwqvduzvwzigym -> SQL Editor -> New query -> paste this whole file
-- -> Run. Read the results grid: every row must say PASS (INFO rows are for your records), and the last row must be
-- "ALL STAGING READ-ONLY CHECKS PASSED". If S1.* rows FAIL you are probably in the wrong project: STOP.
--
-- What it proves (structure and safety):  the migration is applied, Stage A is intact, RLS and privileges are right,
-- reward functions are server-only, the trigger is present, the catalog and daily-mission rotation match the app,
-- and the reward switch is OFF with nothing granted.
-- What it does NOT prove: reward BEHAVIOUR (XP, missions, achievements, streaks, time zones, duplicates, isolation,
-- failure isolation). Those need rewards enabled, which this workflow never does; they are verified by the full
-- suite on a throwaway PostgreSQL in GitHub Actions (supabase/verification/standard_rewards_verify.sql).
-- =============================================================================
WITH
tbls AS (SELECT unnest(ARRAY['reward_settings','reward_mission_defs','reward_achievement_defs','user_progress','workout_rewards','mission_progress','user_achievements']) AS t),
fns AS (SELECT sig, to_regprocedure(sig) AS reg FROM unnest(ARRAY['public.apply_standard_rewards(uuid)','public.grant_standard_rewards()','public.backfill_standard_rewards(uuid)','public.reward_day_hash(text)','public.reward_daily_mission_ids(date)','public.set_my_timezone(text, boolean)']) AS sig),
q AS (
  SELECT
    CASE WHEN to_regclass('public.reward_settings') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml('SELECT rewards_enabled::text AS v FROM public.reward_settings', false, true, '')))[1]::text END AS switch,
    CASE WHEN to_regclass('public.reward_settings') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml('SELECT count(*)::text AS v FROM public.reward_settings', false, true, '')))[1]::text END AS switch_rows,
    CASE WHEN to_regclass('public.reward_mission_defs') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml($q$SELECT string_agg(id || ':' || family || ':' || target || ':' || xp_reward || ':' || sort, ',' ORDER BY id COLLATE "C") AS v FROM public.reward_mission_defs$q$, false, true, '')))[1]::text END AS missions,
    CASE WHEN to_regclass('public.reward_achievement_defs') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml($q$SELECT string_agg(id || ':' || metric || ':' || target, ',' ORDER BY id COLLATE "C") AS v FROM public.reward_achievement_defs$q$, false, true, '')))[1]::text END AS achievements,
    CASE WHEN to_regclass('public.workout_rewards') IS NOT NULL AND to_regclass('public.mission_progress') IS NOT NULL
          AND to_regclass('public.user_achievements') IS NOT NULL AND to_regclass('public.user_progress') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml('SELECT ((SELECT count(*) FROM public.workout_rewards) + (SELECT count(*) FROM public.mission_progress) + (SELECT count(*) FROM public.user_achievements) + (SELECT count(*) FROM public.user_progress))::text AS v', false, true, '')))[1]::text END AS granted_rows,
    CASE WHEN to_regprocedure('public.reward_daily_mission_ids(date)') IS NOT NULL AND to_regclass('public.reward_mission_defs') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml($q$SELECT count(*)::text AS v FROM (VALUES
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
         OR (SELECT m.set_id FROM public.reward_daily_mission_ids(e.d::date) m) IS DISTINCT FROM e.st$q$, false, true, '')))[1]::text END AS rotation_mismatches,
    (xpath('/row/v/text()', query_to_xml($q$SELECT count(*)::text AS v FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-0000000%'$q$, false, true, '')))[1]::text AS leftover_fixtures,
    CASE WHEN to_regclass('public.workout_submissions') IS NOT NULL THEN
      (xpath('/row/v/text()', query_to_xml($q$SELECT coalesce(string_agg(status || '=' || n, ', ' ORDER BY status), 'none') AS v FROM (SELECT status, count(*) AS n FROM public.workout_submissions GROUP BY status) s$q$, false, true, '')))[1]::text END AS submissions_by_status
),
checks(sort, id, ok, info, detail) AS (
  -- S1: right project / Stage A prerequisites
  SELECT 10, 'S1.1', to_regclass('public.workout_submissions') IS NOT NULL, false,
         'public.workout_submissions exists (if this fails you are probably not in Staging: stop)'
  UNION ALL SELECT 11, 'S1.2', to_regprocedure('public.validate_workout_submission()') IS NOT NULL
         AND to_regprocedure('public.enforce_submission_decision_rules()') IS NOT NULL, false, 'Stage A validator and decision-guard functions exist'
  UNION ALL SELECT 12, 'S1.3',
         (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.workout_submissions') AND NOT t.tgisinternal AND t.tgenabled = 'O'
            AND t.tgfoid IN (to_regprocedure('public.validate_workout_submission()'), to_regprocedure('public.enforce_submission_decision_rules()'))) >= 2, false,
         'Stage A triggers are attached to workout_submissions and enabled'
  UNION ALL SELECT 13, 'S1.4',
         (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions') = 2, false,
         'workout_submissions still has exactly its 2 original policies'
  -- S2: tables, columns, RLS
  UNION ALL SELECT 20, 'S2.1', (SELECT count(*) FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL) = 7, false, 'all 7 reward tables exist (migration 20261211000100 applied)'
  UNION ALL SELECT 21, 'S2.2', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname IN (SELECT t FROM tbls) AND c.relrowsecurity) = 7, false, 'RLS is enabled on all 7 reward tables'
  UNION ALL SELECT 22, 'S2.3', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_progress'
            AND column_name IN ('user_id','timezone','timezone_set_at','total_xp','total_workouts','total_reps','best_set','current_streak','longest_streak','last_active_day','updated_at')) = 11, false,
         'user_progress has the 11 expected columns'
  -- S3: table privileges
  UNION ALL SELECT 30, 'S3.1', (SELECT count(*) FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL) = 7 AND NOT EXISTS (
            SELECT 1 FROM tbls, unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) p
            WHERE to_regclass('public.' || t) IS NOT NULL AND has_table_privilege(r, to_regclass('public.' || t), p)), false,
         'anon, authenticated and service_role have NO INSERT/UPDATE/DELETE/TRUNCATE on any reward table'
  UNION ALL SELECT 31, 'S3.2', (SELECT count(*) FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL) = 7 AND NOT EXISTS (
            SELECT 1 FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL AND has_table_privilege('anon', to_regclass('public.' || t), 'SELECT')), false,
         'anon (signed out) cannot read any reward table'
  UNION ALL SELECT 32, 'S3.3', (SELECT count(*) FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL) = 7 AND NOT EXISTS (
            SELECT 1 FROM tbls WHERE to_regclass('public.' || t) IS NOT NULL AND NOT has_table_privilege('authenticated', to_regclass('public.' || t), 'SELECT')), false,
         'authenticated can SELECT every reward table (row access is limited by RLS)'
  UNION ALL SELECT 33, 'S3.4', (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN (SELECT t FROM tbls)) = 7
            AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN (SELECT t FROM tbls) AND cmd = 'SELECT' AND roles = '{authenticated}') = 7, false,
         'exactly 7 policies on the reward tables, each SELECT-only and for authenticated only'
  -- S4: functions
  UNION ALL SELECT 40, 'S4.1', (SELECT count(*) FROM fns WHERE reg IS NOT NULL) = 6, false, 'all 6 reward functions exist'
  UNION ALL SELECT 41, 'S4.2', (SELECT count(*) FROM fns WHERE sig = ANY(ARRAY['public.apply_standard_rewards(uuid)','public.grant_standard_rewards()','public.backfill_standard_rewards(uuid)','public.reward_day_hash(text)','public.reward_daily_mission_ids(date)']) AND reg IS NOT NULL) = 5 AND NOT EXISTS (
            SELECT 1 FROM fns, unnest(ARRAY['anon','authenticated','service_role']) r WHERE sig = ANY(ARRAY['public.apply_standard_rewards(uuid)','public.grant_standard_rewards()','public.backfill_standard_rewards(uuid)','public.reward_day_hash(text)','public.reward_daily_mission_ids(date)']) AND reg IS NOT NULL AND has_function_privilege(r, reg, 'EXECUTE'))
            AND NOT EXISTS (SELECT 1 FROM fns, pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                            WHERE sig = ANY(ARRAY['public.apply_standard_rewards(uuid)','public.grant_standard_rewards()','public.backfill_standard_rewards(uuid)','public.reward_day_hash(text)','public.reward_daily_mission_ids(date)']) AND p.oid = fns.reg AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'), false,
         'the 5 internal reward functions are NOT executable by anon, authenticated, service_role or PUBLIC'
  UNION ALL SELECT 42, 'S4.3', to_regprocedure('public.set_my_timezone(text, boolean)') IS NOT NULL
            AND has_function_privilege('authenticated', to_regprocedure('public.set_my_timezone(text, boolean)'), 'EXECUTE')
            AND NOT has_function_privilege('anon', to_regprocedure('public.set_my_timezone(text, boolean)'), 'EXECUTE')
            AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                            WHERE p.oid = to_regprocedure('public.set_my_timezone(text, boolean)') AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'), false,
         'set_my_timezone is executable by authenticated only (not anon, not PUBLIC)'
  UNION ALL SELECT 43, 'S4.4', (SELECT count(*) FROM fns JOIN pg_proc p ON p.oid = fns.reg WHERE p.proconfig @> ARRAY['search_path=""']) = 6, false,
         'every reward function pins an empty search_path'
  UNION ALL SELECT 44, 'S4.5', (SELECT count(*) FROM fns JOIN pg_proc p ON p.oid = fns.reg
            WHERE p.prosecdef AND sig IN ('public.apply_standard_rewards(uuid)','public.grant_standard_rewards()','public.backfill_standard_rewards(uuid)','public.set_my_timezone(text, boolean)')) = 4, false,
         'apply / grant / backfill / set_my_timezone are SECURITY DEFINER'
  UNION ALL SELECT 45, 'S4.6', to_regprocedure('public.apply_standard_rewards(uuid)') IS NOT NULL
            AND position('xp_per_rep constant integer := 5' IN (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.apply_standard_rewards(uuid)'))) > 0, false,
         'the XP rule is 5 XP per rep (matches game/levels.ts)'
  -- S5: trigger
  UNION ALL SELECT 50, 'S5.1', EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.workout_submissions') AND t.tgname = 'workout_submissions_rewards'
            AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgfoid = to_regprocedure('public.grant_standard_rewards()') AND (t.tgtype & 31) = 17), false,
         'reward trigger exists, is enabled, is AFTER UPDATE (row-level) and calls grant_standard_rewards()'
  -- S6: catalog parity with the app
  UNION ALL SELECT 60, 'S6.1', (SELECT missions FROM q) = 'beginner-first-workout:onboarding:1:40:0,beginner-two-days:week_active_days:2:60:0,daily-reps-20:daily_volume:20:60:0,daily-reps-25:daily_volume:25:80:1,daily-reps-30:daily_volume:30:100:2,daily-sessions-2:daily_sessions:2:70:0,daily-set-10:daily_set:10:60:0,daily-set-12:daily_set:12:80:1,daily-set-15:daily_set:15:100:2,weekly-active-3:week_active_days:3:120:1,weekly-active-5:week_active_days:5:180:2,weekly-streak-7:run_streak:7:150:0', false, 'mission catalog equals game/ (12 missions: ids, families, targets, XP)'
  UNION ALL SELECT 61, 'S6.2', (SELECT achievements FROM q) = 'first-workout:total_workouts:1,reps-100:total_reps:100,reps-1000:total_reps:1000,reps-500:total_reps:500,set-20:best_set:20,set-30:best_set:30,set-50:best_set:50,streak-14:longest_streak:14,streak-3:longest_streak:3,streak-30:longest_streak:30,streak-7:longest_streak:7,workouts-10:total_workouts:10,workouts-25:total_workouts:25', false, 'achievement catalog equals game/ (13 achievements)'
  UNION ALL SELECT 62, 'S6.3', (SELECT rotation_mismatches FROM q) = '0', false, 'daily-mission rotation equals game/missions.ts on 58 sample days'
  -- S7: the gate and the data
  UNION ALL SELECT 70, 'S7.1', (SELECT switch_rows FROM q) = '1', false, 'reward_settings holds exactly one row'
  UNION ALL SELECT 71, 'S7.2', (SELECT switch FROM q) = 'false', false, 'REWARD GATE IS CLOSED: rewards_enabled = false'
  UNION ALL SELECT 72, 'S7.3', (SELECT granted_rows FROM q) = '0', false, 'no reward data exists yet (user_progress, workout_rewards, mission_progress, user_achievements are all empty)'
  UNION ALL SELECT 73, 'S7.4', (SELECT leftover_fixtures FROM q) = '0', false, 'no leftover verifier fixture users in auth.users'
  -- INFO: record these before and after, to show existing data was preserved
  UNION ALL SELECT 90, 'I.1', NULL, true, 'workout_submissions by status: ' || coalesce((SELECT submissions_by_status FROM q), 'table missing')
  UNION ALL SELECT 91, 'I.2', NULL, true, 'server time (UTC): ' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
),
results AS (
  SELECT sort, id, CASE WHEN info THEN 'INFO' WHEN coalesce(ok, false) THEN 'PASS' ELSE 'FAIL' END AS status, detail FROM checks
)
SELECT id AS check_id, status, detail FROM (
  SELECT sort, id, status, detail FROM results
  UNION ALL
  SELECT 999, 'RESULT',
         CASE WHEN count(*) FILTER (WHERE status = 'FAIL') = 0 THEN 'PASS' ELSE 'FAIL' END,
         CASE WHEN count(*) FILTER (WHERE status = 'FAIL') = 0
              THEN 'ALL STAGING READ-ONLY CHECKS PASSED (' || count(*) FILTER (WHERE status = 'PASS') || ' checks)'
              ELSE count(*) FILTER (WHERE status = 'FAIL') || ' CHECK(S) FAILED: see the FAIL rows above' END
  FROM results
) r
ORDER BY sort;
