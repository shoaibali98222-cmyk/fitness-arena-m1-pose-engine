BEGIN;
-- =============================================================================
-- Migration: 20261208000400_workout_submission_validation.sql
-- Fitness Arena, Stage A: server-side validation and status decision for
-- public.workout_submissions.
--
-- STAGING ONLY. Do not apply to production without explicit approval.
--
-- What this does
--   1. AFTER INSERT trigger -> SECURITY DEFINER function public.validate_workout_submission().
--      It applies the plausibility rules below and sets the new row to 'accepted' or
--      'rejected' (with a stable reason code) in the same transaction as the insert.
--   2. BEFORE UPDATE trigger -> public.enforce_submission_decision_rules().
--      Defence in depth. It makes the decision final and only the validator can make it:
--        - the workout data columns can never change;
--        - a row can leave 'pending' only once, to 'accepted' or 'rejected';
--        - that change is allowed only when it is made from inside the validator
--          trigger (pg_trigger_depth() >= 2), so a direct UPDATE by any role, even one
--          that is later granted UPDATE by mistake, cannot set a status.
--      DELETE is deliberately NOT guarded: ON DELETE CASCADE from auth.users must keep working.
--   3. A new server-only table public.submission_decision_locks (one row per user). The validator
--      upserts it to serialise decisions for one user. It has RLS on, no policies and no client grants.
--
-- What this does NOT do
--   - It does not change any existing policy, grant, column privilege, table or constraint.
--   - It does not grant anything to any role. Clients still cannot UPDATE or DELETE.
--   - ACCEPTED MEANS "PASSED PLAUSIBILITY CHECKS". It is NOT proof that the push-ups happened:
--     reps and times are reported by the client. Pose estimation stays on the device.
--
-- Plausibility rules (checked in this order, first failure wins; all thresholds are
-- constants at the top of the function and are TEMPORARY until real-camera data exists):
--   duration_too_short          duration_seconds < 2
--   duration_too_long           duration_seconds > 1800            (30 min of active time)
--   elapsed_too_long            completed_at - started_at > 7200 s (2 h wall clock, pauses included)
--   duration_exceeds_elapsed    duration_seconds > elapsed + 5 s   (active time cannot exceed wall time)
--   reps_over_limit             reps > 1000
--   rep_rate_too_high           reps > (duration_seconds + 1) * 2  (more than 2 reps/second sustained;
--                                                                   1 s grace for whole-second rounding)
--   completed_in_future         completed_at > now() + 5 minutes   (clock skew allowance)
--   completed_too_old           completed_at < now() - 72 hours    (allows a delayed retry, not backfilling)
--   overlaps_accepted_workout   the user already has an accepted workout whose time range overlaps
--                               (touching end-to-start is allowed).
--
-- Concurrency (two simultaneous submissions for the same user), taken before the overlap check:
--   a) pg_advisory_xact_lock(user): queues the two validator runs.
--   b) INSERT .. ON CONFLICT DO UPDATE on public.submission_decision_locks:
--      - READ COMMITTED (Supabase's default for the Data API): the second run waits for the first to
--        commit, then its overlap query, which starts later, sees the first run's accepted row.
--      - REPEATABLE READ: the second run cannot see the first run's committed row in its snapshot, so
--        this statement raises 40001 (could not serialize access) instead of accepting. Nothing is
--        accepted in that case, and the client must retry.
--   Neither lock alone is sufficient under REPEATABLE READ. The advisory lock waits but does not
--   refresh the snapshot. The F5 counter-row lock produces a 40001 too, but it is not what makes the
--   overlap rule safe; this migration does not rely on it.
--
-- Note for the client (Stage B): the decision happens AFTER the insert, so the row returned by
-- INSERT ... RETURNING still shows 'pending'. Read the row again to get the final status.
-- Treat SQLSTATE 40001 as retryable. Treat 23505 on client_session_id as "already submitted".
-- Rows that already exist as 'pending' (inserted before this migration) are NOT re-evaluated.
--
-- Rollback (reference only, not part of the forward migration):
--   DROP TRIGGER workout_submissions_validate ON public.workout_submissions;
--   DROP TRIGGER workout_submissions_decision_guard ON public.workout_submissions;
--   DROP FUNCTION public.validate_workout_submission();
--   DROP FUNCTION public.enforce_submission_decision_rules();
--   DROP TABLE public.submission_decision_locks;
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
DECLARE
  rel record;
  r text;
BEGIN
  SELECT c.oid, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner_name
    INTO rel
  FROM pg_class c WHERE c.oid = to_regclass('public.workout_submissions');

  IF rel.oid IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.workout_submissions does not exist';
  END IF;
  IF to_regclass('public.submission_rate_counters') IS NULL
     OR to_regprocedure('public.enforce_submission_rate_limit()') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: F5 (20261208000300) is not applied';
  END IF;
  IF to_regprocedure('public.validate_workout_submission()') IS NOT NULL
     OR to_regprocedure('public.enforce_submission_decision_rules()') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: a Stage A function already exists (already applied, or partial state)';
  END IF;
  IF to_regclass('public.submission_decision_locks') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: public.submission_decision_locks already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = rel.oid AND NOT t.tgisinternal
             AND t.tgname IN ('workout_submissions_validate', 'workout_submissions_decision_guard')) THEN
    RAISE EXCEPTION 'precondition failed: a Stage A trigger already exists';
  END IF;
  IF NOT rel.relrowsecurity THEN
    RAISE EXCEPTION 'precondition failed: RLS is not enabled on public.workout_submissions';
  END IF;
  IF rel.relforcerowsecurity THEN
    -- FORCE RLS would subject the definer's UPDATE to policies, and it would silently update nothing.
    RAISE EXCEPTION 'precondition failed: FORCE ROW LEVEL SECURITY is on; the validator could not update rows';
  END IF;
  IF rel.owner_name <> current_user THEN
    RAISE EXCEPTION 'precondition failed: table owner is %, but the migration runs as %; the definer function would run with the wrong rights',
      rel.owner_name, current_user;
  END IF;

  -- The design assumes clients can never UPDATE or DELETE. Refuse to proceed if that is not true.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions'
             AND cmd NOT IN ('SELECT', 'INSERT')) THEN
    RAISE EXCEPTION 'precondition failed: an UPDATE, DELETE or ALL policy exists on workout_submissions';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(r, 'public.workout_submissions', 'UPDATE')
       OR has_table_privilege(r, 'public.workout_submissions', 'DELETE')
       OR has_any_column_privilege(r, 'public.workout_submissions', 'UPDATE') THEN
      RAISE EXCEPTION 'precondition failed: % holds UPDATE or DELETE on workout_submissions', r;
    END IF;
  END LOOP;
END
$pre$;


-- -----------------------------------------------------------------------------
-- 1a. Per-user decision lock row. Written only by the validator (owner rights).
--     RLS on with no policies and no client grants, so clients can neither see nor touch it.
-- -----------------------------------------------------------------------------
CREATE TABLE public.submission_decision_locks (
  user_id          uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  last_decided_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.submission_decision_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.submission_decision_locks FROM PUBLIC, anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 1. Validator: decides a freshly inserted pending row.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.validate_workout_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  -- TEMPORARY thresholds (see header).
  min_duration_s   constant integer  := 2;
  max_duration_s   constant integer  := 1800;
  max_elapsed_s    constant integer  := 7200;
  elapsed_slack_s  constant integer  := 5;
  max_reps         constant integer  := 1000;
  max_reps_per_s   constant integer  := 2;
  rate_grace_s     constant integer  := 1;
  max_future       constant interval := interval '5 minutes';
  max_age          constant interval := interval '72 hours';

  v_now     timestamptz := now();
  v_elapsed numeric := extract(epoch FROM (NEW.completed_at - NEW.started_at));
  v_reason  text;
BEGIN
  IF NEW.status <> 'pending' THEN
    RETURN NULL;  -- not ours to decide (AFTER trigger: return value is ignored)
  END IF;

  -- (a) Queue decisions per user. Does not depend on the F5 rate-limit trigger's lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:submissions:' || NEW.user_id::text, 0));

  -- (b) Second guard that also works under REPEATABLE READ. If another committed transaction for
  -- this user wrote this row after our snapshot, this statement raises 40001 and nothing is accepted.
  -- Under READ COMMITTED it waits for the other transaction and then proceeds.
  INSERT INTO public.submission_decision_locks AS l (user_id, last_decided_at)
  VALUES (NEW.user_id, now())
  ON CONFLICT (user_id) DO UPDATE SET last_decided_at = now();

  IF    NEW.duration_seconds < min_duration_s                          THEN v_reason := 'duration_too_short';
  ELSIF NEW.duration_seconds > max_duration_s                          THEN v_reason := 'duration_too_long';
  ELSIF v_elapsed > max_elapsed_s                                      THEN v_reason := 'elapsed_too_long';
  ELSIF NEW.duration_seconds > v_elapsed + elapsed_slack_s             THEN v_reason := 'duration_exceeds_elapsed';
  ELSIF NEW.reps > max_reps                                            THEN v_reason := 'reps_over_limit';
  ELSIF NEW.reps > (NEW.duration_seconds + rate_grace_s) * max_reps_per_s THEN v_reason := 'rep_rate_too_high';
  ELSIF NEW.completed_at > v_now + max_future                          THEN v_reason := 'completed_in_future';
  ELSIF NEW.completed_at < v_now - max_age                             THEN v_reason := 'completed_too_old';
  ELSIF EXISTS (
          SELECT 1 FROM public.workout_submissions AS o
          WHERE o.user_id = NEW.user_id
            AND o.id <> NEW.id
            AND o.status = 'accepted'
            AND o.started_at < NEW.completed_at
            AND o.completed_at > NEW.started_at
        )                                                              THEN v_reason := 'overlaps_accepted_workout';
  END IF;

  UPDATE public.workout_submissions AS s
     SET status = CASE WHEN v_reason IS NULL THEN 'accepted' ELSE 'rejected' END,
         rejection_reason = v_reason
   WHERE s.id = NEW.id
     AND s.status = 'pending';

  RETURN NULL;
END
$fn$;

REVOKE ALL ON FUNCTION public.validate_workout_submission()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER workout_submissions_validate
  AFTER INSERT ON public.workout_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_workout_submission();


-- -----------------------------------------------------------------------------
-- 2. Decision guard: the decision is final and only the validator can make it.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.enforce_submission_decision_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF (NEW.id, NEW.user_id, NEW.client_session_id, NEW.exercise, NEW.reps, NEW.duration_seconds,
      NEW.started_at, NEW.completed_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.client_session_id, OLD.exercise, OLD.reps, OLD.duration_seconds,
      OLD.started_at, OLD.completed_at, OLD.created_at) THEN
    RAISE EXCEPTION 'workout submission data is immutable' USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'workout submission decision is final' USING ERRCODE = '42501';
  END IF;

  IF NEW.status NOT IN ('accepted', 'rejected') THEN
    RAISE EXCEPTION 'a pending submission may only become accepted or rejected' USING ERRCODE = '42501';
  END IF;

  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'submission status can only be set by the validation trigger' USING ERRCODE = '42501';
  END IF;

  IF (NEW.status = 'accepted' AND NEW.rejection_reason IS NOT NULL)
     OR (NEW.status = 'rejected' AND coalesce(btrim(NEW.rejection_reason), '') = '') THEN
    RAISE EXCEPTION 'rejection_reason must be set exactly when the status is rejected' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.enforce_submission_decision_rules()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER workout_submissions_decision_guard
  BEFORE UPDATE ON public.workout_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_submission_decision_rules();


-- -----------------------------------------------------------------------------
-- 3. POST-CHECKS.
-- -----------------------------------------------------------------------------
DO $post$
DECLARE
  f record;
  t record;
  r text;
  n integer;
BEGIN
  FOR f IN
    SELECT p.proname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner_name, p.oid
    FROM pg_proc p
    WHERE p.oid IN ('public.validate_workout_submission()'::regprocedure,
                    'public.enforce_submission_decision_rules()'::regprocedure)
  LOOP
    IF f.proname = 'validate_workout_submission' AND NOT f.prosecdef THEN
      RAISE EXCEPTION 'post-check failed: validator is not SECURITY DEFINER';
    END IF;
    IF f.proname = 'enforce_submission_decision_rules' AND f.prosecdef THEN
      RAISE EXCEPTION 'post-check failed: guard must not be SECURITY DEFINER';
    END IF;
    IF f.proconfig IS NULL OR NOT (f.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'post-check failed: % does not have an empty search_path', f.proname;
    END IF;
    IF f.owner_name <> pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'public.workout_submissions'::regclass)) THEN
      RAISE EXCEPTION 'post-check failed: % is not owned by the table owner', f.proname;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(r, f.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: % can EXECUTE %', r, f.proname;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_proc p2, aclexplode(coalesce(p2.proacl, acldefault('f', p2.proowner))) a
               WHERE p2.oid = f.oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check failed: PUBLIC can EXECUTE %', f.proname;
    END IF;
  END LOOP;

  -- tgtype bits: 1 = ROW, 2 = BEFORE, 4 = INSERT, 16 = UPDATE.
  SELECT tg.tgtype, tg.tgenabled INTO t
  FROM pg_trigger tg
  WHERE tg.tgrelid = 'public.workout_submissions'::regclass AND tg.tgname = 'workout_submissions_validate';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post-check failed: validation trigger is missing';
  END IF;
  IF t.tgenabled <> 'O' OR (t.tgtype & 1) = 0 OR (t.tgtype & 2) <> 0 OR (t.tgtype & 4) = 0 OR (t.tgtype & 16) <> 0 THEN
    RAISE EXCEPTION 'post-check failed: validation trigger is not an enabled AFTER INSERT row trigger';
  END IF;

  SELECT tg.tgtype, tg.tgenabled INTO t
  FROM pg_trigger tg
  WHERE tg.tgrelid = 'public.workout_submissions'::regclass AND tg.tgname = 'workout_submissions_decision_guard';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post-check failed: guard trigger is missing';
  END IF;
  IF t.tgenabled <> 'O' OR (t.tgtype & 1) = 0 OR (t.tgtype & 2) = 0 OR (t.tgtype & 16) = 0 OR (t.tgtype & 4) <> 0 THEN
    RAISE EXCEPTION 'post-check failed: guard trigger is not an enabled BEFORE UPDATE row trigger';
  END IF;

  -- Lock table: RLS on, and no client privileges at all.
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.submission_decision_locks'::regclass) THEN
    RAISE EXCEPTION 'post-check failed: RLS is not enabled on submission_decision_locks';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(r, 'public.submission_decision_locks', 'SELECT')
       OR has_table_privilege(r, 'public.submission_decision_locks', 'INSERT')
       OR has_table_privilege(r, 'public.submission_decision_locks', 'UPDATE')
       OR has_table_privilege(r, 'public.submission_decision_locks', 'DELETE') THEN
      RAISE EXCEPTION 'post-check failed: % has a privilege on submission_decision_locks', r;
    END IF;
  END LOOP;

  -- Still exactly the two original policies, and still no client UPDATE or DELETE.
  SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workout_submissions';
  IF n <> 2 THEN
    RAISE EXCEPTION 'post-check failed: expected exactly 2 policies on workout_submissions, found %', n;
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(r, 'public.workout_submissions', 'UPDATE')
       OR has_table_privilege(r, 'public.workout_submissions', 'DELETE')
       OR has_any_column_privilege(r, 'public.workout_submissions', 'UPDATE') THEN
      RAISE EXCEPTION 'post-check failed: % gained UPDATE or DELETE', r;
    END IF;
  END LOOP;
END
$post$;

COMMIT;
