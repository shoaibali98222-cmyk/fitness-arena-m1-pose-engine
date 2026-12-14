BEGIN;
-- =============================================================================
-- Migration: 20261214000100_multiplayer_quick_play_core.sql
-- Fitness Arena Multiplayer, Stage M1: Quick Play server core (Specification v3).
--
-- Casual, UNRATED 1v1 push-up matches. Nothing here reads or writes workout_submissions, the reward tables,
-- reward_settings, the Dashboard or Rankings data. Every result is client-reported: the server only bounds the
-- input (0..120) and the time window. It never proves that repetitions happened.
--
-- Contents
--   1. match_settings      singleton timing constants (one row, protected)
--   2. match_rate_limits   per user and per action fixed-window counters
--   3. matches             match records and lifecycle state
--   4. match_participants  two seat rows per match, write-once results
--   5. match_slots         one row per user: queued OR matched (primary key on user_id)
--   6. triggers            immutability, seat pairing (deferred), slot shape checks
--   7. internal functions  rate limit, create, advance, finalize, view, overdue sweep
--   8. client RPCs         join / leave queue, get match, submit, leave match, list
--   9. privileges and RLS  no client write path anywhere
--
-- Lock classes (Specification v3 section 4): R1 pool advisory lock, R2 user advisory lock, R3 rate counter row,
-- R5 match row. Every client RPC acquires them in that order. Decisions read clock_timestamp() after the last lock.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['match_settings', 'match_rate_limits', 'matches', 'match_participants', 'match_slots'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      RAISE EXCEPTION 'precondition failed: public.% already exists (already applied, or partial state)', t;
    END IF;
  END LOOP;
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.profiles does not exist';
  END IF;
  IF to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: auth.uid() does not exist';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION 'precondition failed: anon and authenticated roles must exist';
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- 1. match_settings: singleton (Specification v3 section 7.1).
-- -----------------------------------------------------------------------------
CREATE TABLE public.match_settings (
  singleton_key        boolean     PRIMARY KEY DEFAULT true CHECK (singleton_key = true),
  countdown_seconds    integer     NOT NULL DEFAULT 5  CHECK (countdown_seconds BETWEEN 3 AND 15),
  match_seconds        integer     NOT NULL DEFAULT 60 CHECK (match_seconds = 60),
  submit_grace_seconds integer     NOT NULL DEFAULT 15 CHECK (submit_grace_seconds BETWEEN 5 AND 30),
  queue_timeout_seconds integer    NOT NULL DEFAULT 60 CHECK (queue_timeout_seconds BETWEEN 30 AND 120),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.match_settings DEFAULT VALUES;

CREATE FUNCTION public.match_settings_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'match_settings is a protected singleton and cannot be deleted' USING ERRCODE = '42501';
  END IF;
  IF NEW.singleton_key IS DISTINCT FROM OLD.singleton_key THEN
    RAISE EXCEPTION 'match_settings singleton key cannot change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER match_settings_guard_del
  BEFORE DELETE ON public.match_settings
  FOR EACH ROW EXECUTE FUNCTION public.match_settings_guard();
CREATE TRIGGER match_settings_guard_upd
  BEFORE UPDATE OF singleton_key ON public.match_settings
  FOR EACH ROW EXECUTE FUNCTION public.match_settings_guard();

-- -----------------------------------------------------------------------------
-- 2. match_rate_limits (Specification v3 section 7.2).
-- -----------------------------------------------------------------------------
CREATE TABLE public.match_rate_limits (
  user_id           uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action            text        NOT NULL CHECK (action IN ('quick_play_join', 'quick_play_leave', 'match_status',
                                                          'match_submit', 'match_leave')),
  window_started_at timestamptz NOT NULL,
  attempts          integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  PRIMARY KEY (user_id, action)
);

-- -----------------------------------------------------------------------------
-- 3. matches (Specification v3 section 7.4).
-- -----------------------------------------------------------------------------
CREATE TABLE public.matches (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  source            text        NOT NULL CHECK (source IN ('quick_play')),
  state             text        NOT NULL CHECK (state IN ('countdown', 'active', 'submitting',
                                                          'decided', 'void', 'cancelled')),
  created_at        timestamptz NOT NULL,
  countdown_seconds integer     NOT NULL CHECK (countdown_seconds BETWEEN 3 AND 15),
  match_seconds     integer     NOT NULL CHECK (match_seconds = 60),
  submit_grace_seconds integer  NOT NULL CHECK (submit_grace_seconds BETWEEN 5 AND 30),
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  submit_deadline   timestamptz NOT NULL,
  end_reason        text        NULL CHECK (end_reason IS NULL OR end_reason IN (
                                  'cancelled_in_countdown', 'forfeit', 'both_submitted',
                                  'single_submission_at_deadline', 'no_submission_at_deadline')),
  winner_seat       smallint    NULL CHECK (winner_seat IS NULL OR winner_seat IN (1, 2)),
  is_draw           boolean     NOT NULL DEFAULT false,
  finalized_at      timestamptz NULL,

  CONSTRAINT matches_starts_formula CHECK (starts_at = created_at + countdown_seconds * interval '1 second'),
  CONSTRAINT matches_ends_formula CHECK (ends_at = starts_at + match_seconds * interval '1 second'),
  CONSTRAINT matches_deadline_formula CHECK (submit_deadline = ends_at + submit_grace_seconds * interval '1 second'),
  CONSTRAINT matches_state_shape CHECK (
       (state IN ('countdown', 'active', 'submitting')
          AND end_reason IS NULL AND finalized_at IS NULL AND winner_seat IS NULL AND is_draw = false)
    OR (state = 'cancelled'
          AND end_reason = 'cancelled_in_countdown' AND finalized_at IS NOT NULL AND winner_seat IS NULL AND is_draw = false)
    OR (state = 'void'
          AND end_reason = 'no_submission_at_deadline' AND finalized_at IS NOT NULL AND winner_seat IS NULL AND is_draw = false)
    OR (state = 'decided'
          AND end_reason IN ('forfeit', 'both_submitted', 'single_submission_at_deadline')
          AND finalized_at IS NOT NULL
          AND ((winner_seat IS NOT NULL AND is_draw = false) OR (winner_seat IS NULL AND is_draw = true)))
  ),
  CONSTRAINT matches_forfeit_has_winner CHECK (end_reason <> 'forfeit' OR winner_seat IS NOT NULL),
  CONSTRAINT matches_single_has_winner CHECK (end_reason <> 'single_submission_at_deadline' OR winner_seat IS NOT NULL)
);
CREATE INDEX matches_state_deadline_idx ON public.matches (state, submit_deadline);

-- -----------------------------------------------------------------------------
-- 4. match_participants (Specification v3 section 7.5).
-- -----------------------------------------------------------------------------
CREATE TABLE public.match_participants (
  match_id     uuid        NOT NULL REFERENCES public.matches(id) ON DELETE RESTRICT,
  seat         smallint    NOT NULL CHECK (seat IN (1, 2)),
  user_id      uuid        NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reps         integer     NULL CHECK (reps IS NULL OR reps BETWEEN 0 AND 120),
  submitted_at timestamptz NULL,
  forfeited    boolean     NOT NULL DEFAULT false,
  left_at      timestamptz NULL,
  PRIMARY KEY (match_id, seat),
  CONSTRAINT participants_unique_user UNIQUE (match_id, user_id),
  CONSTRAINT participants_reps_pair CHECK ((reps IS NULL) = (submitted_at IS NULL)),
  CONSTRAINT participants_forfeit_has_no_reps CHECK (NOT forfeited OR reps IS NULL)
);
CREATE INDEX match_participants_user_idx ON public.match_participants (user_id);

-- -----------------------------------------------------------------------------
-- 5. match_slots (Specification v3 section 7.3): one row per user.
-- -----------------------------------------------------------------------------
CREATE TABLE public.match_slots (
  user_id    uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  kind       text        NOT NULL CHECK (kind IN ('queued', 'matched')),
  queued_at  timestamptz NULL,
  expires_at timestamptz NULL,
  match_id   uuid        NULL REFERENCES public.matches(id) ON DELETE RESTRICT,
  CONSTRAINT slot_shape CHECK (
       (kind = 'queued' AND queued_at IS NOT NULL AND expires_at IS NOT NULL
          AND expires_at > queued_at AND match_id IS NULL)
    OR (kind = 'matched' AND match_id IS NOT NULL AND queued_at IS NULL AND expires_at IS NULL)
  )
);
CREATE INDEX match_slots_queue_order_idx ON public.match_slots (queued_at, user_id) WHERE kind = 'queued';
CREATE INDEX match_slots_match_idx ON public.match_slots (match_id) WHERE kind = 'matched';

-- -----------------------------------------------------------------------------
-- 6. Triggers (Specification v3 sections 7.6 to 7.8).
-- -----------------------------------------------------------------------------

-- matches: history is never deleted.
CREATE FUNCTION public.matches_no_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION 'matches are retained indefinitely and cannot be deleted' USING ERRCODE = '42501';
END
$fn$;
CREATE TRIGGER matches_no_delete
  BEFORE DELETE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.matches_no_delete();

-- matches: terminal rows are immutable; only the allowed transitions may change state; all other columns fixed.
CREATE FUNCTION public.matches_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  v_end_cols text[] := ARRAY['state', 'end_reason', 'winner_seat', 'is_draw', 'finalized_at'];
BEGIN
  IF OLD.state IN ('decided', 'void', 'cancelled') THEN
    RAISE EXCEPTION 'match % is terminal and immutable', OLD.id USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(OLD) - v_end_cols) IS DISTINCT FROM (to_jsonb(NEW) - v_end_cols) THEN
    RAISE EXCEPTION 'match timing and identity columns are immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (
         (OLD.state = 'countdown'  AND NEW.state IN ('active', 'cancelled'))
      OR (OLD.state = 'active'     AND NEW.state IN ('submitting', 'decided'))
      OR (OLD.state = 'submitting' AND NEW.state IN ('decided', 'void'))
    ) THEN
      RAISE EXCEPTION 'illegal match transition % -> %', OLD.state, NEW.state USING ERRCODE = '42501';
    END IF;
  ELSIF (to_jsonb(OLD) - 'state') IS DISTINCT FROM (to_jsonb(NEW) - 'state') THEN
    RAISE EXCEPTION 'result fields may only be set together with a terminal transition' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER matches_guard
  BEFORE UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.matches_guard();

-- matches: when a match becomes terminal, its matched slots are released (defence in depth; finalize also does it).
CREATE FUNCTION public.matches_release_slots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF NEW.state IN ('decided', 'void', 'cancelled') AND OLD.state NOT IN ('decided', 'void', 'cancelled') THEN
    DELETE FROM public.match_slots WHERE match_id = NEW.id AND kind = 'matched';
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER matches_release_slots
  AFTER UPDATE OF state ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.matches_release_slots();

-- matches: exactly two seats exist when the creating transaction commits (deferred, section 7.6).
CREATE FUNCTION public.matches_pairing_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  IF (SELECT count(*) FROM public.match_participants WHERE match_id = NEW.id) <> 2
     OR NOT EXISTS (SELECT 1 FROM public.match_participants WHERE match_id = NEW.id AND seat = 1)
     OR NOT EXISTS (SELECT 1 FROM public.match_participants WHERE match_id = NEW.id AND seat = 2) THEN
    RAISE EXCEPTION 'match % must have exactly two seats (1 and 2) at commit', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER matches_pairing_check
  AFTER INSERT ON public.matches
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.matches_pairing_check();

-- participants: identity fixed, results write-once, forfeit and leave set once.
CREATE FUNCTION public.participants_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_state text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'match participants are retained and cannot be deleted' USING ERRCODE = '42501';
  END IF;
  IF NEW.match_id IS DISTINCT FROM OLD.match_id OR NEW.seat IS DISTINCT FROM OLD.seat THEN
    RAISE EXCEPTION 'participant identity (match, seat) is immutable' USING ERRCODE = '42501';
  END IF;
  -- user_id may only be cleared (account deletion, ON DELETE SET NULL), never reassigned.
  IF NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'participant user cannot be reassigned' USING ERRCODE = '42501';
  END IF;
  IF OLD.reps IS NOT NULL AND NEW.reps IS DISTINCT FROM OLD.reps THEN
    RAISE EXCEPTION 'a submitted result is write-once' USING ERRCODE = '42501';
  END IF;
  IF OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'a submission time is write-once' USING ERRCODE = '42501';
  END IF;
  IF NEW.reps IS NOT NULL AND OLD.reps IS NULL THEN
    SELECT state INTO v_state FROM public.matches WHERE id = NEW.match_id;
    IF v_state NOT IN ('active', 'submitting') THEN
      RAISE EXCEPTION 'results can only be recorded while the match is active or submitting' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF OLD.forfeited AND NOT NEW.forfeited THEN
    RAISE EXCEPTION 'a forfeit cannot be undone' USING ERRCODE = '42501';
  END IF;
  IF OLD.left_at IS NOT NULL AND NEW.left_at IS DISTINCT FROM OLD.left_at THEN
    RAISE EXCEPTION 'leave time is write-once' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER participants_guard_upd
  BEFORE UPDATE ON public.match_participants
  FOR EACH ROW EXECUTE FUNCTION public.participants_guard();
CREATE TRIGGER participants_guard_del
  BEFORE DELETE ON public.match_participants
  FOR EACH ROW EXECUTE FUNCTION public.participants_guard();

-- slots: a matched slot must point at a non-terminal match in which this user has a seat (I3, I4); no updates.
CREATE FUNCTION public.slots_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_state text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'slots are replaced, never updated' USING ERRCODE = '42501';
  END IF;
  IF NEW.kind = 'matched' THEN
    SELECT state INTO v_state FROM public.matches WHERE id = NEW.match_id;
    IF v_state IS NULL OR v_state IN ('decided', 'void', 'cancelled') THEN
      RAISE EXCEPTION 'a matched slot needs a non-terminal match' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.match_participants
                   WHERE match_id = NEW.match_id AND user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'a matched slot needs a participant seat for the same user' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER slots_guard_ins
  BEFORE INSERT ON public.match_slots
  FOR EACH ROW EXECUTE FUNCTION public.slots_guard();
CREATE TRIGGER slots_guard_upd
  BEFORE UPDATE ON public.match_slots
  FOR EACH ROW EXECUTE FUNCTION public.slots_guard();

-- -----------------------------------------------------------------------------
-- 7. Internal functions (Specification v3 section 8). Never granted to clients.
--    Each expects its caller to already hold the locks named in its comment.
-- -----------------------------------------------------------------------------

-- R3 rate counter. Expects R2 (user) held. Reads its own clock AFTER taking the counter row lock, so the returned
-- out_now is a post-lock decision clock. Returns data, never raises for a limit (rejected attempts still commit).
CREATE FUNCTION public.match_consume_rate_limit(p_user_id uuid, p_action text)
RETURNS TABLE (out_allowed boolean, out_retry_after_seconds integer, out_now timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_max    integer;
  v_window interval;
  v_start  timestamptz;
  v_count  integer;
  v_now    timestamptz;
BEGIN
  v_max := CASE p_action
             WHEN 'quick_play_join'  THEN 20
             WHEN 'quick_play_leave' THEN 30
             WHEN 'match_status'     THEN 120
             WHEN 'match_submit'     THEN 20
             WHEN 'match_leave'      THEN 20
           END;
  IF v_max IS NULL THEN
    RAISE EXCEPTION 'unknown rate limit action %', p_action USING ERRCODE = 'P0001';
  END IF;
  v_window := CASE WHEN p_action = 'match_status' THEN interval '60 seconds' ELSE interval '600 seconds' END;

  INSERT INTO public.match_rate_limits (user_id, action, window_started_at, attempts)
  VALUES (p_user_id, p_action, clock_timestamp(), 0)
  ON CONFLICT (user_id, action) DO NOTHING;

  SELECT r.window_started_at, r.attempts INTO v_start, v_count
  FROM public.match_rate_limits AS r
  WHERE r.user_id = p_user_id AND r.action = p_action
  FOR UPDATE;

  v_now := clock_timestamp();
  IF v_now - v_start >= v_window THEN
    v_start := v_now;
    v_count := 0;
  END IF;
  v_count := v_count + 1;

  UPDATE public.match_rate_limits AS r
     SET window_started_at = v_start, attempts = v_count
   WHERE r.user_id = p_user_id AND r.action = p_action;

  out_allowed := v_count <= v_max;
  out_retry_after_seconds := CASE WHEN out_allowed THEN 0
                                  ELSE greatest(1, ceil(extract(epoch FROM (v_start + v_window - v_now)))::integer) END;
  out_now := v_now;
  RETURN NEXT;
END
$fn$;

-- Pairing. Expects R1 (pool) held and R2 held for BOTH seat users. Neither user may hold a matched slot.
CREATE FUNCTION public.match_create(p_source text, p_now timestamptz, p_seat1 uuid, p_seat2 uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  s         public.match_settings%ROWTYPE;
  v_id      uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.match_slots
             WHERE user_id IN (p_seat1, p_seat2) AND kind = 'matched') THEN
    RAISE EXCEPTION 'internal invariant: a user with a live match cannot be paired' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO s FROM public.match_settings;

  INSERT INTO public.matches (source, state, created_at, countdown_seconds, match_seconds, submit_grace_seconds,
                              starts_at, ends_at, submit_deadline)
  VALUES (p_source, 'countdown', p_now, s.countdown_seconds, s.match_seconds, s.submit_grace_seconds,
          p_now + s.countdown_seconds * interval '1 second',
          p_now + s.countdown_seconds * interval '1 second' + s.match_seconds * interval '1 second',
          p_now + s.countdown_seconds * interval '1 second' + s.match_seconds * interval '1 second'
                + s.submit_grace_seconds * interval '1 second')
  RETURNING id INTO v_id;

  INSERT INTO public.match_participants (match_id, seat, user_id) VALUES (v_id, 1, p_seat1), (v_id, 2, p_seat2);

  DELETE FROM public.match_slots WHERE user_id IN (p_seat1, p_seat2) AND kind = 'queued';
  INSERT INTO public.match_slots (user_id, kind, match_id) VALUES (p_seat1, 'matched', v_id), (p_seat2, 'matched', v_id);
  RETURN v_id;
END
$fn$;

-- Terminal transition. Expects R5 (match row) held. Exactly once: a terminal match is never written again.
CREATE FUNCTION public.match_finalize(p_match_id uuid, p_state text, p_end_reason text,
                                      p_winner_seat smallint, p_is_draw boolean, p_now timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_state text;
BEGIN
  SELECT m.state INTO v_state FROM public.matches AS m WHERE m.id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'internal invariant: match % does not exist', p_match_id USING ERRCODE = 'P0001';
  END IF;
  IF v_state IN ('decided', 'void', 'cancelled') THEN
    RETURN false;
  END IF;
  UPDATE public.matches
     SET state = p_state, end_reason = p_end_reason, winner_seat = p_winner_seat,
         is_draw = p_is_draw, finalized_at = p_now
   WHERE id = p_match_id;
  DELETE FROM public.match_slots WHERE match_id = p_match_id AND kind = 'matched';
  RETURN true;
END
$fn$;

-- Time-driven transitions. Expects R5 (match row) held. Applies every due transition in order.
CREATE FUNCTION public.match_advance(p_match_id uuid, p_now timestamptz)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  m        public.matches%ROWTYPE;
  v_r1     integer;
  v_r2     integer;
  i        integer;
BEGIN
  FOR i IN 1..4 LOOP
    SELECT * INTO m FROM public.matches WHERE id = p_match_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'internal invariant: match % does not exist', p_match_id USING ERRCODE = 'P0001';
    END IF;

    IF m.state = 'countdown' AND p_now >= m.starts_at THEN
      UPDATE public.matches SET state = 'active' WHERE id = p_match_id;
    ELSIF m.state = 'active' AND p_now >= m.ends_at THEN
      UPDATE public.matches SET state = 'submitting' WHERE id = p_match_id;
    ELSIF m.state = 'submitting' AND p_now >= m.submit_deadline THEN
      SELECT p.reps INTO v_r1 FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.seat = 1;
      SELECT p.reps INTO v_r2 FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.seat = 2;
      IF v_r1 IS NOT NULL AND v_r2 IS NOT NULL THEN
        PERFORM public.match_finalize(p_match_id, 'decided', 'both_submitted',
          CASE WHEN v_r1 > v_r2 THEN 1 WHEN v_r2 > v_r1 THEN 2 END::smallint, v_r1 = v_r2, p_now);
      ELSIF v_r1 IS NOT NULL THEN
        PERFORM public.match_finalize(p_match_id, 'decided', 'single_submission_at_deadline', 1::smallint, false, p_now);
      ELSIF v_r2 IS NOT NULL THEN
        PERFORM public.match_finalize(p_match_id, 'decided', 'single_submission_at_deadline', 2::smallint, false, p_now);
      ELSE
        PERFORM public.match_finalize(p_match_id, 'void', 'no_submission_at_deadline', NULL, false, p_now);
      END IF;
    ELSE
      EXIT;
    END IF;
  END LOOP;
  RETURN (SELECT state FROM public.matches WHERE id = p_match_id);
END
$fn$;

-- Caller-facing view. Read-only. Opponent reps appear only after the match is terminal.
CREATE FUNCTION public.match_build_view(p_match_id uuid, p_user_id uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  m          public.matches%ROWTYPE;
  me         public.match_participants%ROWTYPE;
  opp        public.match_participants%ROWTYPE;
  v_terminal boolean;
  v_outcome  text;
  v_opp_name text;
BEGIN
  SELECT * INTO m FROM public.matches WHERE id = p_match_id;
  SELECT * INTO me FROM public.match_participants WHERE match_id = p_match_id AND user_id = p_user_id;
  SELECT * INTO opp FROM public.match_participants WHERE match_id = p_match_id AND seat <> me.seat;

  v_terminal := m.state IN ('decided', 'void', 'cancelled');
  SELECT pr.display_name INTO v_opp_name FROM public.profiles AS pr WHERE pr.id = opp.user_id;
  v_opp_name := coalesce(nullif(btrim(v_opp_name), ''), 'Opponent');

  IF v_terminal THEN
    v_outcome := CASE
      WHEN m.state = 'cancelled' THEN 'cancelled'
      WHEN m.state = 'void' THEN 'void'
      WHEN m.is_draw THEN 'draw'
      WHEN m.winner_seat = me.seat THEN 'win'
      ELSE 'loss'
    END;
  END IF;

  RETURN jsonb_build_object(
    'match_id', m.id,
    'state', m.state,
    'seat', me.seat,
    'source', m.source,
    'starts_at', m.starts_at,
    'ends_at', m.ends_at,
    'submit_deadline', m.submit_deadline,
    'server_now', p_now,
    'opponent', jsonb_build_object('display_name', v_opp_name),
    'me', jsonb_build_object('submitted', me.submitted_at IS NOT NULL, 'reps', me.reps,
                             'forfeited', me.forfeited, 'left', me.left_at IS NOT NULL),
    'opponent_submitted', CASE WHEN v_terminal THEN NULL ELSE opp.submitted_at IS NOT NULL END,
    'result', CASE WHEN v_terminal THEN jsonb_build_object(
                 'end_reason', m.end_reason,
                 'outcome', v_outcome,
                 'winner_seat', m.winner_seat,
                 'is_draw', m.is_draw,
                 'opponent_reps', opp.reps)
               ELSE NULL END
  );
END
$fn$;

-- Sweeper (operator or scheduled use only; not granted to clients). Never waits on a locked match.
CREATE FUNCTION public.resolve_overdue_matches(p_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_id  uuid;
  v_n   integer := 0;
BEGIN
  FOR v_id IN
    SELECT m.id FROM public.matches AS m
     WHERE m.state IN ('countdown', 'active', 'submitting')
       AND m.submit_deadline <= clock_timestamp()
     ORDER BY m.id
     LIMIT greatest(p_limit, 0)
     FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.match_advance(v_id, clock_timestamp());
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$fn$;

-- -----------------------------------------------------------------------------
-- 8. Client RPCs (Specification v3 section 9). Each derives the caller from auth.uid(), returns jsonb, and
--    returns business outcomes as data so rate-limit increments commit. Only a missing session raises.
-- -----------------------------------------------------------------------------

CREATE FUNCTION public.join_quick_play()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller    uuid := auth.uid();
  v_candidate uuid;
  v_partner   uuid;
  v_rate      record;
  v_now       timestamptz;
  v_kind      text;
  v_mid       uuid;
  v_exp       timestamptz;
  v_match     uuid;
  v_timeout   integer;
BEGIN
  -- Lock order (Specification v3, section 4), identical to every other flow:
  --   R1 pool  ->  R2 user locks of the caller and candidate, ascending UUID  ->  R3 rate counter
  --   ->  R5 match row (only if the caller already holds a match)  ->  queue-row lock of the candidate.
  -- The candidate's queue row is never locked before both R2 locks are held.
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:pool', 0));                       -- R1

  -- Identification only: a plain read with no row lock and no decision. Queue rows change only under R1 (held), so
  -- the candidate is re-validated under its own lock after R2 and R3 are held.
  SELECT s.user_id INTO v_candidate
    FROM public.match_slots AS s
   WHERE s.kind = 'queued' AND s.user_id <> v_caller AND s.expires_at > clock_timestamp()
   ORDER BY s.queued_at, s.user_id
   LIMIT 1;

  -- R2: both user locks, ascending UUID order (the same order the M2 challenge flows use).
  IF v_candidate IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || least(v_caller, v_candidate)::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || greatest(v_caller, v_candidate)::text, 0));
  END IF;

  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'quick_play_join');             -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds,
                              'server_now', v_rate.out_now);
  END IF;
  v_now := v_rate.out_now;   -- decision clock: read after R1, R2 and R3

  SELECT s.kind, s.match_id INTO v_kind, v_mid FROM public.match_slots AS s WHERE s.user_id = v_caller;
  IF v_kind = 'matched' THEN
    PERFORM 1 FROM public.matches AS m WHERE m.id = v_mid FOR UPDATE;                                 -- R5
    v_now := clock_timestamp();   -- re-read after the match lock
    PERFORM public.match_advance(v_mid, v_now);
    IF EXISTS (SELECT 1 FROM public.match_slots AS s WHERE s.user_id = v_caller AND s.kind = 'matched') THEN
      RETURN jsonb_build_object('status', 'already_in_match',
                                'match', public.match_build_view(v_mid, v_caller, v_now));
    END IF;
  END IF;

  DELETE FROM public.match_slots WHERE kind = 'queued' AND expires_at <= v_now;

  SELECT s.expires_at INTO v_exp FROM public.match_slots AS s WHERE s.user_id = v_caller AND s.kind = 'queued';
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'queued', 'queue_expires_at', v_exp, 'server_now', v_now);
  END IF;

  -- Pair with the candidate only if it is still queued and unexpired at the decision clock. Its queue row is locked
  -- here, after both R2 locks. A candidate that is stale, expired, or locked elsewhere is not paired: the caller
  -- joins the queue instead. The candidate is never replaced by another one, because that would need a user lock
  -- out of the ascending order.
  v_partner := NULL;
  IF v_candidate IS NOT NULL THEN
    SELECT s.user_id INTO v_partner
      FROM public.match_slots AS s
     WHERE s.user_id = v_candidate AND s.kind = 'queued' AND s.expires_at > v_now
     FOR UPDATE SKIP LOCKED;
  END IF;
  IF v_partner IS NOT NULL THEN
    v_match := public.match_create('quick_play', v_now, v_partner, v_caller);
    RETURN jsonb_build_object('status', 'matched', 'match', public.match_build_view(v_match, v_caller, v_now));
  END IF;

  SELECT st.queue_timeout_seconds INTO v_timeout FROM public.match_settings AS st;
  v_exp := v_now + v_timeout * interval '1 second';
  INSERT INTO public.match_slots (user_id, kind, queued_at, expires_at) VALUES (v_caller, 'queued', v_now, v_exp);
  RETURN jsonb_build_object('status', 'queued', 'queue_expires_at', v_exp, 'server_now', v_now);
END
$fn$;

CREATE FUNCTION public.leave_quick_play()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_kind   text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:pool', 0));                     -- R1
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'quick_play_leave');        -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  SELECT s.kind INTO v_kind FROM public.match_slots AS s WHERE s.user_id = v_caller;
  IF v_kind = 'matched' THEN
    RETURN jsonb_build_object('status', 'in_match');
  END IF;
  DELETE FROM public.match_slots WHERE user_id = v_caller AND kind = 'queued';
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'left');
  END IF;
  RETURN jsonb_build_object('status', 'not_queued');
END
$fn$;

CREATE FUNCTION public.get_my_match()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_now    timestamptz;
  v_kind   text;
  v_mid    uuid;
  v_exp    timestamptz;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'match_status');             -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;
  v_now := v_rate.out_now;

  SELECT s.kind, s.match_id INTO v_kind, v_mid FROM public.match_slots AS s WHERE s.user_id = v_caller;
  IF v_kind = 'matched' THEN
    PERFORM 1 FROM public.matches AS m WHERE m.id = v_mid FOR UPDATE;                               -- R5
    v_now := clock_timestamp();
    PERFORM public.match_advance(v_mid, v_now);
    IF EXISTS (SELECT 1 FROM public.match_slots AS s WHERE s.user_id = v_caller AND s.kind = 'matched') THEN
      RETURN jsonb_build_object('status', 'in_match', 'match', public.match_build_view(v_mid, v_caller, v_now));
    END IF;
  END IF;

  SELECT s.expires_at INTO v_exp FROM public.match_slots AS s WHERE s.user_id = v_caller AND s.kind = 'queued';
  IF FOUND THEN
    IF v_exp > v_now THEN
      RETURN jsonb_build_object('status', 'queued', 'queue_expires_at', v_exp, 'server_now', v_now);
    END IF;
    RETURN jsonb_build_object('status', 'queue_expired', 'server_now', v_now);
  END IF;
  RETURN jsonb_build_object('status', 'none', 'server_now', v_now);
END
$fn$;

CREATE FUNCTION public.get_match_by_id(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_now    timestamptz;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'match_status');             -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.user_id = v_caller) THEN
    RETURN jsonb_build_object('status', 'not_participant');
  END IF;

  PERFORM 1 FROM public.matches AS m WHERE m.id = p_match_id FOR UPDATE;                          -- R5
  v_now := clock_timestamp();
  PERFORM public.match_advance(p_match_id, v_now);
  RETURN jsonb_build_object('status', 'ok', 'match', public.match_build_view(p_match_id, v_caller, v_now));
END
$fn$;

CREATE FUNCTION public.submit_match_result(p_match_id uuid, p_reps integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller     uuid := auth.uid();
  v_rate       record;
  v_now        timestamptz;
  v_seat       smallint;
  v_state      text;
  v_my_reps    integer;
  v_my_forfeit boolean;
  v_other_reps integer;
  v_winner     smallint;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_reps IS NULL OR p_reps < 0 OR p_reps > 120 THEN
    RETURN jsonb_build_object('status', 'invalid_reps');   -- before any lock or counter change
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'match_submit');            -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  SELECT p.seat INTO v_seat FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.user_id = v_caller;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_participant');
  END IF;

  PERFORM 1 FROM public.matches AS m WHERE m.id = p_match_id FOR UPDATE;                          -- R5
  v_now := clock_timestamp();
  PERFORM public.match_advance(p_match_id, v_now);

  SELECT m.state INTO v_state FROM public.matches AS m WHERE m.id = p_match_id;
  SELECT p.reps, p.forfeited INTO v_my_reps, v_my_forfeit
    FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.seat = v_seat;

  IF v_state IN ('decided', 'void', 'cancelled') THEN
    IF v_my_forfeit THEN
      RETURN jsonb_build_object('status', 'forfeited', 'match', public.match_build_view(p_match_id, v_caller, v_now));
    ELSIF v_my_reps IS NOT NULL AND v_my_reps = p_reps THEN
      RETURN jsonb_build_object('status', 'recorded', 'match', public.match_build_view(p_match_id, v_caller, v_now));
    ELSIF v_my_reps IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'already_submitted');
    END IF;
    RETURN jsonb_build_object('status', 'too_late');
  END IF;

  IF v_my_forfeit THEN
    RETURN jsonb_build_object('status', 'forfeited');
  END IF;
  IF v_my_reps IS NOT NULL THEN
    IF v_my_reps = p_reps THEN
      RETURN jsonb_build_object('status', 'recorded', 'match', public.match_build_view(p_match_id, v_caller, v_now));
    END IF;
    RETURN jsonb_build_object('status', 'already_submitted');
  END IF;
  IF v_state IN ('countdown', 'active') THEN
    RETURN jsonb_build_object('status', 'too_early');
  END IF;

  -- v_state = 'submitting' and v_now is inside [ends_at, submit_deadline).
  UPDATE public.match_participants SET reps = p_reps, submitted_at = v_now
   WHERE match_id = p_match_id AND seat = v_seat AND reps IS NULL;

  SELECT p.reps INTO v_other_reps FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.seat <> v_seat;
  IF v_other_reps IS NOT NULL THEN
    v_winner := CASE WHEN p_reps > v_other_reps THEN v_seat
                     WHEN v_other_reps > p_reps THEN (3 - v_seat)::smallint END;
    PERFORM public.match_finalize(p_match_id, 'decided', 'both_submitted', v_winner, v_winner IS NULL, v_now);
  END IF;
  RETURN jsonb_build_object('status', 'recorded', 'match', public.match_build_view(p_match_id, v_caller, v_now));
END
$fn$;

CREATE FUNCTION public.leave_match(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller     uuid := auth.uid();
  v_rate       record;
  v_now        timestamptz;
  v_seat       smallint;
  v_state      text;
  v_my_reps    integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'match_leave');             -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  SELECT p.seat INTO v_seat FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.user_id = v_caller;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_participant');
  END IF;

  PERFORM 1 FROM public.matches AS m WHERE m.id = p_match_id FOR UPDATE;                          -- R5
  v_now := clock_timestamp();
  PERFORM public.match_advance(p_match_id, v_now);
  SELECT m.state INTO v_state FROM public.matches AS m WHERE m.id = p_match_id;

  IF v_state IN ('decided', 'void', 'cancelled') THEN
    RETURN jsonb_build_object('status', 'already_finished', 'match', public.match_build_view(p_match_id, v_caller, v_now));
  END IF;

  IF v_state = 'countdown' THEN
    UPDATE public.match_participants SET left_at = v_now
     WHERE match_id = p_match_id AND seat = v_seat AND left_at IS NULL;
    PERFORM public.match_finalize(p_match_id, 'cancelled', 'cancelled_in_countdown', NULL, false, v_now);
    RETURN jsonb_build_object('status', 'cancelled', 'match', public.match_build_view(p_match_id, v_caller, v_now));
  END IF;

  SELECT p.reps INTO v_my_reps FROM public.match_participants AS p WHERE p.match_id = p_match_id AND p.seat = v_seat;
  IF v_my_reps IS NULL THEN
    -- Voluntary leave from active or submitting without a submission: immediate forfeit (Specification v3, decision 11).
    UPDATE public.match_participants SET forfeited = true, left_at = v_now
     WHERE match_id = p_match_id AND seat = v_seat;
    PERFORM public.match_finalize(p_match_id, 'decided', 'forfeit', (3 - v_seat)::smallint, false, v_now);
    RETURN jsonb_build_object('status', 'forfeited', 'match', public.match_build_view(p_match_id, v_caller, v_now));
  END IF;

  -- Already submitted: the score stands; the seat stays reserved until the match is terminal.
  UPDATE public.match_participants SET left_at = v_now
   WHERE match_id = p_match_id AND seat = v_seat AND left_at IS NULL;
  RETURN jsonb_build_object('status', 'left_after_submission',
                            'match', public.match_build_view(p_match_id, v_caller, v_now));
END
$fn$;

CREATE FUNCTION public.list_my_matches(p_limit integer DEFAULT 20, p_before timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_limit  integer;
  v_items  jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0)); -- R2
  SELECT * INTO v_rate FROM public.match_consume_rate_limit(v_caller, 'match_status');             -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  v_limit := greatest(1, least(coalesce(p_limit, 20), 50));
  SELECT coalesce(jsonb_agg(s.item ORDER BY s.created_at DESC), '[]'::jsonb) INTO v_items
  FROM (
    SELECT m.created_at,
           jsonb_build_object(
             'match_id', m.id,
             'state', m.state,
             'source', m.source,
             'seat', p.seat,
             'created_at', m.created_at,
             'submit_deadline', m.submit_deadline,
             'my_reps', p.reps,
             'result', CASE WHEN m.state IN ('decided', 'void', 'cancelled') THEN jsonb_build_object(
                         'end_reason', m.end_reason,
                         'winner_seat', m.winner_seat,
                         'is_draw', m.is_draw,
                         'opponent_reps', (SELECT o.reps FROM public.match_participants AS o
                                            WHERE o.match_id = m.id AND o.seat <> p.seat))
                       ELSE NULL END) AS item
      FROM public.match_participants AS p
      JOIN public.matches AS m ON m.id = p.match_id
     WHERE p.user_id = v_caller
       AND (p_before IS NULL OR m.created_at < p_before)
     ORDER BY m.created_at DESC
     LIMIT v_limit
  ) AS s;
  RETURN jsonb_build_object('status', 'ok', 'matches', v_items, 'server_now', v_rate.out_now);
END
$fn$;

-- -----------------------------------------------------------------------------
-- 9. Privileges and RLS (Specification v3 section 11).
--    The live project grants broad default privileges to anon/authenticated on new objects (cloud default),
--    so every new object is revoked explicitly. Nothing here relies on defaults.
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.match_settings, public.match_rate_limits, public.matches,
                    public.match_participants, public.match_slots
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.matches, public.match_participants, public.match_slots TO authenticated;

ALTER TABLE public.match_settings        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_rate_limits     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_participants    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_slots           ENABLE ROW LEVEL SECURITY;

CREATE POLICY match_slots_select_own ON public.match_slots
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY match_participants_select_own ON public.match_participants
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY matches_select_participant ON public.matches
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.match_participants AS p
     WHERE p.match_id = matches.id AND p.user_id = (SELECT auth.uid())));
-- match_settings and match_rate_limits: no policy and no grant, so no client role can read or write them.

-- Internal functions: owner-only. Client RPCs: authenticated only.
REVOKE ALL ON FUNCTION public.match_settings_guard(), public.matches_no_delete(), public.matches_guard(),
                       public.matches_release_slots(), public.matches_pairing_check(), public.participants_guard(),
                       public.slots_guard()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.match_consume_rate_limit(uuid, text), public.match_create(text, timestamptz, uuid, uuid),
                       public.match_finalize(uuid, text, text, smallint, boolean, timestamptz),
                       public.match_advance(uuid, timestamptz), public.match_build_view(uuid, uuid, timestamptz),
                       public.resolve_overdue_matches(integer)
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.join_quick_play(), public.leave_quick_play(), public.get_my_match(),
                       public.get_match_by_id(uuid), public.submit_match_result(uuid, integer),
                       public.leave_match(uuid), public.list_my_matches(integer, timestamptz)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_quick_play(), public.leave_quick_play(), public.get_my_match(),
                       public.get_match_by_id(uuid), public.submit_match_result(uuid, integer),
                       public.leave_match(uuid), public.list_my_matches(integer, timestamptz)
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.join_quick_play(), public.leave_quick_play(), public.get_my_match(),
                          public.get_match_by_id(uuid), public.submit_match_result(uuid, integer),
                          public.leave_match(uuid), public.list_my_matches(integer, timestamptz)
  TO authenticated;

COMMIT;
