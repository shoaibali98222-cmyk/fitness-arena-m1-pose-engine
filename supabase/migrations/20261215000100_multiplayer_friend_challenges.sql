BEGIN;
-- =============================================================================
-- Migration: 20261215000100_multiplayer_friend_challenges.sql
-- Fitness Arena Multiplayer, Stage M2: handles and friend challenges (Specification v3, sections 14-15).
--
-- Applies only after 20261214000100_multiplayer_quick_play_core.sql. It redefines NO M1 function. The M1 rate function
-- is not extended: M2 actions are counted by the parameterised helper match_rate_check, as section 15 requires.
-- Casual and unrated, like M1. Nothing here touches workout_submissions, rewards, Dashboard or Rankings.
--
-- Open decisions (Specification v3, section 18.2) that this file does NOT implement:
--   * the handle_set rate limit: v3 section 14.3 names the action but gives no figure. No limit is implemented here.
--     set_my_handle therefore omits its counter step. That is a known gap against 14.3 until the figure is approved.
--   * the list_my_challenges counter: v3 section 14.6 lists R3 with no action name. No action is invented.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail closed).
-- -----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.match_challenges') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: public.match_challenges already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'handle') THEN
    RAISE EXCEPTION 'precondition failed: profiles.handle already exists';
  END IF;
  IF to_regclass('public.match_settings') IS NULL OR to_regclass('public.match_slots') IS NULL
     OR to_regclass('public.matches') IS NULL OR to_regclass('public.match_participants') IS NULL
     OR to_regclass('public.match_rate_limits') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: Multiplayer M1 tables are missing; apply 20261214000100 first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'matches_source_check' AND conrelid = 'public.matches'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_rate_limits_action_check'
                    AND conrelid = 'public.match_rate_limits'::regclass) THEN
    RAISE EXCEPTION 'precondition failed: expected M1 check constraints are missing';
  END IF;
  IF to_regprocedure('public.match_create(text,timestamptz,uuid,uuid)') IS NULL
     OR to_regprocedure('public.match_advance(uuid,timestamptz)') IS NULL
     OR to_regprocedure('public.match_build_view(uuid,uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'precondition failed: expected M1 internal functions are missing';
  END IF;
END
$pre$;

-- -----------------------------------------------------------------------------
-- 1. Settings: challenge expiry (singleton row gains one protected column).
-- -----------------------------------------------------------------------------
ALTER TABLE public.match_settings
  ADD COLUMN challenge_expiry_seconds integer NOT NULL DEFAULT 300
    CHECK (challenge_expiry_seconds BETWEEN 60 AND 3600);

-- -----------------------------------------------------------------------------
-- 2. Widen M1 constraints (section 15: constraint changes only, no function redefinition).
-- -----------------------------------------------------------------------------
ALTER TABLE public.matches DROP CONSTRAINT matches_source_check;
ALTER TABLE public.matches ADD CONSTRAINT matches_source_check CHECK (source IN ('quick_play', 'challenge'));

ALTER TABLE public.match_rate_limits DROP CONSTRAINT match_rate_limits_action_check;
ALTER TABLE public.match_rate_limits ADD CONSTRAINT match_rate_limits_action_check CHECK (action IN (
  'quick_play_join', 'quick_play_leave', 'match_status', 'match_submit', 'match_leave',
  'handle_search', 'challenge_send', 'challenge_respond'));

-- -----------------------------------------------------------------------------
-- 3. profiles.handle (section 14.2) and profile privileges (section 14.1).
-- -----------------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN handle text NULL;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_handle_format
  CHECK (handle IS NULL OR handle ~ '^[a-z0-9_]{3,20}$');
ALTER TABLE public.profiles ADD CONSTRAINT profiles_handle_lowercase
  CHECK (handle IS NULL OR handle = lower(handle));
CREATE UNIQUE INDEX profiles_handle_key ON public.profiles (handle);

-- Client roles keep SELECT only. Every write, including UPDATE of handle, must go through a function.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
-- Column-level REFERENCES grants are separate from the table-level revoke above, so revoke them explicitly.
REVOKE REFERENCES (id, display_name, created_at, updated_at) ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;

-- Second layer: a client-role change to handle is refused even if a privilege were ever re-granted.
-- Inside set_my_handle (SECURITY DEFINER, owned by the migration owner) current_user is the owner, so it is allowed.
CREATE FUNCTION public.profiles_handle_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF NEW.handle IS DISTINCT FROM OLD.handle AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'profile handles change only through set_my_handle' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER profiles_handle_guard
  BEFORE UPDATE OF handle ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_handle_guard();
REVOKE ALL ON FUNCTION public.profiles_handle_guard() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. match_challenges (section 14.5). Created after matches (M1), so every FK target exists.
-- -----------------------------------------------------------------------------
CREATE TABLE public.match_challenges (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  challenger_id uuid        NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  challenged_id uuid        NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  pair_low      uuid        NOT NULL,
  pair_high     uuid        NOT NULL,
  status        text        NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')),
  created_at    timestamptz NOT NULL,
  expiry_seconds integer    NOT NULL CHECK (expiry_seconds BETWEEN 60 AND 3600),
  expires_at    timestamptz NOT NULL,
  responded_at  timestamptz NULL,
  match_id      uuid        NULL REFERENCES public.matches(id) ON DELETE RESTRICT,

  CONSTRAINT match_challenges_pair_order CHECK (pair_low < pair_high),
  CONSTRAINT match_challenges_expiry_formula CHECK (expires_at = created_at + expiry_seconds * interval '1 second'),
  CONSTRAINT match_challenges_accepted_has_match CHECK ((status = 'accepted') = (match_id IS NOT NULL)),
  CONSTRAINT match_challenges_no_self CHECK (challenger_id IS NULL OR challenged_id IS NULL OR challenger_id <> challenged_id),
  CONSTRAINT match_challenges_pair_matches_parties CHECK (
       challenger_id IS NULL OR challenged_id IS NULL
    OR (least(challenger_id, challenged_id) = pair_low AND greatest(challenger_id, challenged_id) = pair_high))
);
-- I11: at most one pending challenge per unordered pair, in either direction. Declarative backstop.
CREATE UNIQUE INDEX match_challenges_one_pending_per_pair ON public.match_challenges (pair_low, pair_high)
  WHERE status = 'pending';
CREATE INDEX match_challenges_challenged_idx ON public.match_challenges (challenged_id, status);
CREATE INDEX match_challenges_challenger_idx ON public.match_challenges (challenger_id, status);

-- Immutability (section 14.6: non-pending statuses are terminal; history is kept).
CREATE FUNCTION public.match_challenges_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'challenges are retained and cannot be deleted' USING ERRCODE = '42501';
  END IF;
  -- Account deletion clears party ids through ON DELETE SET NULL. That is always allowed, even for responded rows,
  -- and nothing else in the row may change in that update.
  IF (to_jsonb(OLD) - ARRAY['challenger_id', 'challenged_id']) = (to_jsonb(NEW) - ARRAY['challenger_id', 'challenged_id'])
     AND (NEW.challenger_id IS NULL OR NEW.challenger_id = OLD.challenger_id)
     AND (NEW.challenged_id IS NULL OR NEW.challenged_id = OLD.challenged_id) THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a responded challenge is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.pair_low IS DISTINCT FROM OLD.pair_low OR NEW.pair_high IS DISTINCT FROM OLD.pair_high
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.expiry_seconds IS DISTINCT FROM OLD.expiry_seconds THEN
    RAISE EXCEPTION 'challenge timing and pair are immutable' USING ERRCODE = '42501';
  END IF;
  -- Party ids may only be cleared (account deletion), never reassigned.
  IF NEW.challenger_id IS NOT NULL AND NEW.challenger_id IS DISTINCT FROM OLD.challenger_id THEN
    RAISE EXCEPTION 'challenge party cannot be reassigned' USING ERRCODE = '42501';
  END IF;
  IF NEW.challenged_id IS NOT NULL AND NEW.challenged_id IS DISTINCT FROM OLD.challenged_id THEN
    RAISE EXCEPTION 'challenge party cannot be reassigned' USING ERRCODE = '42501';
  END IF;
  -- A pending row may only move to a terminal status; a pending-to-pending update may only clear party ids.
  IF NEW.status = 'pending' AND (NEW.responded_at IS DISTINCT FROM OLD.responded_at OR NEW.match_id IS DISTINCT FROM OLD.match_id) THEN
    RAISE EXCEPTION 'a pending challenge has no response yet' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER match_challenges_guard
  BEFORE UPDATE OR DELETE ON public.match_challenges
  FOR EACH ROW EXECUTE FUNCTION public.match_challenges_guard();

-- -----------------------------------------------------------------------------
-- 5. Rate helper for M2 actions (section 15). Same fixed-window rule as M1 consume; limits are passed in.
--    Expects R2 held by the caller. Reads its own clock after its row lock. Never raises for a limit.
-- -----------------------------------------------------------------------------
CREATE FUNCTION public.match_rate_check(p_user_id uuid, p_action text, p_max integer, p_window_seconds integer)
RETURNS TABLE (out_allowed boolean, out_retry_after_seconds integer, out_now timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_window interval := make_interval(secs => p_window_seconds);
  v_start  timestamptz;
  v_count  integer;
  v_now    timestamptz;
BEGIN
  IF p_action NOT IN ('handle_search', 'challenge_send', 'challenge_respond') THEN
    RAISE EXCEPTION 'unknown M2 rate limit action %', p_action USING ERRCODE = 'P0001';
  END IF;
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

  out_allowed := v_count <= p_max;
  out_retry_after_seconds := CASE WHEN out_allowed THEN 0
                                  ELSE greatest(1, ceil(extract(epoch FROM (v_start + v_window - v_now)))::integer) END;
  out_now := v_now;
  RETURN NEXT;
END
$fn$;

-- -----------------------------------------------------------------------------
-- 6. Client RPCs (section 14.3, 14.4, 14.6). Business outcomes are returned as data, so counters commit.
-- -----------------------------------------------------------------------------

CREATE FUNCTION public.set_my_handle(p_handle text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_h      text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0));  -- R2
  -- No R3 step: the handle_set limit is an unresolved decision (section 14.3 names the action, no figure).

  v_h := lower(coalesce(p_handle, ''));
  IF v_h !~ '^[a-z0-9_]{3,20}$' THEN
    RETURN jsonb_build_object('status', 'invalid_handle');
  END IF;

  -- Reserved-handle policy: exact reserved names, and any reserved word followed by '_' or a digit.
  IF v_h ~ '^(admin|administrator|support|system|moderator|staff|official|help|security|root|owner|null|undefined|fitnessarena|fitness_arena)([_0-9].*)?$' THEN
    RETURN jsonb_build_object('status', 'reserved_handle');
  END IF;

  PERFORM 1 FROM public.profiles AS pr WHERE pr.id = v_caller FOR UPDATE;                          -- R4
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  BEGIN
    UPDATE public.profiles SET handle = v_h WHERE id = v_caller;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('status', 'handle_taken');
  END;
  RETURN jsonb_build_object('status', 'ok', 'handle', v_h);
END
$fn$;

CREATE FUNCTION public.find_player_by_handle(p_handle text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_rate   record;
  v_h      text;
  v_row    record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0));  -- R2
  SELECT * INTO v_rate FROM public.match_rate_check(v_caller, 'handle_search', 30, 60);            -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  v_h := lower(coalesce(p_handle, ''));
  IF v_h !~ '^[a-z0-9_]{3,20}$' THEN
    RETURN jsonb_build_object('status', 'invalid_handle');
  END IF;

  SELECT pr.id, pr.display_name INTO v_row FROM public.profiles AS pr WHERE pr.handle = v_h;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  RETURN jsonb_build_object('status', 'found',
                            'user_id', v_row.id,
                            'display_name', v_row.display_name,
                            'is_self', v_row.id = v_caller);
END
$fn$;

CREATE FUNCTION public.send_challenge(p_challenged_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller     uuid := auth.uid();
  v_lo         uuid;
  v_hi         uuid;
  v_rate       record;
  v_kind       text;
  v_match      uuid;
  v_now        timestamptz;
  v_pending    record;
  v_expiry     integer;
  v_new_id     uuid;
  v_exp        timestamptz;
  v_target_ok  boolean;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_challenged_id IS NULL OR p_challenged_id = v_caller THEN
    RETURN jsonb_build_object('status', 'invalid_target');   -- pure comparison, no lock
  END IF;

  v_lo := least(v_caller, p_challenged_id);
  v_hi := greatest(v_caller, p_challenged_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_lo::text, 0));  -- R2 low
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_hi::text, 0));  -- R2 high
  SELECT * INTO v_rate FROM public.match_rate_check(v_caller, 'challenge_send', 10, 3600);      -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.profiles AS pr WHERE pr.id = p_challenged_id) INTO v_target_ok;
  IF NOT v_target_ok THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  -- R5: advance any live match of either user, in ascending id order, each under its row lock.
  FOR v_match IN
    SELECT DISTINCT s.match_id FROM public.match_slots AS s
     WHERE s.user_id IN (v_caller, p_challenged_id) AND s.kind = 'matched'
     ORDER BY s.match_id
  LOOP
    PERFORM 1 FROM public.matches AS m WHERE m.id = v_match FOR UPDATE;
    PERFORM public.match_advance(v_match, clock_timestamp());
  END LOOP;

  -- R6: the pair's pending row, if any.
  SELECT c.id, c.challenger_id, c.expires_at INTO v_pending
    FROM public.match_challenges AS c
   WHERE c.pair_low = v_lo AND c.pair_high = v_hi AND c.status = 'pending'
   FOR UPDATE;
  v_now := clock_timestamp();

  IF FOUND THEN
    IF v_now < v_pending.expires_at THEN
      RETURN jsonb_build_object('status', 'already_pending',
                                'challenge_id', v_pending.id,
                                'direction', CASE WHEN v_pending.challenger_id = v_caller THEN 'from_caller' ELSE 'from_target' END,
                                'expires_at', v_pending.expires_at,
                                'server_now', v_now);
    END IF;
    UPDATE public.match_challenges SET status = 'expired' WHERE id = v_pending.id;
  END IF;

  -- Busy checks on the slots as they stand after advancement.
  IF EXISTS (SELECT 1 FROM public.match_slots AS s WHERE s.user_id = v_caller) THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;
  IF EXISTS (SELECT 1 FROM public.match_slots AS s WHERE s.user_id = p_challenged_id AND s.kind = 'matched') THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  SELECT st.challenge_expiry_seconds INTO v_expiry FROM public.match_settings AS st;
  v_exp := v_now + v_expiry * interval '1 second';
  INSERT INTO public.match_challenges (challenger_id, challenged_id, pair_low, pair_high, status,
                                       created_at, expiry_seconds, expires_at)
  VALUES (v_caller, p_challenged_id, v_lo, v_hi, 'pending', v_now, v_expiry, v_exp)
  RETURNING id INTO v_new_id;

  RETURN jsonb_build_object('status', 'sent', 'challenge_id', v_new_id, 'expires_at', v_exp, 'server_now', v_now);
END
$fn$;

CREATE FUNCTION public.respond_to_challenge(p_challenge_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_lo     uuid;
  v_hi     uuid;
  v_rate   record;
  v_ch     public.match_challenges%ROWTYPE;
  v_match  uuid;
  v_now    timestamptz;
  v_new    uuid;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  -- Pair columns are stored and never null, so they give the lock set even after an account deletion.
  SELECT c.pair_low, c.pair_high INTO v_lo, v_hi FROM public.match_challenges AS c WHERE c.id = p_challenge_id;
  IF NOT FOUND OR v_caller NOT IN (v_lo, v_hi) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:pool', 0));                   -- R1
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_lo::text, 0));    -- R2 low
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_hi::text, 0));    -- R2 high
  SELECT * INTO v_rate FROM public.match_rate_check(v_caller, 'challenge_respond', 30, 3600);    -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  -- R5: advance any live match of either party, ascending id.
  FOR v_match IN
    SELECT DISTINCT s.match_id FROM public.match_slots AS s
     WHERE s.user_id IN (v_lo, v_hi) AND s.kind = 'matched'
     ORDER BY s.match_id
  LOOP
    PERFORM 1 FROM public.matches AS m WHERE m.id = v_match FOR UPDATE;
    PERFORM public.match_advance(v_match, clock_timestamp());
  END LOOP;

  -- R6: the challenge row.
  SELECT * INTO v_ch FROM public.match_challenges AS c WHERE c.id = p_challenge_id FOR UPDATE;
  v_now := clock_timestamp();
  IF NOT FOUND OR v_ch.challenged_id IS DISTINCT FROM v_caller THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_ch.status = 'accepted' THEN
    RETURN jsonb_build_object('status', 'accepted', 'match', public.match_build_view(v_ch.match_id, v_caller, v_now));
  END IF;
  IF v_ch.status IN ('declined', 'expired', 'cancelled') THEN
    RETURN jsonb_build_object('status', v_ch.status);
  END IF;

  -- pending
  IF v_now >= v_ch.expires_at THEN
    UPDATE public.match_challenges SET status = 'expired' WHERE id = p_challenge_id;
    RETURN jsonb_build_object('status', 'expired');
  END IF;
  IF NOT p_accept THEN
    UPDATE public.match_challenges SET status = 'declined', responded_at = v_now WHERE id = p_challenge_id;
    RETURN jsonb_build_object('status', 'declined');
  END IF;

  IF EXISTS (SELECT 1 FROM public.match_slots AS s WHERE s.user_id IN (v_lo, v_hi) AND s.kind = 'matched') THEN
    RETURN jsonb_build_object('status', 'busy');   -- stays pending
  END IF;
  IF v_ch.challenger_id IS NULL THEN
    -- The challenger's account no longer exists, so there is nobody to play. Recorded as cancelled.
    UPDATE public.match_challenges SET status = 'cancelled', responded_at = v_now WHERE id = p_challenge_id;
    RETURN jsonb_build_object('status', 'cancelled');
  END IF;

  -- Seat 1 is the challenger, seat 2 the accepting user. match_create removes any queued slot of both (assumption A4).
  v_new := public.match_create('challenge', v_now, v_ch.challenger_id, v_caller);
  UPDATE public.match_challenges
     SET status = 'accepted', responded_at = v_now, match_id = v_new
   WHERE id = p_challenge_id;
  RETURN jsonb_build_object('status', 'accepted', 'match', public.match_build_view(v_new, v_caller, v_now));
END
$fn$;

CREATE FUNCTION public.cancel_challenge(p_challenge_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_lo     uuid;
  v_hi     uuid;
  v_rate   record;
  v_ch     public.match_challenges%ROWTYPE;
  v_now    timestamptz;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  SELECT c.pair_low, c.pair_high INTO v_lo, v_hi FROM public.match_challenges AS c WHERE c.id = p_challenge_id;
  IF NOT FOUND OR v_caller NOT IN (v_lo, v_hi) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_lo::text, 0));    -- R2 low
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_hi::text, 0));    -- R2 high
  SELECT * INTO v_rate FROM public.match_rate_check(v_caller, 'challenge_respond', 30, 3600);    -- R3
  IF NOT v_rate.out_allowed THEN
    RETURN jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', v_rate.out_retry_after_seconds);
  END IF;

  SELECT * INTO v_ch FROM public.match_challenges AS c WHERE c.id = p_challenge_id FOR UPDATE;   -- R6
  v_now := clock_timestamp();
  IF NOT FOUND OR v_ch.challenger_id IS DISTINCT FROM v_caller THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_ch.status = 'cancelled' THEN
    RETURN jsonb_build_object('status', 'cancelled');
  END IF;
  IF v_ch.status = 'pending' AND v_now >= v_ch.expires_at THEN
    UPDATE public.match_challenges SET status = 'expired' WHERE id = p_challenge_id;
    RETURN jsonb_build_object('status', 'expired');
  END IF;
  IF v_ch.status = 'pending' THEN
    UPDATE public.match_challenges SET status = 'cancelled', responded_at = v_now WHERE id = p_challenge_id;
    RETURN jsonb_build_object('status', 'cancelled');
  END IF;
  RETURN jsonb_build_object('status', 'already_responded');
END
$fn$;

CREATE FUNCTION public.list_my_challenges()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_items  jsonb;
  v_now    timestamptz;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('fitness-arena:mp:user:' || v_caller::text, 0));  -- R2
  v_now := clock_timestamp();

  -- Read-only. A pending row past its expiry is shown as expired, but is not written here.
  SELECT coalesce(jsonb_agg(s.item ORDER BY s.created_at DESC), '[]'::jsonb) INTO v_items
  FROM (
    SELECT c.created_at,
           jsonb_build_object(
             'challenge_id', c.id,
             'direction', CASE WHEN c.challenger_id = v_caller THEN 'sent' ELSE 'received' END,
             'status', CASE WHEN c.status = 'pending' AND v_now >= c.expires_at THEN 'expired' ELSE c.status END,
             'expires_at', c.expires_at,
             'match_id', c.match_id,
             'other_user_id', CASE WHEN c.challenger_id = v_caller THEN c.challenged_id ELSE c.challenger_id END,
             'other_display_name', (SELECT pr.display_name FROM public.profiles AS pr
                                     WHERE pr.id = CASE WHEN c.challenger_id = v_caller THEN c.challenged_id ELSE c.challenger_id END)
           ) AS item
      FROM public.match_challenges AS c
     WHERE c.challenger_id = v_caller OR c.challenged_id = v_caller
     ORDER BY c.created_at DESC
     LIMIT 50
  ) AS s;
  RETURN jsonb_build_object('status', 'ok', 'challenges', v_items, 'server_now', v_now);
END
$fn$;

-- -----------------------------------------------------------------------------
-- 7. Privileges and RLS for M2 objects.
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.match_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.match_challenges TO authenticated;
ALTER TABLE public.match_challenges ENABLE ROW LEVEL SECURITY;
CREATE POLICY match_challenges_select_party ON public.match_challenges
  FOR SELECT TO authenticated
  USING (challenger_id = (SELECT auth.uid()) OR challenged_id = (SELECT auth.uid()));

REVOKE ALL ON FUNCTION public.match_challenges_guard(), public.match_rate_check(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.set_my_handle(text), public.find_player_by_handle(text), public.send_challenge(uuid),
                       public.respond_to_challenge(uuid, boolean), public.cancel_challenge(uuid), public.list_my_challenges()
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_my_handle(text), public.find_player_by_handle(text), public.send_challenge(uuid),
                       public.respond_to_challenge(uuid, boolean), public.cancel_challenge(uuid), public.list_my_challenges()
  FROM authenticated;
GRANT EXECUTE ON FUNCTION public.set_my_handle(text), public.find_player_by_handle(text), public.send_challenge(uuid),
                          public.respond_to_challenge(uuid, boolean), public.cancel_challenge(uuid), public.list_my_challenges()
  TO authenticated;

COMMIT;
