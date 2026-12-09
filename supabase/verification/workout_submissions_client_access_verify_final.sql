-- =============================================================================
-- Staging verification: workout_submissions client access (F5)
-- STAGING ONLY. Never run against production. Never place in supabase/migrations/.
--
-- SCOPE: database-level PostgreSQL privileges, RLS policies, and trigger behaviour under simulated
-- role and JWT claims, inside one transaction. This is NOT an end-to-end PostgREST or Supabase
-- client test. A pass does not prove the application works.
--
-- Run: psql -v ON_ERROR_STOP=1 -f workout_submissions_client_access_verify.sql
-- Before running: replace the nine placeholder UUIDs in section A with real staging auth.users ids
-- for accounts that have no workout_submissions rows and no submission_rate_counters rows.
-- The script ends with ROLLBACK. Nothing persists.
--
-- Result: a valid run ends with the line "VERIFICATION PASSED". If psql stops with an error, or the
-- line is absent, the run is invalid. Do not read partial output as a pass.
-- =============================================================================

BEGIN;

CREATE TEMP TABLE fa_verify_state (status text NOT NULL) ON COMMIT DROP;
INSERT INTO fa_verify_state VALUES ('running');

-- -----------------------------------------------------------------------------
-- A. Test users (EDIT before running)
-- -----------------------------------------------------------------------------
SELECT set_config('fa.user_a', '00000000-0000-4000-8000-000000000001', true);
SELECT set_config('fa.user_b', '00000000-0000-4000-8000-000000000002', true);
SELECT set_config('fa.user_c', '00000000-0000-4000-8000-000000000003', true);
SELECT set_config('fa.user_d', '00000000-0000-4000-8000-000000000004', true);
SELECT set_config('fa.user_e', '00000000-0000-4000-8000-000000000005', true);
SELECT set_config('fa.user_f', '00000000-0000-4000-8000-000000000006', true);
SELECT set_config('fa.user_g', '00000000-0000-4000-8000-000000000007', true);
SELECT set_config('fa.user_h', '00000000-0000-4000-8000-000000000008', true);
SELECT set_config('fa.user_k', '00000000-0000-4000-8000-000000000009', true);

-- -----------------------------------------------------------------------------
-- B. Helpers (temporary)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.u(k text) RETURNS uuid
LANGUAGE sql AS $$ SELECT current_setting('fa.user_' || k)::uuid $$;

-- expect(): runs stmt as role_name with the JWT subject set.
--   must_fail = false: stmt must succeed.
--   must_fail = true : stmt must fail. If want_state is given, the ORIGINAL SQLSTATE must equal it.
-- The test's own failures are raised OUTSIDE the exception handler, so they can never be caught and
-- mistaken for an expected denial. Diagnostics are captured before any session reset.
CREATE OR REPLACE FUNCTION pg_temp.expect(
  label text, role_name text, uid uuid, stmt text, must_fail boolean, want_state text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  err_state text := NULL;
  err_msg   text := NULL;
  ok        boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', uid, 'role', role_name)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', role_name);
  BEGIN
    EXECUTE stmt;
    ok := true;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  IF ok AND must_fail THEN
    RAISE EXCEPTION 'TEST FAILED [%]: statement succeeded but must be denied', label;
  END IF;
  IF NOT ok AND NOT must_fail THEN
    RAISE EXCEPTION 'TEST FAILED [%]: expected success, got SQLSTATE % ("%")', label, err_state, err_msg;
  END IF;
  IF NOT ok AND want_state IS NOT NULL AND err_state IS DISTINCT FROM want_state THEN
    RAISE EXCEPTION 'TEST FAILED [%]: expected SQLSTATE %, got SQLSTATE % ("%")', label, want_state, err_state, err_msg;
  END IF;

  IF ok THEN
    RAISE NOTICE 'PASS [%]: succeeded', label;
  ELSE
    RAISE NOTICE 'PASS [%]: denied with SQLSTATE % ("%")', label, err_state, err_msg;
  END IF;
END
$fn$;

-- count_as(): rows visible to role_name under RLS for uid. Failures are reported with the original state.
CREATE OR REPLACE FUNCTION pg_temp.count_as(role_name text, uid uuid, query text) RETURNS bigint
LANGUAGE plpgsql AS $fn$
DECLARE
  n bigint := NULL;
  err_state text := NULL;
  err_msg   text := NULL;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', uid, 'role', role_name)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', role_name);
  BEGIN
    EXECUTE 'SELECT count(*) FROM (' || query || ') q' INTO n;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_msg = MESSAGE_TEXT;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF err_state IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAILED [count_as %]: SQLSTATE % ("%")', role_name, err_state, err_msg;
  END IF;
  RETURN n;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.assert_eq(label text, actual bigint, expected bigint) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'TEST FAILED [%]: expected %, got %', label, expected, actual;
  END IF;
  RAISE NOTICE 'PASS [%]', label;
END
$fn$;

-- Superuser reads for verification only (bypass RLS and grants).
CREATE OR REPLACE FUNCTION pg_temp.rows_of(uid uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM public.workout_submissions WHERE user_id = uid $$;

CREATE OR REPLACE FUNCTION pg_temp.counter_of(uid uuid) RETURNS bigint
LANGUAGE sql AS $$
  SELECT coalesce((SELECT c.window_count FROM public.submission_rate_counters c WHERE c.user_id = uid), 0)::bigint
$$;

-- -----------------------------------------------------------------------------
-- P. PREFLIGHT: nine users exist in auth.users and have no existing data. Aborts if not.
-- -----------------------------------------------------------------------------
DO $p$
DECLARE
  k text;
  uid uuid;
  n bigint;
BEGIN
  FOREACH k IN ARRAY ARRAY['a','b','c','d','e','f','g','h','k'] LOOP
    uid := pg_temp.u(k);
    SELECT count(*) INTO n FROM auth.users WHERE id = uid;
    IF n <> 1 THEN
      RAISE EXCEPTION 'PREFLIGHT FAILED: test user fa.user_% is not in auth.users. Edit section A.', k;
    END IF;
    SELECT count(*) INTO n FROM public.workout_submissions WHERE user_id = uid;
    IF n <> 0 THEN
      RAISE EXCEPTION 'PREFLIGHT FAILED: test user fa.user_% has existing workout_submissions rows. Use a clean account.', k;
    END IF;
    SELECT count(*) INTO n FROM public.submission_rate_counters WHERE user_id = uid;
    IF n <> 0 THEN
      RAISE EXCEPTION 'PREFLIGHT FAILED: test user fa.user_% has an existing submission_rate_counters row. Use a clean account.', k;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS [preflight: nine users exist and are clean]';
END
$p$;

-- -----------------------------------------------------------------------------
-- S0. PREFLIGHT REPORT (never fails): service_role facts for the reviewer
-- -----------------------------------------------------------------------------
DO $s0$
DECLARE p text;
BEGIN
  RAISE NOTICE 'INFO service_role rolbypassrls=%',
    (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role');
  FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
    RAISE NOTICE 'INFO service_role % on workout_submissions: %', p,
      has_table_privilege('service_role', 'public.workout_submissions', p);
  END LOOP;
  IF NOT has_table_privilege('service_role', 'public.workout_submissions', 'INSERT') THEN
    RAISE NOTICE 'INFO service_role has no table INSERT; the S12 trigger-path test will be SKIPPED. Do not satisfy this by widening authenticated.';
  END IF;
END
$s0$;

-- -----------------------------------------------------------------------------
-- S1. POST-MIGRATION CONFIGURATION (effective privileges and exact policy predicates)
-- -----------------------------------------------------------------------------
DO $s1$
DECLARE
  c text;
  p record;
  n_select integer := 0;
  n_insert integer := 0;
  approved text[] := ARRAY['user_id','client_session_id','exercise','reps','duration_seconds','started_at','completed_at'];
  exp_insert constant text :=
    lower(regexp_replace('((SELECT auth.uid() AS uid) = user_id) AND (status = ''pending''::text) AND (rejection_reason IS NULL)', '\s+', '', 'g'));
  exp_select constant text :=
    lower(regexp_replace('((SELECT auth.uid() AS uid) = user_id)', '\s+', '', 'g'));
  n_public integer;
BEGIN
  IF has_table_privilege('anon','public.workout_submissions','TRUNCATE')
     OR has_table_privilege('authenticated','public.workout_submissions','TRUNCATE') THEN
    RAISE EXCEPTION 'TEST FAILED [TRUNCATE]: anon or authenticated still has TRUNCATE';
  END IF;
  SELECT count(*) INTO n_public FROM pg_class k, aclexplode(k.relacl) a
   WHERE k.oid = 'public.workout_submissions'::regclass AND a.grantee = 0 AND a.privilege_type = 'TRUNCATE';
  IF n_public > 0 THEN
    RAISE EXCEPTION 'TEST FAILED [TRUNCATE PUBLIC]: PUBLIC holds TRUNCATE in the table ACL';
  END IF;
  RAISE NOTICE 'PASS [TRUNCATE effective false for anon and authenticated; not held by PUBLIC]';

  IF NOT has_table_privilege('authenticated','public.workout_submissions','SELECT') THEN
    RAISE EXCEPTION 'TEST FAILED [auth SELECT]: authenticated lacks SELECT';
  END IF;
  IF has_table_privilege('authenticated','public.workout_submissions','INSERT')
     OR has_table_privilege('authenticated','public.workout_submissions','UPDATE')
     OR has_table_privilege('authenticated','public.workout_submissions','DELETE') THEN
    RAISE EXCEPTION 'TEST FAILED [auth table writes]: authenticated has table INSERT, UPDATE or DELETE';
  END IF;
  RAISE NOTICE 'PASS [authenticated: table SELECT only]';

  -- Dynamic per-column checks over every existing, non-dropped column (pg_attribute).
  -- Approved columns: authenticated INSERT required. All other columns: no authenticated INSERT.
  -- No column: authenticated UPDATE. anon: no SELECT, INSERT or UPDATE on any column.
  FOR c IN
    SELECT a.attname::text
    FROM pg_attribute a
    WHERE a.attrelid = 'public.workout_submissions'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    IF c = ANY (approved) THEN
      IF NOT has_column_privilege('authenticated','public.workout_submissions',c,'INSERT') THEN
        RAISE EXCEPTION 'TEST FAILED [approved INSERT]: authenticated lacks INSERT on %', c;
      END IF;
    ELSE
      IF has_column_privilege('authenticated','public.workout_submissions',c,'INSERT') THEN
        RAISE EXCEPTION 'TEST FAILED [non-approved INSERT]: authenticated can INSERT %', c;
      END IF;
    END IF;
    IF has_column_privilege('authenticated','public.workout_submissions',c,'UPDATE') THEN
      RAISE EXCEPTION 'TEST FAILED [auth UPDATE]: authenticated can UPDATE %', c;
    END IF;
    IF has_column_privilege('anon','public.workout_submissions',c,'SELECT')
       OR has_column_privilege('anon','public.workout_submissions',c,'INSERT')
       OR has_column_privilege('anon','public.workout_submissions',c,'UPDATE') THEN
      RAISE EXCEPTION 'TEST FAILED [anon columns]: anon has a column privilege on %', c;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS [column privileges: approved INSERT only; no authenticated UPDATE; no anon column access]';

  FOR p IN SELECT * FROM pg_policies WHERE schemaname='public' AND tablename='workout_submissions' LOOP
    IF p.permissive IS DISTINCT FROM 'PERMISSIVE' THEN
      RAISE EXCEPTION 'TEST FAILED [policy permissive]: "%" is not PERMISSIVE', p.policyname;
    END IF;
    IF p.roles IS DISTINCT FROM '{authenticated}' THEN
      RAISE EXCEPTION 'TEST FAILED [policy roles]: "%" roles are %', p.policyname, p.roles;
    END IF;
    IF p.cmd = 'SELECT' AND p.policyname = 'Users can read own submissions' THEN
      IF lower(regexp_replace(coalesce(p.qual,''), '\s+', '', 'g')) <> exp_select THEN
        RAISE EXCEPTION 'TEST FAILED [SELECT predicate]: rendered as %', p.qual;
      END IF;
      n_select := n_select + 1;
    ELSIF p.cmd = 'INSERT' AND p.policyname = 'Users can submit pending workouts' THEN
      IF lower(regexp_replace(coalesce(p.with_check,''), '\s+', '', 'g')) <> exp_insert THEN
        RAISE EXCEPTION 'TEST FAILED [INSERT predicate]: rendered as %', p.with_check;
      END IF;
      n_insert := n_insert + 1;
    ELSE
      RAISE EXCEPTION 'TEST FAILED [policy set]: unexpected % policy "%"', p.cmd, p.policyname;
    END IF;
  END LOOP;
  IF n_select <> 1 OR n_insert <> 1 THEN
    RAISE EXCEPTION 'TEST FAILED [policy count]: expected 1 SELECT and 1 INSERT, found % and %', n_select, n_insert;
  END IF;
  RAISE NOTICE 'PASS [policy set and exact normalized predicates]';
END
$s1$;

-- -----------------------------------------------------------------------------
-- S1b. LIMITER FUNCTION (test-side mirror of the migration post-check)
-- -----------------------------------------------------------------------------
DO $s1b$
DECLARE
  fn record;
  tbl_owner oid;
  n_public integer;
BEGIN
  SELECT p.prosecdef, p.proowner, p.proconfig, p.proacl INTO fn
  FROM pg_proc p WHERE p.oid = to_regprocedure('public.enforce_submission_rate_limit()')::oid;
  IF fn IS NULL THEN
    RAISE EXCEPTION 'TEST FAILED [limiter exists]: function not found';
  END IF;
  IF NOT fn.prosecdef THEN
    RAISE EXCEPTION 'TEST FAILED [limiter secdef]: not SECURITY DEFINER';
  END IF;
  IF fn.proconfig IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(fn.proconfig) AS cfg WHERE cfg = 'search_path=""') THEN
    RAISE EXCEPTION 'TEST FAILED [limiter config]: proconfig does not contain exact search_path=""';
  END IF;
  RAISE NOTICE 'INFO (U2) limiter proconfig = %', fn.proconfig;
  SELECT c.relowner INTO tbl_owner FROM pg_class c WHERE c.oid = 'public.submission_rate_counters'::regclass;
  IF fn.proowner IS DISTINCT FROM tbl_owner THEN
    RAISE EXCEPTION 'TEST FAILED [limiter owner]: function owner differs from counter table owner';
  END IF;
  IF fn.proacl IS NULL THEN
    RAISE EXCEPTION 'TEST FAILED [limiter ACL]: NULL proacl means default EXECUTE to PUBLIC';
  END IF;
  SELECT count(*) INTO n_public FROM aclexplode(fn.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE';
  IF n_public > 0 THEN
    RAISE EXCEPTION 'TEST FAILED [limiter ACL]: PUBLIC has EXECUTE';
  END IF;
  RAISE NOTICE 'PASS [limiter: SECURITY DEFINER, search_path set, owner matches counter table, no PUBLIC EXECUTE]';
END
$s1b$;

-- -----------------------------------------------------------------------------
-- S2. INHERITED AND PUBLIC TRUNCATE DETECTION (test-only; each change is reverted)
-- -----------------------------------------------------------------------------
DO $s2$
BEGIN
  CREATE ROLE fa_test_parent NOLOGIN;
  GRANT TRUNCATE ON public.workout_submissions TO fa_test_parent;
  GRANT fa_test_parent TO authenticated;
  IF NOT has_table_privilege('authenticated','public.workout_submissions','TRUNCATE') THEN
    RAISE EXCEPTION 'TEST FAILED [inherit detect]: inherited TRUNCATE not detected';
  END IF;
  REVOKE fa_test_parent FROM authenticated;
  REVOKE TRUNCATE ON public.workout_submissions FROM fa_test_parent;
  DROP ROLE fa_test_parent;
  IF has_table_privilege('authenticated','public.workout_submissions','TRUNCATE') THEN
    RAISE EXCEPTION 'TEST FAILED [inherit cleanup]: TRUNCATE still effective';
  END IF;
  RAISE NOTICE 'PASS [inherited TRUNCATE detected]';

  GRANT TRUNCATE ON public.workout_submissions TO PUBLIC;
  IF NOT has_table_privilege('anon','public.workout_submissions','TRUNCATE') THEN
    RAISE EXCEPTION 'TEST FAILED [PUBLIC detect]: PUBLIC TRUNCATE not detected for anon';
  END IF;
  REVOKE TRUNCATE ON public.workout_submissions FROM PUBLIC;
  IF has_table_privilege('anon','public.workout_submissions','TRUNCATE') THEN
    RAISE EXCEPTION 'TEST FAILED [PUBLIC cleanup]: TRUNCATE still effective for anon';
  END IF;
  RAISE NOTICE 'PASS [PUBLIC TRUNCATE detected]';
END
$s2$;

-- -----------------------------------------------------------------------------
-- S3. BULK INSERTS (single statements; per-row trigger; limit 20 per window)
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('bulk 100 rows fails', 'authenticated', pg_temp.u('c'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_c')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 100)$q$, true, 'P0001');
SELECT pg_temp.assert_eq('bulk 100: zero persisted', pg_temp.rows_of(pg_temp.u('c')), 0);
SELECT pg_temp.assert_eq('bulk 100: counter not persisted', pg_temp.counter_of(pg_temp.u('c')), 0);

SELECT pg_temp.expect('bulk 25 rows fails', 'authenticated', pg_temp.u('d'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_d')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 25)$q$, true, 'P0001');
SELECT pg_temp.assert_eq('bulk 25: zero persisted', pg_temp.rows_of(pg_temp.u('d')), 0);

SELECT pg_temp.expect('bulk 20 rows succeeds', 'authenticated', pg_temp.u('e'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_e')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 20)$q$, false);
SELECT pg_temp.assert_eq('bulk 20: counter = 20', pg_temp.counter_of(pg_temp.u('e')), 20);
SELECT pg_temp.assert_eq('bulk 20: persisted = 20', pg_temp.rows_of(pg_temp.u('e')), 20);
SELECT pg_temp.expect('row 21 after bulk fails', 'authenticated', pg_temp.u('e'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_e')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, 'P0001');

SELECT pg_temp.expect('G: 5 rows succeeds', 'authenticated', pg_temp.u('g'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_g')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 5)$q$, false);
SELECT pg_temp.expect('G: 30-row statement with 5 prior fails', 'authenticated', pg_temp.u('g'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_g')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 30)$q$, true, 'P0001');
SELECT pg_temp.assert_eq('G: still 5 persisted', pg_temp.rows_of(pg_temp.u('g')), 5);
SELECT pg_temp.assert_eq('G: counter still 5', pg_temp.counter_of(pg_temp.u('g')), 5);

-- -----------------------------------------------------------------------------
-- S4. TWO-STATEMENT BATCH (total 20, then 21st fails)
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('F: first 10 succeed', 'authenticated', pg_temp.u('f'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_f')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 10)$q$, false);
SELECT pg_temp.expect('F: second 10 succeed', 'authenticated', pg_temp.u('f'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_f')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 10)$q$, false);
SELECT pg_temp.assert_eq('F: counter = 20', pg_temp.counter_of(pg_temp.u('f')), 20);
SELECT pg_temp.expect('F: 21st fails', 'authenticated', pg_temp.u('f'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_f')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, 'P0001');

-- -----------------------------------------------------------------------------
-- S5. A FAILED STATEMENT CONSUMES NO QUOTA
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('H: 19 rows succeed', 'authenticated', pg_temp.u('h'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     SELECT current_setting('fa.user_h')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
     FROM generate_series(1, 19)$q$, false);
SELECT pg_temp.expect('H: mixed statement with reps=0 fails', 'authenticated', pg_temp.u('h'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_h')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'),
            (current_setting('fa.user_h')::uuid, gen_random_uuid(), 0,  60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, '23514');
SELECT pg_temp.assert_eq('H: counter still 19', pg_temp.counter_of(pg_temp.u('h')), 19);
SELECT pg_temp.assert_eq('H: persisted still 19', pg_temp.rows_of(pg_temp.u('h')), 19);
SELECT pg_temp.expect('H: 20th succeeds', 'authenticated', pg_temp.u('h'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_h')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  false);
SELECT pg_temp.expect('H: 21st fails', 'authenticated', pg_temp.u('h'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_h')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, 'P0001');

-- -----------------------------------------------------------------------------
-- S6. FORGED USER IDS AND PROTECTED COLUMNS (user A). The valid row is identified by a unique session id.
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('A: user_id = B denied', 'authenticated', pg_temp.u('a'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_b')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, '42501');
SELECT pg_temp.assert_eq('forged attempt: B counter unchanged', pg_temp.counter_of(pg_temp.u('b')), 0);

SELECT pg_temp.expect('A: naming status denied', 'authenticated', pg_temp.u('a'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at, status)
     VALUES (current_setting('fa.user_a')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute', 'accepted')$q$,
  true, '42501');
SELECT pg_temp.expect('A: naming rejection_reason denied', 'authenticated', pg_temp.u('a'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at, rejection_reason)
     VALUES (current_setting('fa.user_a')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute', 'x')$q$,
  true, '42501');
SELECT pg_temp.expect('A: naming id denied', 'authenticated', pg_temp.u('a'),
  $q$INSERT INTO public.workout_submissions (id, user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (gen_random_uuid(), current_setting('fa.user_a')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, '42501');
SELECT pg_temp.expect('A: naming created_at denied', 'authenticated', pg_temp.u('a'),
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at, created_at)
     VALUES (current_setting('fa.user_a')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute', now())$q$,
  true, '42501');

SELECT set_config('fa.s6_session', gen_random_uuid()::text, true);
SELECT pg_temp.expect('A: valid insert succeeds', 'authenticated', pg_temp.u('a'),
  format($q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_a')::uuid, %L::uuid, 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
     current_setting('fa.s6_session')),
  false);
DO $s6$
DECLARE st text; rr text; n integer;
BEGIN
  SELECT count(*) INTO n FROM public.workout_submissions
   WHERE client_session_id = current_setting('fa.s6_session')::uuid;
  IF n <> 1 THEN
    RAISE EXCEPTION 'TEST FAILED [S6 identify]: expected exactly one row for the test session, found %', n;
  END IF;
  SELECT s.status, s.rejection_reason INTO st, rr
  FROM public.workout_submissions s
  WHERE s.client_session_id = current_setting('fa.s6_session')::uuid;
  IF st IS DISTINCT FROM 'pending' OR rr IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAILED [defaults]: status=% rejection_reason=%', st, rr;
  END IF;
  RAISE NOTICE 'PASS [defaults on the identified row: status pending, rejection_reason NULL]';
END
$s6$;

-- -----------------------------------------------------------------------------
-- S7. RLS ISOLATION
-- -----------------------------------------------------------------------------
SELECT pg_temp.assert_eq('A sees own rows',
  pg_temp.count_as('authenticated', pg_temp.u('a'), $q$SELECT * FROM public.workout_submissions$q$),
  pg_temp.rows_of(pg_temp.u('a')));
SELECT pg_temp.assert_eq('B sees zero of A rows',
  pg_temp.count_as('authenticated', pg_temp.u('b'),
    $q$SELECT * FROM public.workout_submissions WHERE user_id = current_setting('fa.user_a')::uuid$q$), 0);
SELECT pg_temp.assert_eq('B sees zero rows in total',
  pg_temp.count_as('authenticated', pg_temp.u('b'), $q$SELECT * FROM public.workout_submissions$q$), 0);

-- -----------------------------------------------------------------------------
-- S8. WRITE AND DESTRUCTIVE RESTRICTIONS (user A)
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('A: UPDATE denied', 'authenticated', pg_temp.u('a'),
  $q$UPDATE public.workout_submissions SET reps = 11 WHERE user_id = current_setting('fa.user_a')::uuid$q$, true, '42501');
SELECT pg_temp.expect('A: DELETE denied', 'authenticated', pg_temp.u('a'),
  $q$DELETE FROM public.workout_submissions WHERE user_id = current_setting('fa.user_a')::uuid$q$, true, '42501');
SELECT pg_temp.expect('A: TRUNCATE denied', 'authenticated', pg_temp.u('a'),
  $q$TRUNCATE public.workout_submissions$q$, true, '42501');

-- -----------------------------------------------------------------------------
-- S9. ANON
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('anon: insert denied', 'anon', NULL,
  $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
     VALUES (current_setting('fa.user_a')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
  true, '42501');
SELECT pg_temp.expect('anon: select denied', 'anon', NULL,
  $q$SELECT 1 FROM public.workout_submissions$q$, true, '42501');

-- -----------------------------------------------------------------------------
-- S10. COUNTER TABLE ACCESS (direct privilege checks only; limiter behaviour is shown by S3 to S5)
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect('auth: read counter denied', 'authenticated', pg_temp.u('a'),
  $q$SELECT 1 FROM public.submission_rate_counters$q$, true, '42501');
SELECT pg_temp.expect('auth: update counter denied', 'authenticated', pg_temp.u('a'),
  $q$UPDATE public.submission_rate_counters SET window_count = 0$q$, true, '42501');
SELECT pg_temp.expect('anon: read counter denied', 'anon', NULL,
  $q$SELECT 1 FROM public.submission_rate_counters$q$, true, '42501');
SELECT pg_temp.expect('service_role: read counter denied (privilege check only)', 'service_role', NULL,
  $q$SELECT 1 FROM public.submission_rate_counters$q$, true, '42501');
DO $s10$
BEGIN
  IF has_function_privilege('anon','public.enforce_submission_rate_limit()','EXECUTE')
     OR has_function_privilege('authenticated','public.enforce_submission_rate_limit()','EXECUTE')
     OR has_function_privilege('service_role','public.enforce_submission_rate_limit()','EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAILED [function EXECUTE]: a client role can execute the limiter';
  END IF;
  RAISE NOTICE 'PASS [limiter not executable by client roles]';
END
$s10$;

-- -----------------------------------------------------------------------------
-- S12. service_role TRIGGER PATH (limited; see the scope statement)
--   PROVES, if it runs: an INSERT under SET ROLE service_role fires the BEFORE INSERT limiter, which
--   updates the counter and enforces the 20-row limit. The trigger runs as its SECURITY DEFINER owner.
--   DOES NOT PROVE: any server endpoint or Edge Function using service_role; that service_role should
--   hold table INSERT (no grant exists; see S0); or the security of any server path.
--   Direct counter denial for service_role (S10) is a privilege check and is not evidence about the
--   trigger's writes. Those are shown by S3 to S5 and by the counter assertions below.
--   SKIPPED when service_role has no table INSERT, since the statement cannot run at all.
-- -----------------------------------------------------------------------------
DO $s12$
BEGIN
  IF NOT has_table_privilege('service_role','public.workout_submissions','INSERT') THEN
    RAISE NOTICE 'SKIPPED [service_role trigger path]: service_role has no table INSERT; not exercised';
    RETURN;
  END IF;
  PERFORM pg_temp.expect('service_role: 20 rows succeed (trigger fires)', 'service_role', pg_temp.u('d'),
    $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
       SELECT current_setting('fa.user_d')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute'
       FROM generate_series(1, 20)$q$, false);
  PERFORM pg_temp.assert_eq('service_role path: counter = 20', pg_temp.counter_of(pg_temp.u('d')), 20);
  PERFORM pg_temp.expect('service_role path: 21st row fails with P0001', 'service_role', pg_temp.u('d'),
    $q$INSERT INTO public.workout_submissions (user_id, client_session_id, reps, duration_seconds, started_at, completed_at)
       VALUES (current_setting('fa.user_d')::uuid, gen_random_uuid(), 10, 60, now() - interval '2 minutes', now() - interval '1 minute')$q$,
    true, 'P0001');
END
$s12$;

-- -----------------------------------------------------------------------------
-- S13. INFORMATIONAL FLAGS (reported, not failed)
-- -----------------------------------------------------------------------------
DO $s13$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    RAISE NOTICE 'FLAG [%]: REFERENCES=% TRIGGER=% (separate security cleanup; unchanged here)', r,
      has_table_privilege(r,'public.workout_submissions','REFERENCES'),
      has_table_privilege(r,'public.workout_submissions','TRIGGER');
  END LOOP;
END
$s13$;

-- -----------------------------------------------------------------------------
-- END. The sentinel is set only if every block above completed. Then roll back.
-- -----------------------------------------------------------------------------
UPDATE fa_verify_state SET status = 'passed';
SELECT CASE WHEN status = 'passed'
            THEN 'VERIFICATION PASSED (all sections ran; rolled back; no data persists)'
            ELSE 'VERIFICATION INCOMPLETE'
       END AS result
FROM fa_verify_state;

ROLLBACK;

-- =============================================================================
-- MANUAL SECTIONS (not executed by this script; run separately, on a disposable branch or staging)
--
-- T0 BASELINE (read-only). Run before the migration, after seeding any failure condition.
-- The output resolves U1 (rendered predicates) and U2 (proconfig). Do not finalise the expected
-- constants until the output has been reviewed. Diff the before and after outputs for atomicity.
--
--   SELECT 'table' AS kind, c.relname AS obj,
--          'owner=' || pg_get_userbyid(c.relowner) || '|rls=' || c.relrowsecurity
--          || '|force=' || c.relforcerowsecurity || '|relacl=' || coalesce(c.relacl::text,'NULL') AS detail
--     FROM pg_class c
--    WHERE c.oid IN ('public.workout_submissions'::regclass, to_regclass('public.submission_rate_counters'))
--   UNION ALL
--   SELECT 'table_acl', c.relname,
--          coalesce(pg_get_userbyid(a.grantor),'?') || '->' || coalesce(a.grantee::text,'PUBLIC')
--          || ':' || a.privilege_type || ':grantable=' || a.is_grantable
--     FROM pg_class c, aclexplode(c.relacl) a
--    WHERE c.oid IN ('public.workout_submissions'::regclass, to_regclass('public.submission_rate_counters'))
--   UNION ALL
--   SELECT 'column_acl', att.attname,
--          coalesce(pg_get_userbyid(a.grantor),'?') || '->' || coalesce(a.grantee::text,'PUBLIC')
--          || ':' || a.privilege_type || ':grantable=' || a.is_grantable
--     FROM pg_attribute att, aclexplode(att.attacl) a
--    WHERE att.attrelid = 'public.workout_submissions'::regclass AND att.attnum > 0 AND NOT att.attisdropped
--   UNION ALL
--   SELECT 'policy', p.policyname,
--          p.tablename || '|cmd=' || p.cmd || '|permissive=' || p.permissive
--          || '|roles=' || array_to_string(p.roles, ',')
--          || '|qual=' || coalesce(p.qual,'NULL') || '|check=' || coalesce(p.with_check,'NULL')
--     FROM pg_policies p
--    WHERE p.schemaname = 'public' AND p.tablename IN ('workout_submissions','submission_rate_counters')
--   UNION ALL
--   SELECT 'trigger', t.tgname,
--          'enabled=' || t.tgenabled || '|fn=' || t.tgfoid::regprocedure::text || '|tgtype=' || t.tgtype
--     FROM pg_trigger t
--    WHERE t.tgrelid = 'public.workout_submissions'::regclass AND NOT t.tgisinternal
--   UNION ALL
--   SELECT 'function', p.proname,
--          'owner=' || pg_get_userbyid(p.proowner) || '|secdef=' || p.prosecdef
--          || '|proconfig=' || coalesce(array_to_string(p.proconfig, ','),'NULL')
--          || '|proacl=' || coalesce(p.proacl::text,'NULL')
--     FROM pg_proc p WHERE p.oid = to_regprocedure('public.enforce_submission_rate_limit()')
--   UNION ALL
--   SELECT 'function_acl', p.proname,
--          coalesce(pg_get_userbyid(a.grantor),'?') || '->' || coalesce(a.grantee::text,'PUBLIC')
--          || ':' || a.privilege_type || ':grantable=' || a.is_grantable
--     FROM pg_proc p, aclexplode(p.proacl) a
--    WHERE p.oid = to_regprocedure('public.enforce_submission_rate_limit()')
--   UNION ALL
--   SELECT 'counter_table_exists', (to_regclass('public.submission_rate_counters') IS NOT NULL)::text, ''
--   ORDER BY 1, 2;
--
-- MIGRATION HISTORY: NOT VERIFIED. Find the table on a disposable branch first:
--   SELECT table_schema, table_name FROM information_schema.tables WHERE table_name ILIKE '%migration%';
-- No history check may be reported until the table is confirmed.
--
-- ATOMICITY (disposable branch). For each case: seed the condition, take the T0 baseline, run the
-- migration (expect the named precondition or post-check to abort), take the after snapshot, diff.
-- The diff must be empty. Cases:
--   (a) GRANT SELECT ON public.workout_submissions TO authenticated;      -> precondition aborts
--   (b) tmp role with SELECT, granted to authenticated                    -> precondition aborts
--   (c) GRANT INSERT (reps) ON public.workout_submissions TO anon;        -> precondition aborts
--   (d) GRANT TRUNCATE ON public.workout_submissions TO PUBLIC;           -> post-check aborts
--   (e) Original INSERT policy with an extra OR clause                    -> precondition aborts
--   (f) Pre-existing trigger named workout_submissions_rate_limit         -> precondition aborts
-- Clean up seeded objects after each case, then re-take the baseline to confirm it matches.
--
-- CONCURRENCY (manual, disposable branch or staging, user K only; committed data).
-- Setup: insert 19 rows for K as superuser. Then run 20 concurrent authenticated inserts, one per
-- session. Acceptance per run: rows for K <= 20; counter for K <= 20; under READ COMMITTED exactly one
-- session succeeds and 19 fail with P0001; any other error is recorded as a finding. Repeat 50 times.
-- Credentials: supply the connection string through a secret store or an environment variable set for
-- the session only. Never echo it, print it, or paste it into a file or a shell history.
--
-- REPEATABLE READ (manual, two sessions). Pass criteria: rows for K never exceed 20; counter never
-- exceeds 20; any unsuccessful session fails with 40001 or P0001 only. Record each SQLSTATE.
--
-- APP TEST PLAN (manual; real Supabase client; two staging accounts A and B; not SQL). Covers PostgREST,
-- JWT verification, the client library, and app behaviour. R1: sign in as A and load history without
-- error. R2: once a submission path exists, submit as A and confirm it appears for A and not for B.
-- R3: as B, A's rows are not visible. R4: as A, a REST request to read or change B's row, or to insert
-- with B's user_id, is denied; do not print the token. R5: sign out and confirm the session clears.
-- =============================================================================
