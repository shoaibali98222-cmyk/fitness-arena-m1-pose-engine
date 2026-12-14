-- =============================================================================
-- Fitness Arena Multiplayer Stage M1: verifier for 20261214000100_multiplayer_quick_play_core.sql
--
-- Run on a THROWAWAY local cluster by supabase/verification/local/run_local.sh. It is never meant for Staging or
-- Production. Everything runs in ONE transaction that ends in ROLLBACK. It needs superuser rights for the
-- backdating helper (session_replication_role is used only here, never in a migration).
-- Any FAIL raises an exception. A clean run prints PASS notices and ends with "ALL M1 CHECKS PASSED".
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.check_(p_id text, p_ok boolean, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %: %', p_id, p_detail; END IF;
  RAISE NOTICE 'PASS % %', p_id, p_detail;
END $f$;

-- Fixture user i (throwaway ids in the test namespace).
CREATE FUNCTION pg_temp.u(i integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT format('a0000000-0000-4000-8000-%s', lpad(i::text, 12, '0'))::uuid
$f$;

-- Calls one client RPC as an authenticated user and returns its jsonb result.
CREATE FUNCTION pg_temp.run(p_user uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO r;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;

-- Asserts that a statement is refused. Runs as the current role.
CREATE FUNCTION pg_temp.expect_fail(p_id text, p_sql text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    RAISE NOTICE 'PASS % refused as expected (%)', p_id, SQLSTATE;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL %: statement was allowed but must be refused: %', p_id, p_sql;
END $f$;

-- Named match handles for scenario bookkeeping.
CREATE TABLE pg_temp.m (k text PRIMARY KEY, id uuid NOT NULL);
CREATE FUNCTION pg_temp.setm(p_k text, p_id uuid) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO pg_temp.m (k, id) VALUES (p_k, p_id)
$f$;
CREATE FUNCTION pg_temp.getm(p_k text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM pg_temp.m WHERE k = p_k
$f$;

-- Owner-only: empties the queue so each scenario controls its own pairing.
CREATE FUNCTION pg_temp.clear_pool() RETURNS void LANGUAGE sql AS $f$
  DELETE FROM public.match_slots WHERE kind = 'queued'
$f$;

-- Owner-only: move a match so that its countdown starts at p_starts (keeps every timing CHECK true).
CREATE FUNCTION pg_temp.set_start(p_match uuid, p_starts timestamptz) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c integer; g integer;
BEGIN
  SELECT countdown_seconds, submit_grace_seconds INTO c, g FROM public.matches WHERE id = p_match;
  SET LOCAL session_replication_role = replica;
  UPDATE public.matches
     SET created_at = p_starts - c * interval '1 second',
         starts_at = p_starts,
         ends_at = p_starts + interval '60 seconds',
         submit_deadline = p_starts + (60 + g) * interval '1 second'
   WHERE id = p_match;
  SET LOCAL session_replication_role = origin;
END $f$;

CREATE FUNCTION pg_temp.state(p_match uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT state FROM public.matches WHERE id = p_match
$f$;

-- Snapshot of Standard-workout and reward data, to prove that Multiplayer never touches it.
CREATE FUNCTION pg_temp.standard_snapshot() RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|',
    (SELECT count(*) FROM public.workout_submissions),
    (SELECT count(*) FROM public.workout_rewards),
    (SELECT count(*) FROM public.user_progress),
    (SELECT count(*) FROM public.mission_progress),
    (SELECT count(*) FROM public.user_achievements),
    (SELECT rewards_enabled::text FROM public.reward_settings))
$f$;

-- ----------------------------------------------------------------------------- fixtures
DO $fx$
DECLARE i integer;
BEGIN
  FOR i IN 1..12 LOOP
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (pg_temp.u(i), 'mp' || i || '@test.invalid', jsonb_build_object('display_name', 'Player ' || i));
  END LOOP;
END $fx$;
CREATE TEMP TABLE iso (k text PRIMARY KEY, v text);
INSERT INTO iso VALUES ('before', pg_temp.standard_snapshot());

-- ----------------------------------------------------------------------------- P1 catalog, RLS, privileges
DO $p1$
DECLARE t text; f text;
BEGIN
  FOREACH t IN ARRAY ARRAY['match_settings', 'match_rate_limits', 'matches', 'match_participants', 'match_slots'] LOOP
    PERFORM pg_temp.check_('M1.01 ' || t, (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass),
                           'RLS is enabled on ' || t);
    PERFORM pg_temp.check_('M1.02 ' || t,
      NOT has_table_privilege('anon', 'public.' || t, 'SELECT')
      AND NOT has_table_privilege('anon', 'public.' || t, 'INSERT')
      AND NOT has_table_privilege('anon', 'public.' || t, 'UPDATE')
      AND NOT has_table_privilege('anon', 'public.' || t, 'DELETE')
      AND NOT has_table_privilege('authenticated', 'public.' || t, 'INSERT')
      AND NOT has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
      AND NOT has_table_privilege('authenticated', 'public.' || t, 'DELETE')
      AND NOT has_table_privilege('authenticated', 'public.' || t, 'TRUNCATE'),
      'anon and authenticated have no write privilege on ' || t);
  END LOOP;
  PERFORM pg_temp.check_('M1.03a', has_table_privilege('authenticated', 'public.matches', 'SELECT')
                                   AND has_table_privilege('authenticated', 'public.match_participants', 'SELECT')
                                   AND has_table_privilege('authenticated', 'public.match_slots', 'SELECT'),
                         'authenticated can read matches, participants and slots (RLS limits rows)');
  PERFORM pg_temp.check_('M1.03b', NOT has_table_privilege('authenticated', 'public.match_settings', 'SELECT')
                                   AND NOT has_table_privilege('authenticated', 'public.match_rate_limits', 'SELECT'),
                         'authenticated cannot read settings or rate counters');
  FOREACH f IN ARRAY ARRAY['join_quick_play()', 'leave_quick_play()', 'get_my_match()', 'get_match_by_id(uuid)',
                           'submit_match_result(uuid,integer)', 'leave_match(uuid)', 'list_my_matches(integer,timestamptz)'] LOOP
    PERFORM pg_temp.check_('M1.04 ' || f, has_function_privilege('authenticated', 'public.' || f, 'EXECUTE')
                                          AND NOT has_function_privilege('anon', 'public.' || f, 'EXECUTE'),
                           'client RPC executable by authenticated only');
  END LOOP;
  FOREACH f IN ARRAY ARRAY['match_consume_rate_limit(uuid,text)', 'match_create(text,timestamptz,uuid,uuid)',
                           'match_finalize(uuid,text,text,smallint,boolean,timestamptz)',
                           'match_advance(uuid,timestamptz)', 'match_build_view(uuid,uuid,timestamptz)',
                           'resolve_overdue_matches(integer)'] LOOP
    PERFORM pg_temp.check_('M1.05 ' || f, NOT has_function_privilege('authenticated', 'public.' || f, 'EXECUTE')
                                          AND NOT has_function_privilege('anon', 'public.' || f, 'EXECUTE'),
                           'internal function is not executable by any client role');
  END LOOP;
END $p1$;

-- ----------------------------------------------------------------------------- P2 settings singleton
DO $p2$
BEGIN
  PERFORM pg_temp.check_('M1.06a', (SELECT countdown_seconds || '/' || match_seconds || '/' || submit_grace_seconds
                                      || '/' || queue_timeout_seconds FROM public.match_settings) = '5/60/15/60',
                         'settings seeded to 5 s countdown, 60 s match, 15 s grace, 60 s queue');
  PERFORM pg_temp.expect_fail('M1.06b', 'INSERT INTO public.match_settings DEFAULT VALUES');
  PERFORM pg_temp.expect_fail('M1.06c', 'DELETE FROM public.match_settings');
  PERFORM pg_temp.expect_fail('M1.06d', 'UPDATE public.match_settings SET singleton_key = false');
END $p2$;

-- ----------------------------------------------------------------------------- P3 pairing and one live match
DO $p3$
DECLARE r jsonb; r2 jsonb; m uuid; n integer;
BEGIN
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.07a', r->>'status' = 'queued', 'first join waits in the queue: ' || (r->>'status'));
  r2 := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.07b', r2->>'status' = 'queued' AND r2->>'queue_expires_at' = r->>'queue_expires_at',
                         'repeat join while queued keeps the same queue expiry');
  PERFORM pg_temp.check_('M1.07c', (SELECT count(*) FROM public.match_slots WHERE user_id = pg_temp.u(1)) = 1,
                         'repeat join never creates a second slot');

  r := pg_temp.run(pg_temp.u(2), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.08a', r->>'status' = 'matched', 'second user is matched with the waiting user');
  m := (r->'match'->>'match_id')::uuid;
  PERFORM pg_temp.setm('A', m);
  PERFORM pg_temp.check_('M1.08b', (SELECT user_id FROM public.match_participants WHERE match_id = m AND seat = 1) = pg_temp.u(1)
                                   AND (SELECT user_id FROM public.match_participants WHERE match_id = m AND seat = 2) = pg_temp.u(2),
                         'earlier queued user takes seat 1, later joiner takes seat 2');
  PERFORM pg_temp.check_('M1.08c', (SELECT count(*) FROM public.match_slots WHERE match_id = m AND kind = 'matched') = 2
                                   AND (SELECT count(*) FROM public.match_slots WHERE user_id = pg_temp.u(1) AND kind = 'queued') = 0,
                         'both users hold a matched slot and no queued slot');

  r := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.09', r->>'status' = 'already_in_match' AND (r->'match'->>'match_id')::uuid = m,
                         'joining again while live returns the same match');
  r := pg_temp.run(pg_temp.u(3), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.10a', r->>'status' = 'queued', 'a third user waits alone');
  r := pg_temp.run(pg_temp.u(3), 'SELECT public.leave_quick_play()');
  PERFORM pg_temp.check_('M1.10b', r->>'status' = 'left', 'queued user can leave the queue');
  r := pg_temp.run(pg_temp.u(3), 'SELECT public.leave_quick_play()');
  PERFORM pg_temp.check_('M1.10c', r->>'status' = 'not_queued', 'leaving again reports not_queued');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.leave_quick_play()');
  PERFORM pg_temp.check_('M1.11', r->>'status' = 'in_match', 'a live user cannot leave the queue (must use leave_match)');

  -- One live slot per user, enforced by the primary key even for direct owner writes.
  PERFORM pg_temp.expect_fail('M1.12', format(
    $q$INSERT INTO public.match_slots (user_id, kind, queued_at, expires_at)
       VALUES (%L, 'queued', clock_timestamp(), clock_timestamp() + interval '1 minute')$q$, pg_temp.u(1)));
  SELECT count(*) INTO n FROM public.match_slots WHERE user_id IN (pg_temp.u(1), pg_temp.u(2));
  PERFORM pg_temp.check_('M1.12b', n = 2, 'the refused insert left the two live slots unchanged');
END $p3$;

-- ----------------------------------------------------------------------------- P4 countdown cancel and read rules
DO $p4$
DECLARE r jsonb; m uuid;
BEGIN
  m := pg_temp.getm('A');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 10)');
  PERFORM pg_temp.check_('M1.13', r->>'status' = 'too_early', 'a submission during the countdown is refused (too_early)');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.leave_match(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.14a', r->>'status' = 'cancelled', 'leaving during the countdown cancels the match');
  PERFORM pg_temp.check_('M1.14b', pg_temp.state(m) = 'cancelled'
                                   AND (SELECT end_reason FROM public.matches WHERE id = m) = 'cancelled_in_countdown'
                                   AND (SELECT winner_seat FROM public.matches WHERE id = m) IS NULL,
                         'cancelled match has no winner and the right end reason');
  PERFORM pg_temp.check_('M1.14c', NOT EXISTS (SELECT 1 FROM public.match_slots WHERE match_id = m),
                         'cancellation releases both reservations');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.get_my_match()');
  PERFORM pg_temp.check_('M1.14d', r->>'status' = 'none', 'the other seat is free again after a cancel');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.leave_match(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.14e', r->>'status' = 'already_finished', 'leaving a finished match is a no-op');
END $p4$;

-- ----------------------------------------------------------------------------- P5 lifecycle, submissions, outcomes
DO $p5$
DECLARE r jsonb; m uuid; v jsonb;
BEGIN
  -- Scenario C: higher score wins; repeat and conflicting submissions; lazy active/submitting transitions.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('C', m);

  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '1 second');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.get_my_match()');
  PERFORM pg_temp.check_('M1.15a', r->'match'->>'state' = 'active' AND r->>'status' = 'in_match',
                         'the first read after the start time moves the match to active');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 30)');
  PERFORM pg_temp.check_('M1.15b', r->>'status' = 'too_early', 'submission while active is refused (too_early)');

  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '61 seconds');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 30)');
  PERFORM pg_temp.check_('M1.15c', r->>'status' = 'recorded' AND r->'match'->>'state' = 'submitting',
                         'submission after the window is recorded while the opponent is still pending');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 30)');
  PERFORM pg_temp.check_('M1.16a', r->>'status' = 'recorded', 'the same submission repeated is recorded (idempotent)');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 31)');
  PERFORM pg_temp.check_('M1.16b', r->>'status' = 'already_submitted', 'a different score after submitting is refused');
  PERFORM pg_temp.check_('M1.16c', (SELECT reps FROM public.match_participants WHERE match_id = m AND user_id = pg_temp.u(1)) = 30,
                         'the stored score is the first accepted value');

  r := pg_temp.run(pg_temp.u(2), 'SELECT public.get_match_by_id(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.17', r->'match'->'opponent_submitted' = 'true'::jsonb AND r->'match'->'result' = 'null'::jsonb
                                  AND r->'match'->'me'->'reps' = 'null'::jsonb,
                         'while pending the opponent sees only that a submission exists, never its score');

  r := pg_temp.run(pg_temp.u(2), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 20)');
  PERFORM pg_temp.check_('M1.18a', r->>'status' = 'recorded' AND r->'match'->>'state' = 'decided'
                                   AND r->'match'->'result'->>'end_reason' = 'both_submitted',
                         'second submission decides the match (both_submitted)');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.get_match_by_id(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.18b', r->'match'->'result'->>'outcome' = 'win' AND r->'match'->'result'->>'opponent_reps' = '20',
                         'higher score wins; the loser score is revealed only after the result');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.get_match_by_id(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.18c', r->'match'->'result'->>'outcome' = 'loss', 'the lower score loses');
  PERFORM pg_temp.check_('M1.18d', NOT EXISTS (SELECT 1 FROM public.match_slots WHERE match_id = m),
                         'a decided match releases both reservations');

  r := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.18e', r->>'status' = 'queued', 'after a decision the winner can queue again immediately');
  PERFORM pg_temp.clear_pool();

  -- Scenario D: equal scores draw.
  r := pg_temp.run(pg_temp.u(3), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(4), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('D', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '61 seconds');
  PERFORM pg_temp.run(pg_temp.u(3), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 25)');
  r := pg_temp.run(pg_temp.u(4), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 25)');
  PERFORM pg_temp.check_('M1.19', (SELECT is_draw AND winner_seat IS NULL FROM public.matches WHERE id = m)
                                  AND (r->'match'->'result'->>'outcome') = 'draw',
                         'equal scores produce a draw with no winner');

  -- Scenario E: zero is a valid submitted score (assumption A1); the higher score wins.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(6), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('E', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '61 seconds');
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 0)');
  PERFORM pg_temp.check_('M1.20a', r->>'status' = 'recorded', 'zero reps is accepted as a valid submission');
  r := pg_temp.run(pg_temp.u(6), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 5)');
  PERFORM pg_temp.check_('M1.20b', (SELECT winner_seat FROM public.matches WHERE id = m) = 2
                                   AND r->'match'->'result'->>'outcome' = 'win',
                         'the higher of zero and five wins');

  -- Scenario F: exactly one valid submission before the deadline wins at the deadline.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(7), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(8), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('F', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '61 seconds');
  PERFORM pg_temp.run(pg_temp.u(7), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 12)');
  PERFORM pg_temp.check_('M1.21a', pg_temp.state(m) = 'submitting', 'one submission does not decide the match early');
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '80 seconds');
  r := pg_temp.run(pg_temp.u(8), 'SELECT public.get_match_by_id(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.21b', (SELECT end_reason FROM public.matches WHERE id = m) = 'single_submission_at_deadline'
                                   AND r->'match'->'result'->>'outcome' = 'loss',
                         'at the deadline the single submitter wins (single_submission_at_deadline)');

  -- Scenario G: no submission at all voids the match.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(9), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(10), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('G', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '80 seconds');
  r := pg_temp.run(pg_temp.u(9), 'SELECT public.get_match_by_id(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.22', (SELECT state || '/' || end_reason || '/' || coalesce(winner_seat::text, 'null')
                                     FROM public.matches WHERE id = m) = 'void/no_submission_at_deadline/null'
                                  AND r->'match'->'result'->>'outcome' = 'void',
                         'no submission at the deadline voids the match with no winner');
  r := pg_temp.run(pg_temp.u(9), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 5)');
  PERFORM pg_temp.check_('M1.23', r->>'status' = 'too_late', 'a late submission is refused (too_late)');
  PERFORM pg_temp.check_('M1.23b', (SELECT reps FROM public.match_participants WHERE match_id = m AND user_id = pg_temp.u(9)) IS NULL,
                         'the late submission was not stored');
END $p5$;

-- ----------------------------------------------------------------------------- P6 forfeit and leave rules
DO $p6$
DECLARE r jsonb; m uuid;
BEGIN
  -- Scenario H: voluntary leave during an active match is an immediate forfeit.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(11), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(12), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('H', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '1 second');
  r := pg_temp.run(pg_temp.u(11), 'SELECT public.leave_match(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.24a', r->>'status' = 'forfeited' AND (SELECT end_reason FROM public.matches WHERE id = m) = 'forfeit',
                         'leaving an active match forfeits it immediately');
  PERFORM pg_temp.check_('M1.24b', (SELECT winner_seat FROM public.matches WHERE id = m) = 2
                                   AND (SELECT forfeited FROM public.match_participants WHERE match_id = m AND seat = 1),
                         'the other seat wins and the leaver is marked forfeited');
  r := pg_temp.run(pg_temp.u(11), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.24c', r->>'status' = 'queued', 'the forfeiter may queue again at once');

  -- Scenario I: leaving after submitting keeps the score and the reservation until the match ends.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.join_quick_play()');   -- user 5 may join again after scenario E
  r := pg_temp.run(pg_temp.u(6), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('I', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '61 seconds');
  PERFORM pg_temp.run(pg_temp.u(5), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 10)');
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.leave_match(' || quote_literal(m) || '::uuid)');
  PERFORM pg_temp.check_('M1.25a', r->>'status' = 'left_after_submission' AND pg_temp.state(m) = 'submitting',
                         'leaving after submitting does not forfeit; the match stays open for the opponent');
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.25b', r->>'status' = 'already_in_match', 'the leaver stays reserved until the match is terminal');
  r := pg_temp.run(pg_temp.u(6), 'SELECT public.submit_match_result(' || quote_literal(m) || '::uuid, 3)');
  PERFORM pg_temp.check_('M1.25c', (SELECT winner_seat FROM public.matches WHERE id = m) = 1
                                   AND r->'match'->'result'->>'outcome' = 'loss',
                         'the stored score still decides the match after the leave');
  r := pg_temp.run(pg_temp.u(5), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.25d', r->>'status' = 'queued', 'the leaver is free once the match is terminal');

  -- Scenario J: overdue match resolved by the owner sweeper, exactly once.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(7), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(8), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid; PERFORM pg_temp.setm('J', m);
  PERFORM pg_temp.set_start(m, clock_timestamp() - interval '80 seconds');
  PERFORM pg_temp.check_('M1.26a', resolve_overdue_matches(10) >= 1 AND pg_temp.state(m) = 'void',
                         'the sweeper resolves an overdue match to a terminal state');
  PERFORM pg_temp.check_('M1.26b', resolve_overdue_matches(10) >= 0 AND pg_temp.state(m) = 'void'
                                   AND (SELECT finalized_at FROM public.matches WHERE id = m) IS NOT NULL,
                         'a second sweep leaves the terminal match unchanged');
END $p6$;

-- ----------------------------------------------------------------------------- P7 immutability and write refusals
DO $p7$
DECLARE m uuid;
BEGIN
  m := pg_temp.getm('C');   -- decided
  PERFORM pg_temp.expect_fail('M1.27a', format('UPDATE public.matches SET winner_seat = 2 WHERE id = %L', m));
  PERFORM pg_temp.expect_fail('M1.27b', format('UPDATE public.matches SET state = ''void'' WHERE id = %L', m));
  PERFORM pg_temp.expect_fail('M1.27c', format('UPDATE public.match_participants SET reps = 99 WHERE match_id = %L AND seat = 1', m));
  PERFORM pg_temp.expect_fail('M1.27d', format('DELETE FROM public.matches WHERE id = %L', m));
  PERFORM pg_temp.expect_fail('M1.27e', format('DELETE FROM public.match_participants WHERE match_id = %L', m));
  PERFORM pg_temp.expect_fail('M1.27f', format('UPDATE public.match_participants SET user_id = %L WHERE match_id = %L AND seat = 1',
                                               pg_temp.u(12), m));
END $p7$;

DO $p7b$
DECLARE m uuid;
BEGIN
  -- Client write attempts: every one must be refused by privilege or policy.
  m := pg_temp.getm('C');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(1), 'role', 'authenticated')::text, true);
  PERFORM pg_temp.expect_fail('M1.28a', 'INSERT INTO public.matches (source,state,created_at,countdown_seconds,match_seconds,submit_grace_seconds,starts_at,ends_at,submit_deadline) VALUES (''quick_play'',''decided'',now(),5,60,15,now(),now(),now())');
  PERFORM pg_temp.expect_fail('M1.28b', format('UPDATE public.matches SET state = ''void'' WHERE id = %L', m));
  PERFORM pg_temp.expect_fail('M1.28c', format('UPDATE public.match_participants SET reps = 0 WHERE match_id = %L', m));
  PERFORM pg_temp.expect_fail('M1.28d', 'DELETE FROM public.match_slots');
  PERFORM pg_temp.expect_fail('M1.28e', 'SELECT count(*) FROM public.match_rate_limits');
  PERFORM pg_temp.expect_fail('M1.28f', 'SELECT count(*) FROM public.match_settings');
  PERFORM pg_temp.expect_fail('M1.28g', 'SELECT public.match_create(''quick_play'', now(), ''' || pg_temp.u(1) || ''', ''' || pg_temp.u(2) || ''')');
  PERFORM pg_temp.expect_fail('M1.28h', 'SELECT public.match_advance(''' || m || ''', now())');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
END $p7b$;

-- ----------------------------------------------------------------------------- P8 row visibility (RLS)
DO $p8$
DECLARE m uuid; n integer;
BEGIN
  m := pg_temp.getm('C');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(9), 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.matches WHERE id = m;
  PERFORM pg_temp.check_('M1.29a', n = 0, 'a non-participant cannot see the match row');
  SELECT count(*) INTO n FROM public.match_participants WHERE match_id = m;
  PERFORM pg_temp.check_('M1.29b', n = 0, 'a non-participant cannot see any seat of the match');
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(1), 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM public.match_participants WHERE match_id = m;
  PERFORM pg_temp.check_('M1.29c', n = 1, 'a participant sees only their own seat, never the opponent row');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
END $p8$;

-- ----------------------------------------------------------------------------- P9 transaction behaviour and rollback
DO $p9$
DECLARE busy_m uuid; before_n integer; ok boolean := false; t timestamptz;
BEGIN
  -- Scenario O: a live match exists for users 9/10; pairing user 10 while it is live must fail as a whole.
  PERFORM pg_temp.clear_pool();
  PERFORM pg_temp.run(pg_temp.u(10), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.run(pg_temp.u(9), 'SELECT public.join_quick_play()');
  busy_m := (SELECT match_id FROM public.match_slots WHERE user_id = pg_temp.u(9));
  PERFORM pg_temp.clear_pool();
  PERFORM pg_temp.run(pg_temp.u(11), 'SELECT public.join_quick_play()');
  SELECT count(*) INTO before_n FROM public.matches;

  BEGIN
    PERFORM public.match_create('quick_play', clock_timestamp(), pg_temp.u(11), pg_temp.u(9));
  EXCEPTION WHEN others THEN
    ok := true;
  END;
  PERFORM pg_temp.check_('M1.30a', ok, 'pairing a user who already holds a live match is refused');
  PERFORM pg_temp.check_('M1.30b', (SELECT count(*) FROM public.matches) = before_n,
                         'the refused pairing left no match row behind');
  PERFORM pg_temp.check_('M1.30c', (SELECT kind FROM public.match_slots WHERE user_id = pg_temp.u(11)) = 'queued',
                         'the refused pairing left the other user queued');

  -- Deferred pairing check: a match with fewer than two seats cannot commit (checked immediately here).
  SET CONSTRAINTS public.matches_pairing_check IMMEDIATE;
  ok := false;
  t := clock_timestamp();
  BEGIN
    INSERT INTO public.matches (source, state, created_at, countdown_seconds, match_seconds, submit_grace_seconds,
                                starts_at, ends_at, submit_deadline)
    VALUES ('quick_play', 'countdown', t, 5, 60, 15,
            t + interval '5 seconds', t + interval '65 seconds', t + interval '80 seconds');
  EXCEPTION WHEN others THEN
    ok := true;
  END;
  SET CONSTRAINTS public.matches_pairing_check DEFERRED;
  PERFORM pg_temp.check_('M1.31', ok, 'a match without two seats is rejected at the pairing check');
END $p9$;

-- ----------------------------------------------------------------------------- P10 rate limits
DO $p10$
DECLARE r jsonb; i integer; allowed integer := 0; limited integer := 0; att integer;
BEGIN
  PERFORM pg_temp.clear_pool();
  -- Invalid input never consumes budget.
  r := pg_temp.run(pg_temp.u(12), 'SELECT public.submit_match_result(gen_random_uuid(), 999)');
  PERFORM pg_temp.check_('M1.32a', r->>'status' = 'invalid_reps', 'out-of-range reps are refused before any counter change');
  PERFORM pg_temp.check_('M1.32b', NOT EXISTS (SELECT 1 FROM public.match_rate_limits WHERE user_id = pg_temp.u(12)
                                               AND action = 'match_submit'),
                         'an invalid request leaves no rate counter behind');

  -- Fixture setup: user 12 already made join attempts in earlier scenarios, so reset that one counter to start a
  -- clean window. This is the only owner write to a rate row and it exists only in this throwaway transaction.
  DELETE FROM public.match_rate_limits WHERE user_id = pg_temp.u(12) AND action = 'quick_play_join';
  -- 20 joins per 600 s window are allowed; the 21st is limited; the counter counts every attempt.
  FOR i IN 1..21 LOOP
    r := pg_temp.run(pg_temp.u(12), 'SELECT public.join_quick_play()');
    IF r->>'status' = 'rate_limited' THEN limited := limited + 1; ELSE allowed := allowed + 1; END IF;
  END LOOP;
  PERFORM pg_temp.check_('M1.33a', allowed = 20 AND limited = 1,
                         'exactly 20 joins pass and the 21st is rate limited (allowed=' || allowed || ', limited=' || limited || ')');
  SELECT attempts INTO att FROM public.match_rate_limits WHERE user_id = pg_temp.u(12) AND action = 'quick_play_join';
  PERFORM pg_temp.check_('M1.33b', att = 21, 'the rate counter committed all 21 attempts (attempts=' || att || ')');

  -- Window reset: after the window elapses the next attempt starts a fresh window.
  UPDATE public.match_rate_limits SET window_started_at = clock_timestamp() - interval '700 seconds'
   WHERE user_id = pg_temp.u(12) AND action = 'quick_play_join';
  r := pg_temp.run(pg_temp.u(12), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M1.33c', r->>'status' <> 'rate_limited', 'a new window allows the join again');

  -- Counters are independent per action and per user.
  r := pg_temp.run(pg_temp.u(11), 'SELECT public.get_my_match()');
  PERFORM pg_temp.check_('M1.33d', r->>'status' <> 'rate_limited', 'another user and another action are not affected');
END $p10$;

-- ----------------------------------------------------------------------------- P11 settings snapshot
DO $p11$
DECLARE r jsonb; m uuid; old_m uuid;
BEGIN
  old_m := pg_temp.getm('C');
  UPDATE public.match_settings SET countdown_seconds = 9;
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.join_quick_play()');
  m := (r->'match'->>'match_id')::uuid;
  PERFORM pg_temp.check_('M1.34a', (SELECT countdown_seconds FROM public.matches WHERE id = m) = 9,
                         'a match created after a settings change uses the new countdown');
  PERFORM pg_temp.check_('M1.34b', (SELECT countdown_seconds FROM public.matches WHERE id = old_m) = 5,
                         'an existing match keeps the countdown it was created with');
END $p11$;

-- ----------------------------------------------------------------------------- P12 isolation from Standard data
DO $p12$
DECLARE before_v text; after_v text;
BEGIN
  SELECT v INTO before_v FROM iso WHERE k = 'before';
  after_v := pg_temp.standard_snapshot();
  PERFORM pg_temp.check_('M1.35', after_v = before_v,
                         'Multiplayer left workout_submissions, rewards, progress and reward_settings unchanged');
  PERFORM pg_temp.check_('M1.36a', NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname IN ('workout_submissions', 'workout_rewards', 'user_progress', 'mission_progress', 'user_achievements')
       AND t.tgname LIKE '%match%'),
    'no Multiplayer trigger is attached to any Standard or reward table');
  PERFORM pg_temp.check_('M1.36b', NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (p.proname LIKE 'match\_%' OR p.proname IN ('join_quick_play','leave_quick_play','get_my_match',
                                                        'get_match_by_id','submit_match_result','leave_match','list_my_matches'))
       AND p.prosrc ~* 'workout_submissions|workout_rewards|reward_settings|apply_standard_rewards'),
    'no Multiplayer function references a Standard or reward object');
END $p12$;

SELECT 'ALL M1 CHECKS PASSED' AS result;

ROLLBACK;
