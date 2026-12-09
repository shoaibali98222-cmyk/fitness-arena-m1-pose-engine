BEGIN;
-- =============================================================================
-- Migration: 20261208000300_workout_submissions_client_access.sql
-- Fitness Arena, F5: controlled client access to public.workout_submissions
--
-- STAGING ONLY. Production submissions remain disabled. Do not apply to production.
--
-- Scope
--   - Grants authenticated SELECT (own rows enforced by the existing SELECT policy).
--   - Grants authenticated INSERT on seven approved columns only.
--   - Replaces the audited INSERT policy with one that also requires rejection_reason IS NULL.
--   - Revokes TRUNCATE from anon and authenticated (verified, including PUBLIC and inheritance).
--   - Creates public.submission_rate_counters (RLS on, no policies, no client or service_role privileges).
--   - Creates a per-user fixed-window limiter (TEMPORARY: 20 per one-hour window) applied to every
--     insert, including service_role. No bypass.
--
-- Not in scope (deliberately)
--   - No grant to service_role. No UPDATE or DELETE for any client role.
--   - No timestamp bounds or duration constraints.
--   - No change to REFERENCES or TRIGGER privileges (flagged for separate cleanup).
--   - No permanent helper function in the public schema other than the dedicated
--     submission rate-limiter function created by this migration.
--   - No replacement, drop, or alteration of any object that is not verified by a precondition.
--   - No BEGIN or COMMIT. The migration runner must execute this file as one transaction.
--
-- Normalization (inline, identical wherever used):
--   lower(regexp_replace(coalesce(expr, ''), '\s+', '', 'g'))
--
-- UNVERIFIED ASSUMPTIONS (confirm from the T0 baseline before applying; see the verification file)
--   U1. The rendered text of the audited SELECT qual and INSERT with_check.
--   U2. The proconfig array form for an empty search_path.
--   U3. The migration runner wraps this file in one transaction.
--
-- Rollback and re-application
--   The rollback in the notes at the end is a reference script. After rollback, the tightened
--   INSERT predicate is present, so the precondition for the ORIGINAL predicate refuses to run.
--   This is intentional fail-closed behaviour. Re-application requires a reviewer decision,
--   recorded in the verification file, between (a) restoring the audited original predicate
--   or (b) an explicitly reviewed precondition that accepts the tightened state. The migration
--   does not choose between them.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
DECLARE
  r text;
  c text;
  p record;
  n_select integer := 0;
  n_insert integer := 0;
  n_trigger integer := 0;
  exp_select_qual constant text :=
    lower(regexp_replace('((select auth.uid() AS uid) = user_id)', '\s+', '', 'g'));
  exp_insert_check constant text :=
    lower(regexp_replace('(((select auth.uid() AS uid) = user_id) AND (status = ''pending''::text))', '\s+', '', 'g'));
BEGIN
  IF to_regclass('public.workout_submissions') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.workout_submissions does not exist';
  END IF;
  IF to_regclass('public.submission_rate_counters') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: public.submission_rate_counters exists (already applied, or partial state)';
  END IF;
  IF to_regprocedure('public.enforce_submission_rate_limit()') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: public.enforce_submission_rate_limit() exists (already applied, or partial state)';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.workout_submissions'::regclass) THEN
    RAISE EXCEPTION 'precondition failed: RLS is not enabled on public.workout_submissions';
  END IF;

  SELECT count(*) INTO n_trigger
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.workout_submissions'::regclass
    AND NOT t.tgisinternal
    AND t.tgname = 'workout_submissions_rate_limit';
  IF n_trigger <> 0 THEN
    RAISE EXCEPTION 'precondition failed: a trigger named workout_submissions_rate_limit already exists';
  END IF;

  FOR p IN SELECT * FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions' LOOP
    IF p.permissive IS DISTINCT FROM 'PERMISSIVE' THEN
      RAISE EXCEPTION 'precondition failed: policy "%" is not PERMISSIVE', p.policyname;
    END IF;

    IF p.cmd = 'SELECT' AND p.policyname = 'Users can read own submissions' THEN
      IF p.roles IS DISTINCT FROM '{authenticated}' THEN
        RAISE EXCEPTION 'precondition failed: SELECT policy roles are not {authenticated}';
      END IF;
      IF lower(regexp_replace(coalesce(p.qual, ''), '\s+', '', 'g')) <> exp_select_qual THEN
        RAISE EXCEPTION 'precondition failed: SELECT policy qual differs from audited value (U1)';
      END IF;
      n_select := n_select + 1;

    ELSIF p.cmd = 'INSERT' AND p.policyname = 'Users can submit pending workouts' THEN
      IF p.roles IS DISTINCT FROM '{authenticated}' THEN
        RAISE EXCEPTION 'precondition failed: INSERT policy roles are not {authenticated}';
      END IF;
      IF lower(regexp_replace(coalesce(p.with_check, ''), '\s+', '', 'g')) <> exp_insert_check THEN
        RAISE EXCEPTION 'precondition failed: INSERT policy with_check differs from audited original (U1)';
      END IF;
      n_insert := n_insert + 1;

    ELSE
      RAISE EXCEPTION 'precondition failed: unexpected policy "%" (cmd %)', p.policyname, p.cmd;
    END IF;
  END LOOP;

  IF n_select <> 1 OR n_insert <> 1 THEN
    RAISE EXCEPTION 'precondition failed: expected exactly one SELECT and one INSERT policy (found % and %)',
      n_select, n_insert;
  END IF;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(r, 'public.workout_submissions', 'SELECT')
       OR has_table_privilege(r, 'public.workout_submissions', 'INSERT')
       OR has_table_privilege(r, 'public.workout_submissions', 'UPDATE')
       OR has_table_privilege(r, 'public.workout_submissions', 'DELETE') THEN
      RAISE EXCEPTION 'precondition failed: % already has a row-access table privilege', r;
    END IF;
    FOR c IN
      SELECT a.attname::text
      FROM pg_attribute a
      WHERE a.attrelid = 'public.workout_submissions'::regclass
        AND a.attnum > 0
        AND NOT a.attisdropped
    LOOP
      IF has_column_privilege(r, 'public.workout_submissions', c, 'SELECT')
         OR has_column_privilege(r, 'public.workout_submissions', c, 'INSERT')
         OR has_column_privilege(r, 'public.workout_submissions', c, 'UPDATE') THEN
        RAISE EXCEPTION 'precondition failed: % already has a column privilege on workout_submissions.%', r, c;
      END IF;
    END LOOP;
  END LOOP;
END
$pre$;


-- -----------------------------------------------------------------------------
-- 1. Revoke TRUNCATE from client roles, then verify effective privilege.
-- -----------------------------------------------------------------------------
REVOKE TRUNCATE ON TABLE public.workout_submissions FROM anon, authenticated;

DO $truncate_check$
DECLARE
  r text;
  public_truncate integer;
BEGIN
  SELECT count(*) INTO public_truncate
  FROM pg_class k, aclexplode(k.relacl) a
  WHERE k.oid = 'public.workout_submissions'::regclass
    AND a.grantee = 0
    AND a.privilege_type = 'TRUNCATE';
  IF public_truncate > 0 THEN
    RAISE EXCEPTION 'post-check failed: PUBLIC holds TRUNCATE on workout_submissions; resolve in a separately reviewed change';
  END IF;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(r, 'public.workout_submissions', 'TRUNCATE') THEN
      RAISE EXCEPTION 'post-check failed: % still has TRUNCATE (direct or through role membership)', r;
    END IF;
  END LOOP;
END
$truncate_check$;


-- -----------------------------------------------------------------------------
-- 2. Client read access.
-- -----------------------------------------------------------------------------
GRANT SELECT ON TABLE public.workout_submissions TO authenticated;


-- -----------------------------------------------------------------------------
-- 3. Client insert on approved columns only.
-- -----------------------------------------------------------------------------
GRANT INSERT (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at)
  ON TABLE public.workout_submissions TO authenticated;


-- -----------------------------------------------------------------------------
-- 4. Replace the audited INSERT policy.
-- -----------------------------------------------------------------------------
DROP POLICY "Users can submit pending workouts" ON public.workout_submissions;

CREATE POLICY "Users can submit pending workouts"
ON public.workout_submissions
FOR INSERT
TO authenticated
WITH CHECK (
  (SELECT auth.uid()) = user_id
  AND status = 'pending'
  AND rejection_reason IS NULL
);


-- -----------------------------------------------------------------------------
-- 5. Counter table.
-- -----------------------------------------------------------------------------
CREATE TABLE public.submission_rate_counters (
  user_id      uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  window_count integer     NOT NULL DEFAULT 0 CHECK (window_count >= 0)
);

ALTER TABLE public.submission_rate_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.submission_rate_counters FROM PUBLIC, anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 6. Limiter function and trigger.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.enforce_submission_rate_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  max_per_window constant integer  := 20;             -- TEMPORARY placeholder
  window_len     constant interval := interval '1 hour';
  v_now          timestamptz := now();
  v_window_start timestamptz;
  v_count        integer;
BEGIN
  INSERT INTO public.submission_rate_counters (user_id, window_start, window_count)
  VALUES (NEW.user_id, v_now, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT c.window_start, c.window_count
    INTO v_window_start, v_count
  FROM public.submission_rate_counters AS c
  WHERE c.user_id = NEW.user_id
  FOR UPDATE;

  IF v_now - v_window_start >= window_len THEN
    v_window_start := v_now;
    v_count := 0;
  END IF;

  IF v_count >= max_per_window THEN
    RAISE EXCEPTION 'submission rate limit exceeded' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.submission_rate_counters AS c
  SET window_start = v_window_start,
      window_count = v_count + 1
  WHERE c.user_id = NEW.user_id;

  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.enforce_submission_rate_limit()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER workout_submissions_rate_limit
  BEFORE INSERT ON public.workout_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_submission_rate_limit();


-- -----------------------------------------------------------------------------
-- 7. POST-CHECKS.
-- -----------------------------------------------------------------------------
DO $post$
DECLARE
  r text;
  c text;
  p record;
  n_select integer := 0;
  n_insert integer := 0;
  n_trg integer := 0;
  fn_oid oid;
  fn_row record;
  tbl_owner oid;
  wsub_owner oid;
  trg_row record;
  n_public_acl integer;
  exp_insert_check constant text :=
    lower(regexp_replace('(((select auth.uid() AS uid) = user_id) AND (status = ''pending''::text) AND (rejection_reason IS NULL))', '\s+', '', 'g'));
  exp_select_qual constant text :=
    lower(regexp_replace('((select auth.uid() AS uid) = user_id)', '\s+', '', 'g'));
  approved_cols text[] := ARRAY['user_id','client_session_id','exercise','reps','duration_seconds','started_at','completed_at'];
BEGIN
  FOR p IN SELECT * FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions' LOOP
    IF p.permissive IS DISTINCT FROM 'PERMISSIVE' THEN
      RAISE EXCEPTION 'post-check failed: policy "%" is not PERMISSIVE', p.policyname;
    END IF;
    IF p.roles IS DISTINCT FROM '{authenticated}' THEN
      RAISE EXCEPTION 'post-check failed: policy "%" roles are not {authenticated}', p.policyname;
    END IF;
    IF p.cmd = 'SELECT' AND p.policyname = 'Users can read own submissions' THEN
      IF lower(regexp_replace(coalesce(p.qual, ''), '\s+', '', 'g')) <> exp_select_qual THEN
        RAISE EXCEPTION 'post-check failed: SELECT policy qual drifted from audited predicate (U1, enforced)';
      END IF;
      n_select := n_select + 1;
    ELSIF p.cmd = 'INSERT' AND p.policyname = 'Users can submit pending workouts' THEN
      IF lower(regexp_replace(coalesce(p.with_check, ''), '\s+', '', 'g')) <> exp_insert_check THEN
        RAISE EXCEPTION 'post-check failed: INSERT policy with_check is not the exact expected predicate';
      END IF;
      n_insert := n_insert + 1;
    ELSE
      RAISE EXCEPTION 'post-check failed: unexpected policy "%" (cmd %)', p.policyname, p.cmd;
    END IF;
  END LOOP;
  IF n_select <> 1 OR n_insert <> 1 THEN
    RAISE EXCEPTION 'post-check failed: expected one SELECT and one INSERT policy (found % and %)', n_select, n_insert;
  END IF;

  IF has_table_privilege('anon', 'public.workout_submissions', 'SELECT')
     OR has_table_privilege('anon', 'public.workout_submissions', 'INSERT')
     OR has_table_privilege('anon', 'public.workout_submissions', 'UPDATE')
     OR has_table_privilege('anon', 'public.workout_submissions', 'DELETE')
     OR has_table_privilege('anon', 'public.workout_submissions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'post-check failed: anon has a table privilege on workout_submissions';
  END IF;
  FOR c IN
    SELECT a.attname::text
    FROM pg_attribute a
    WHERE a.attrelid = 'public.workout_submissions'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    IF has_column_privilege('anon', 'public.workout_submissions', c, 'SELECT')
       OR has_column_privilege('anon', 'public.workout_submissions', c, 'INSERT')
       OR has_column_privilege('anon', 'public.workout_submissions', c, 'UPDATE') THEN
      RAISE EXCEPTION 'post-check failed: anon has a column privilege on workout_submissions.%', c;
    END IF;
  END LOOP;

  IF NOT has_table_privilege('authenticated', 'public.workout_submissions', 'SELECT') THEN
    RAISE EXCEPTION 'post-check failed: authenticated lacks SELECT';
  END IF;
  IF has_table_privilege('authenticated', 'public.workout_submissions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.workout_submissions', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.workout_submissions', 'DELETE')
     OR has_table_privilege('authenticated', 'public.workout_submissions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'post-check failed: authenticated has an unexpected table-level write privilege';
  END IF;

  FOR c IN
    SELECT a.attname::text
    FROM pg_attribute a
    WHERE a.attrelid = 'public.workout_submissions'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    IF c = ANY (approved_cols) THEN
      IF NOT has_column_privilege('authenticated', 'public.workout_submissions', c, 'INSERT') THEN
        RAISE EXCEPTION 'post-check failed: authenticated lacks INSERT on approved column %', c;
      END IF;
    ELSE
      IF has_column_privilege('authenticated', 'public.workout_submissions', c, 'INSERT') THEN
        RAISE EXCEPTION 'post-check failed: authenticated can INSERT non-approved column %', c;
      END IF;
    END IF;
    IF has_column_privilege('authenticated', 'public.workout_submissions', c, 'UPDATE') THEN
      RAISE EXCEPTION 'post-check failed: authenticated can UPDATE column %', c;
    END IF;
  END LOOP;

  SELECT count(*) INTO n_public_acl
  FROM pg_class k, aclexplode(k.relacl) a
  WHERE k.oid = 'public.workout_submissions'::regclass AND a.grantee = 0 AND a.privilege_type = 'TRUNCATE';
  IF n_public_acl > 0 THEN
    RAISE EXCEPTION 'post-check failed: PUBLIC holds TRUNCATE on workout_submissions';
  END IF;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(r, 'public.submission_rate_counters', 'SELECT')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'INSERT')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'UPDATE')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'DELETE')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'TRUNCATE')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'REFERENCES')
       OR has_table_privilege(r, 'public.submission_rate_counters', 'TRIGGER') THEN
      RAISE EXCEPTION 'post-check failed: % has a privilege on submission_rate_counters', r;
    END IF;
  END LOOP;

  SELECT count(*) INTO n_public_acl
  FROM pg_class k, aclexplode(k.relacl) a
  WHERE k.oid = 'public.submission_rate_counters'::regclass AND a.grantee = 0;
  IF n_public_acl > 0 THEN
    RAISE EXCEPTION 'post-check failed: PUBLIC has an ACL entry on submission_rate_counters';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.submission_rate_counters'::regclass) THEN
    RAISE EXCEPTION 'post-check failed: RLS is off on submission_rate_counters';
  END IF;
  IF (SELECT c.relforcerowsecurity FROM pg_class c WHERE c.oid = 'public.submission_rate_counters'::regclass) THEN
    RAISE EXCEPTION 'post-check failed: FORCE ROW LEVEL SECURITY is set on submission_rate_counters';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'submission_rate_counters') THEN
    RAISE EXCEPTION 'post-check failed: unexpected policy on submission_rate_counters';
  END IF;

  SELECT c.relowner INTO tbl_owner FROM pg_class c WHERE c.oid = 'public.submission_rate_counters'::regclass;
  SELECT c.relowner INTO wsub_owner FROM pg_class c WHERE c.oid = 'public.workout_submissions'::regclass;
  RAISE NOTICE 'INFO: owner(submission_rate_counters)=% owner(workout_submissions)=%', tbl_owner::regrole, wsub_owner::regrole;

  fn_oid := to_regprocedure('public.enforce_submission_rate_limit()')::oid;
  IF fn_oid IS NULL THEN
    RAISE EXCEPTION 'post-check failed: limiter function does not exist';
  END IF;
  SELECT proc.prosecdef, proc.proowner, proc.proconfig, proc.proacl,
         proc.prorettype::regtype::text AS rettype
    INTO fn_row
  FROM pg_proc AS proc
  WHERE proc.oid = fn_oid;

  IF NOT fn_row.prosecdef THEN
    RAISE EXCEPTION 'post-check failed: limiter function is not SECURITY DEFINER';
  END IF;
  IF fn_row.rettype <> 'trigger' THEN
    RAISE EXCEPTION 'post-check failed: limiter function return type is % (expected trigger)', fn_row.rettype;
  END IF;
  IF fn_row.proowner IS DISTINCT FROM tbl_owner THEN
    RAISE EXCEPTION 'post-check failed: limiter function owner differs from counter table owner';
  END IF;
  RAISE NOTICE 'INFO (U2): limiter proconfig = %', fn_row.proconfig;
  IF fn_row.proconfig IS NULL OR NOT EXISTS (
       SELECT 1 FROM unnest(fn_row.proconfig) AS cfg WHERE cfg = 'search_path=""'
     ) THEN
    RAISE EXCEPTION 'post-check failed: limiter function does not have exact empty search_path (search_path="")';
  END IF;

  IF fn_row.proacl IS NULL THEN
    RAISE EXCEPTION 'post-check failed: limiter function has default (NULL) ACL, which grants EXECUTE to PUBLIC';
  END IF;
  SELECT count(*) INTO n_public_acl
  FROM aclexplode(fn_row.proacl) a
  WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE';
  IF n_public_acl > 0 THEN
    RAISE EXCEPTION 'post-check failed: PUBLIC has EXECUTE on the limiter function (ACL)';
  END IF;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(r, fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check failed: % can EXECUTE the limiter', r;
    END IF;
  END LOOP;

  SELECT count(*) INTO n_trg
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.workout_submissions'::regclass
    AND NOT t.tgisinternal
    AND t.tgname = 'workout_submissions_rate_limit';
  IF n_trg <> 1 THEN
    RAISE EXCEPTION 'post-check failed: expected exactly one limiter trigger, found %', n_trg;
  END IF;

  SELECT t.tgenabled, t.tgfoid, t.tgtype INTO trg_row
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.workout_submissions'::regclass
    AND NOT t.tgisinternal
    AND t.tgname = 'workout_submissions_rate_limit';
  IF trg_row.tgenabled <> 'O' THEN
    RAISE EXCEPTION 'post-check failed: limiter trigger is not enabled (tgenabled=%)', trg_row.tgenabled;
  END IF;
  IF trg_row.tgfoid IS DISTINCT FROM fn_oid THEN
    RAISE EXCEPTION 'post-check failed: limiter trigger is not bound to public.enforce_submission_rate_limit()';
  END IF;
  IF (trg_row.tgtype & 1) = 0 OR (trg_row.tgtype & 2) = 0 OR (trg_row.tgtype & 4) = 0 THEN
    RAISE EXCEPTION 'post-check failed: limiter trigger is not BEFORE INSERT FOR EACH ROW (tgtype=%)', trg_row.tgtype;
  END IF;

  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    RAISE NOTICE 'FLAG for separate security cleanup: % REFERENCES=% TRIGGER=% on workout_submissions (unchanged)',
      r,
      has_table_privilege(r, 'public.workout_submissions', 'REFERENCES'),
      has_table_privilege(r, 'public.workout_submissions', 'TRIGGER');
  END LOOP;
END
$post$;


-- =============================================================================
-- ROLLBACK (REFERENCE ONLY. Do not run as part of the forward migration.)
--
-- Removes: the limiter trigger, the limiter function, the counter table, the column grants
--          for authenticated INSERT, and the table SELECT grant for authenticated.
-- Retains: the TRUNCATE revocation (a security fix, not part of the feature).
-- Retains: the tightened INSERT policy. Restoring the original policy is a reviewer decision.
--
-- Re-application: the forward precondition requires the ORIGINAL INSERT predicate. After this
-- rollback the tightened predicate remains, so re-application is refused by design. Reviewers must
-- choose, and record the choice in a new migration, one of:
--   (a) a rollback that also restores the audited original predicate (reintroduces the weaker policy), or
--   (b) a precondition change that accepts the tightened predicate as a known state.
-- Until one is chosen and reviewed, do not re-apply.
--
-- Draft statements (review against the T0 baseline before any use):
-- DROP TRIGGER workout_submissions_rate_limit ON public.workout_submissions;
-- DROP FUNCTION public.enforce_submission_rate_limit();
-- DROP TABLE public.submission_rate_counters;
-- REVOKE INSERT (user_id, client_session_id, exercise, reps, duration_seconds, started_at, completed_at)
--   ON TABLE public.workout_submissions FROM authenticated;
-- REVOKE SELECT ON TABLE public.workout_submissions FROM authenticated;
-- =============================================================================
COMMIT;