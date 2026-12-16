-- =============================================================================
-- Fitness Arena Multiplayer Stage M2: verifier for 20261215000100_multiplayer_friend_challenges.sql
--
-- THROWAWAY LOCAL cluster only (run by supabase/verification/local/run_local.sh). One transaction that ends in
-- ROLLBACK. Superuser is needed only for the backdating helper, which sets session_replication_role in this
-- transaction and never in a migration. Any FAIL raises an exception.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.check_(p_id text, p_ok boolean, p_detail text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %: %', p_id, p_detail; END IF;
  RAISE NOTICE 'PASS % %', p_id, p_detail;
END $f$;

CREATE FUNCTION pg_temp.u(i integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT format('c0000000-0000-4000-8000-%s', lpad(i::text, 12, '0'))::uuid
$f$;

-- One client RPC as an authenticated user; returns its jsonb.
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

CREATE FUNCTION pg_temp.clear_pool() RETURNS void LANGUAGE sql AS $f$
  DELETE FROM public.match_slots WHERE kind = 'queued'
$f$;

-- Owner only: a challenge's timing, keeping every formula true (replica role suspends the guards for this update).
CREATE FUNCTION pg_temp.backdate_challenge(p_id uuid, p_created timestamptz) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE e integer;
BEGIN
  SELECT expiry_seconds INTO e FROM public.match_challenges WHERE id = p_id;
  SET LOCAL session_replication_role = replica;
  UPDATE public.match_challenges
     SET created_at = p_created, expires_at = p_created + e * interval '1 second'
   WHERE id = p_id;
  SET LOCAL session_replication_role = origin;
END $f$;

-- Owner only: move a match so its countdown starts at p_starts (keeps timing formulas true).
CREATE FUNCTION pg_temp.set_start(p_match uuid, p_starts timestamptz) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c integer; g integer;
BEGIN
  SELECT countdown_seconds, submit_grace_seconds INTO c, g FROM public.matches WHERE id = p_match;
  SET LOCAL session_replication_role = replica;
  UPDATE public.matches
     SET created_at = p_starts - c * interval '1 second', starts_at = p_starts,
         ends_at = p_starts + interval '60 seconds', submit_deadline = p_starts + (60 + g) * interval '1 second'
   WHERE id = p_match;
  SET LOCAL session_replication_role = origin;
END $f$;

CREATE FUNCTION pg_temp.snapshot() RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|',
    (SELECT count(*) FROM public.workout_submissions),
    (SELECT count(*) FROM public.workout_rewards),
    (SELECT count(*) FROM public.user_progress),
    (SELECT count(*) FROM public.mission_progress),
    (SELECT count(*) FROM public.user_achievements),
    (SELECT rewards_enabled::text FROM public.reward_settings))
$f$;


-- Row visibility as a real authenticated identity: sets the JWT claim and the role, counts, and resets.
CREATE FUNCTION pg_temp.count_as(p_user uuid, p_sql text) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE n integer;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO n;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN n;
END $f$;

-- Runs a statement as an authenticated identity. Returns 'allowed' or 'refused:<SQLSTATE>'. Nothing is written when refused.
CREATE FUNCTION pg_temp.attempt_as(p_user uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE p_sql;
    RESET ROLE;
    RETURN 'allowed';
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'refused:' || SQLSTATE;
  END;
END $f$;

-- Runs a statement as the anonymous role (no session).
CREATE FUNCTION pg_temp.attempt_anon(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE anon;
  BEGIN
    EXECUTE p_sql;
    RESET ROLE;
    RETURN 'allowed';
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'refused:' || SQLSTATE;
  END;
END $f$;

CREATE TEMP TABLE iso (k text PRIMARY KEY, v text);
INSERT INTO iso VALUES ('before', pg_temp.snapshot());

-- Fixtures: users 1..40 with display names.
DO $fx$
DECLARE i integer;
BEGIN
  FOR i IN 1..40 LOOP
    INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (pg_temp.u(i), 'mc' || i || '@test.invalid', jsonb_build_object('display_name', 'Player ' || i));
  END LOOP;
END $fx$;

-- ----------------------------------------------------------------------------- M2.01 catalog and privileges
DO $p1$
DECLARE f text;
BEGIN
  PERFORM pg_temp.check_('M2.01a', (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.match_challenges'::regclass),
                         'RLS is enabled on match_challenges');
  PERFORM pg_temp.check_('M2.01b', NOT has_table_privilege('anon', 'public.match_challenges', 'SELECT')
                                   AND NOT has_table_privilege('authenticated', 'public.match_challenges', 'INSERT')
                                   AND NOT has_table_privilege('authenticated', 'public.match_challenges', 'UPDATE')
                                   AND NOT has_table_privilege('authenticated', 'public.match_challenges', 'DELETE')
                                   AND NOT has_table_privilege('authenticated', 'public.match_challenges', 'TRUNCATE')
                                   AND has_table_privilege('authenticated', 'public.match_challenges', 'SELECT'),
                         'match_challenges: authenticated reads only; no client write, anon has nothing');
  PERFORM pg_temp.check_('M2.01c', NOT has_table_privilege('authenticated', 'public.profiles', 'UPDATE')
                                   AND NOT has_table_privilege('authenticated', 'public.profiles', 'INSERT')
                                   AND NOT has_table_privilege('authenticated', 'public.profiles', 'DELETE')
                                   AND NOT has_table_privilege('anon', 'public.profiles', 'UPDATE')
                                   AND has_table_privilege('authenticated', 'public.profiles', 'SELECT'),
                         'profiles: client roles cannot write; SELECT kept');
  PERFORM pg_temp.check_('M2.01d', (SELECT challenge_expiry_seconds FROM public.match_settings) = 300,
                         'challenge expiry setting is 300 seconds (5 minutes)');
  -- No column-level REFERENCES privilege remains on profiles for any client role (Staging finding).
  PERFORM pg_temp.check_('M2.01e', NOT EXISTS (
    SELECT 1 FROM pg_attribute a
     CROSS JOIN LATERAL aclexplode(coalesce(a.attacl,
         acldefault('c', (SELECT c.relowner FROM pg_class c WHERE c.oid = a.attrelid)))) acl
     WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND acl.privilege_type = 'REFERENCES'
       AND (acl.grantee = 0 OR acl.grantee IN (SELECT r.oid FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')))),
    'no column-level REFERENCES on profiles for PUBLIC, anon or authenticated');
  FOREACH f IN ARRAY ARRAY['set_my_handle(text)', 'find_player_by_handle(text)', 'send_challenge(uuid)',
                           'respond_to_challenge(uuid,boolean)', 'cancel_challenge(uuid)', 'list_my_challenges()'] LOOP
    PERFORM pg_temp.check_('M2.02 ' || f, has_function_privilege('authenticated', 'public.' || f, 'EXECUTE')
                                          AND NOT has_function_privilege('anon', 'public.' || f, 'EXECUTE'),
                           'client RPC executable by authenticated only');
  END LOOP;
  FOREACH f IN ARRAY ARRAY['match_rate_check(uuid,text,integer,integer)', 'match_challenges_guard()',
                           'profiles_handle_guard()'] LOOP
    PERFORM pg_temp.check_('M2.03 ' || f, NOT has_function_privilege('authenticated', 'public.' || f, 'EXECUTE')
                                          AND NOT has_function_privilege('anon', 'public.' || f, 'EXECUTE'),
                           'internal function is not executable by any client role');
  END LOOP;
  PERFORM pg_temp.check_('M2.04', (SELECT count(*) FROM pg_constraint
                                    WHERE conname = 'matches_source_check' AND pg_get_constraintdef(oid) LIKE '%challenge%') = 1
                                  AND (SELECT count(*) FROM pg_constraint
                                    WHERE conname = 'match_rate_limits_action_check' AND pg_get_constraintdef(oid) LIKE '%challenge_send%') = 1,
                         'M1 constraints widened for challenges and the M2 rate actions');
END $p1$;

-- ----------------------------------------------------------------------------- M2.05 handles (section 14.2, 14.3)
DO $p2$
DECLARE r jsonb; long_name text := repeat('a', 21);
BEGIN
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.set_my_handle(''Alice_01'')');
  PERFORM pg_temp.check_('M2.05a', r->>'status' = 'ok' AND r->>'handle' = 'alice_01', 'a handle is accepted and stored lowercase');
  PERFORM pg_temp.check_('M2.05b', (SELECT handle FROM public.profiles WHERE id = pg_temp.u(1)) = 'alice_01',
                         'the profile carries the lowercase handle');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.set_my_handle(''ALICE_01'')');
  PERFORM pg_temp.check_('M2.05c', r->>'status' = 'handle_taken', 'a second user cannot take the same handle in any case');
  PERFORM pg_temp.check_('M2.05d', (SELECT handle FROM public.profiles WHERE id = pg_temp.u(2)) IS NULL,
                         'the refused handle was not written');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.set_my_handle(''bad-name'')');
  PERFORM pg_temp.check_('M2.05e', r->>'status' = 'invalid_handle', 'hyphens are refused');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.set_my_handle(''ab'')');
  PERFORM pg_temp.check_('M2.05f', r->>'status' = 'invalid_handle', 'a handle shorter than 3 characters is refused');
  r := pg_temp.run(pg_temp.u(1), format('SELECT public.set_my_handle(%L)', long_name));
  PERFORM pg_temp.check_('M2.05g', r->>'status' = 'invalid_handle', 'a handle longer than 20 characters is refused');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.set_my_handle(''alice_01'')');
  PERFORM pg_temp.check_('M2.05h', r->>'status' = 'ok', 'setting the same handle again is idempotent');
  r := pg_temp.run(pg_temp.u(2), 'SELECT public.set_my_handle(''bob_02'')');
  PERFORM pg_temp.check_('M2.05i', r->>'status' = 'ok'
                                   AND (SELECT handle FROM public.profiles WHERE id = pg_temp.u(1)) = 'alice_01',
                         'one user setting a handle never changes another user''s handle');
END $p2$;

-- ----------------------------------------------------------------------------- M2.05 reserved handles (server-side)
DO $p2r$
DECLARE r jsonb; n text; bad text[] := '{}';
BEGIN
  FOREACH n IN ARRAY ARRAY['admin','administrator','support','system','moderator','staff','official','help',
                           'security','root','owner','null','undefined','fitnessarena','fitness_arena',
                           'ADMIN','Fitness_Arena',
                           'admin_1','support_team','official2','administrator_9','moderator3','owner_x',
                           'system_0','staff_02','fitness_arena_pro','fitnessarena2','null_1','undefined_x',
                           'help_me','root_9'] LOOP
    r := pg_temp.run(pg_temp.u(1), format('SELECT public.set_my_handle(%L)', n));
    IF r->>'status' IS DISTINCT FROM 'reserved_handle' THEN bad := bad || n; END IF;
  END LOOP;
  PERFORM pg_temp.check_('M2.05j', cardinality(bad) = 0,
    'exact reserved names, any case, and reserved words followed by _ or a digit are refused as reserved_handle (failures: '
    || coalesce(array_to_string(bad, ','), 'none') || ')');
  PERFORM pg_temp.check_('M2.05k', (SELECT handle FROM public.profiles WHERE id = pg_temp.u(1)) = 'alice_01',
                         'refused reserved handles leave the existing profile handle unchanged');

  bad := '{}';
  FOREACH n IN ARRAY ARRAY['administer','administrators','helpful','helper_1','rootless','nullify','owners',
                           'staffing','systemic','securityx','officialx','supportive','moderators','helpdesk'] LOOP
    r := pg_temp.run(pg_temp.u(1), format('SELECT public.set_my_handle(%L)', n));
    IF r->>'status' IS DISTINCT FROM 'ok' THEN bad := bad || n; END IF;
  END LOOP;
  PERFORM pg_temp.check_('M2.05l', cardinality(bad) = 0,
    'similar words that merely contain a reserved word are still accepted (failures: '
    || coalesce(array_to_string(bad, ','), 'none') || ')');

  r := pg_temp.run(pg_temp.u(1), 'SELECT public.set_my_handle(''alice_01'')');
  PERFORM pg_temp.check_('M2.05m', r->>'status' = 'ok'
                         AND (SELECT handle FROM public.profiles WHERE id = pg_temp.u(1)) = 'alice_01',
                         'the profile is restored to its own handle after the allowed-name checks');
END $p2r$;

DO $p2b$
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(1), 'role', 'authenticated')::text, true);
  PERFORM pg_temp.expect_fail('M2.06c', format('UPDATE public.profiles SET handle = ''mallory'' WHERE id = %L', pg_temp.u(2)));
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  -- The owner path is allowed by the trigger (current_user is the owner), so the guard has no false positives.
  UPDATE public.profiles SET handle = 'carol_03' WHERE id = pg_temp.u(3);
  PERFORM pg_temp.check_('M2.06d', (SELECT handle FROM public.profiles WHERE id = pg_temp.u(3)) = 'carol_03',
                         'the owner role may still write a handle (second layer does not block the owner)');
END $p2b$;

-- ----------------------------------------------------------------------------- M2.07 search (section 14.4)
DO $p3$
DECLARE r jsonb; i integer; limited integer := 0;
BEGIN
  r := pg_temp.run(pg_temp.u(4), 'SELECT public.find_player_by_handle(''ALICE_01'')');
  PERFORM pg_temp.check_('M2.07a', r->>'status' = 'found' AND (r->>'user_id')::uuid = pg_temp.u(1)
                                   AND r->>'is_self' = 'false' AND r->>'display_name' = 'Player 1',
                         'search is case-insensitive and returns the user id, display name and is_self');
  PERFORM pg_temp.check_('M2.07b', (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(r) AS k)
                                   = ARRAY['display_name', 'is_self', 'status', 'user_id'],
                         'search returns exactly the documented fields and nothing else');
  r := pg_temp.run(pg_temp.u(1), 'SELECT public.find_player_by_handle(''alice_01'')');
  PERFORM pg_temp.check_('M2.07c', r->>'is_self' = 'true', 'searching your own handle reports is_self');
  r := pg_temp.run(pg_temp.u(4), 'SELECT public.find_player_by_handle(''nobody_9'')');
  PERFORM pg_temp.check_('M2.07d', r->>'status' = 'not_found', 'an unknown handle is not_found');
  r := pg_temp.run(pg_temp.u(4), 'SELECT public.find_player_by_handle(''X'')');
  PERFORM pg_temp.check_('M2.07e', r->>'status' = 'invalid_handle', 'a malformed search is invalid_handle');

  FOR i IN 1..31 LOOP
    r := pg_temp.run(pg_temp.u(5), 'SELECT public.find_player_by_handle(''nobody_9'')');
    IF r->>'status' = 'rate_limited' THEN limited := limited + 1; END IF;
  END LOOP;
  PERFORM pg_temp.check_('M2.07f', limited = 1, 'the 31st search within a minute is rate limited (30 per minute)');
END $p3$;

-- ----------------------------------------------------------------------------- M2.08 sending (section 14.6 send_challenge)
DO $p4$
DECLARE r jsonb; cid uuid; r2 jsonb; m uuid; i integer; sent integer := 0; limited integer := 0;
        created timestamptz; exp timestamptz; rows_before integer;
BEGIN
  r := pg_temp.run(pg_temp.u(6), format('SELECT public.send_challenge(%L)', pg_temp.u(6)));
  PERFORM pg_temp.check_('M2.08a', r->>'status' = 'invalid_target', 'a player cannot challenge themselves');
  r := pg_temp.run(pg_temp.u(6), format('SELECT public.send_challenge(%L)', 'c0000000-0000-4000-8000-999999999999'));
  PERFORM pg_temp.check_('M2.08b', r->>'status' = 'not_found', 'a missing target is not_found');

  r := pg_temp.run(pg_temp.u(6), format('SELECT public.send_challenge(%L)', pg_temp.u(7)));
  PERFORM pg_temp.check_('M2.08c', r->>'status' = 'sent', 'a challenge is sent to another player');
  cid := (r->>'challenge_id')::uuid;
  SELECT created_at, expires_at INTO created, exp FROM public.match_challenges WHERE id = cid;
  PERFORM pg_temp.check_('M2.08d', exp - created = interval '300 seconds',
                         'the challenge expires exactly 5 minutes after it was sent');

  r := pg_temp.run(pg_temp.u(7), format('SELECT public.send_challenge(%L)', pg_temp.u(6)));
  PERFORM pg_temp.check_('M2.08e', r->>'status' = 'already_pending' AND r->>'direction' = 'from_target'
                                   AND (r->>'challenge_id')::uuid = cid,
                         'the reverse direction is refused: one pending challenge per pair, either way');
  r := pg_temp.run(pg_temp.u(6), format('SELECT public.send_challenge(%L)', pg_temp.u(7)));
  PERFORM pg_temp.check_('M2.08f', r->>'status' = 'already_pending' AND r->>'direction' = 'from_caller',
                         'a repeat from the same sender returns the existing challenge');
  PERFORM pg_temp.check_('M2.08g', (SELECT count(*) FROM public.match_challenges
                                     WHERE pair_low = least(pg_temp.u(6), pg_temp.u(7))
                                       AND pair_high = greatest(pg_temp.u(6), pg_temp.u(7))
                                       AND status = 'pending') = 1,
                         'exactly one pending row exists for the pair');

  -- Busy: player 10 is in a live match, so player 10 cannot send; player 11 is matched, so cannot be challenged.
  PERFORM pg_temp.clear_pool();
  PERFORM pg_temp.run(pg_temp.u(10), 'SELECT public.join_quick_play()');
  r2 := pg_temp.run(pg_temp.u(11), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M2.08h', r2->>'status' = 'matched', 'fixture: players 10 and 11 are in a live match');
  r := pg_temp.run(pg_temp.u(10), format('SELECT public.send_challenge(%L)', pg_temp.u(12)));
  PERFORM pg_temp.check_('M2.08i', r->>'status' = 'busy', 'a player with a live match cannot send a challenge');
  r := pg_temp.run(pg_temp.u(13), format('SELECT public.send_challenge(%L)', pg_temp.u(11)));
  PERFORM pg_temp.check_('M2.08j', r->>'status' = 'unavailable', 'a player in a live match cannot be challenged');

  -- Rate limit: 10 challenges per hour are allowed; the 11th is refused.
  FOR i IN 1..11 LOOP
    r := pg_temp.run(pg_temp.u(14), format('SELECT public.send_challenge(%L)', pg_temp.u(14 + i)));
    IF r->>'status' = 'rate_limited' THEN limited := limited + 1; ELSIF r->>'status' = 'sent' THEN sent := sent + 1; END IF;
  END LOOP;
  PERFORM pg_temp.check_('M2.08k', sent = 10 AND limited = 1, 'at most 10 challenges per hour; the 11th is rate limited');
END $p4$;

-- ----------------------------------------------------------------------------- M2.09 responding and cancelling
DO $p5$
DECLARE r jsonb; cid uuid; c2 uuid; c3 uuid;
BEGIN
  -- Pending 6 -> 7 from earlier: only the challenged user may respond.
  SELECT id INTO cid FROM public.match_challenges
   WHERE pair_low = least(pg_temp.u(6), pg_temp.u(7)) AND pair_high = greatest(pg_temp.u(6), pg_temp.u(7)) AND status = 'pending';
  r := pg_temp.run(pg_temp.u(6), format('SELECT public.respond_to_challenge(%L, true)', cid));
  PERFORM pg_temp.check_('M2.09a', r->>'status' = 'not_found', 'the challenger cannot accept their own challenge');
  r := pg_temp.run(pg_temp.u(8), format('SELECT public.respond_to_challenge(%L, true)', cid));
  PERFORM pg_temp.check_('M2.09b', r->>'status' = 'not_found', 'a user outside the pair gets not_found');
  r := pg_temp.run(pg_temp.u(7), format('SELECT public.respond_to_challenge(%L, false)', cid));
  PERFORM pg_temp.check_('M2.09c', r->>'status' = 'declined', 'the challenged user can decline');
  r := pg_temp.run(pg_temp.u(7), format('SELECT public.respond_to_challenge(%L, true)', cid));
  PERFORM pg_temp.check_('M2.09d', r->>'status' = 'declined', 'declining is final; a later accept does not reopen it');
  r := pg_temp.run(pg_temp.u(6), format('SELECT public.cancel_challenge(%L)', cid));
  PERFORM pg_temp.check_('M2.09e', r->>'status' = 'already_responded', 'a declined challenge cannot be cancelled');

  -- Cancel: only the challenger, only while pending.
  r := pg_temp.run(pg_temp.u(12), format('SELECT public.send_challenge(%L)', pg_temp.u(13)));
  c2 := (r->>'challenge_id')::uuid;
  r := pg_temp.run(pg_temp.u(13), format('SELECT public.cancel_challenge(%L)', c2));
  PERFORM pg_temp.check_('M2.09f', r->>'status' = 'not_found', 'the challenged user cannot cancel');
  r := pg_temp.run(pg_temp.u(12), format('SELECT public.cancel_challenge(%L)', c2));
  PERFORM pg_temp.check_('M2.09g', r->>'status' = 'cancelled', 'the challenger can cancel a pending challenge');
  r := pg_temp.run(pg_temp.u(12), format('SELECT public.cancel_challenge(%L)', c2));
  PERFORM pg_temp.check_('M2.09h', r->>'status' = 'cancelled', 'cancelling again is idempotent');

  -- Accept: creates one challenge match, seat 1 challenger, seat 2 accepter, linked from the challenge row.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(26), format('SELECT public.send_challenge(%L)', pg_temp.u(27)));
  c3 := (r->>'challenge_id')::uuid;
  r := pg_temp.run(pg_temp.u(27), format('SELECT public.respond_to_challenge(%L, true)', c3));
  PERFORM pg_temp.check_('M2.10a', r->>'status' = 'accepted' AND r->'match'->>'seat' = '2'
                                   AND r->'match'->>'state' = 'countdown',
                         'accepting creates a countdown match and the accepter is seat 2');
  PERFORM pg_temp.check_('M2.10b', (SELECT source FROM public.matches WHERE id = (r->'match'->>'match_id')::uuid) = 'challenge'
                                   AND (SELECT match_id FROM public.match_challenges WHERE id = c3) = (r->'match'->>'match_id')::uuid
                                   AND (SELECT status FROM public.match_challenges WHERE id = c3) = 'accepted',
                         'the match is marked challenge and linked from the challenge row');
  PERFORM pg_temp.check_('M2.10c', (SELECT user_id FROM public.match_participants
                                     WHERE match_id = (r->'match'->>'match_id')::uuid AND seat = 1) = pg_temp.u(26)
                                   AND (SELECT count(*) FROM public.match_slots
                                         WHERE match_id = (r->'match'->>'match_id')::uuid AND kind = 'matched') = 2,
                         'both players hold a matched slot; challenger is seat 1');
  r := pg_temp.run(pg_temp.u(27), format('SELECT public.respond_to_challenge(%L, true)', c3));
  PERFORM pg_temp.check_('M2.10d', r->>'status' = 'accepted', 'accepting again returns the same accepted match');
END $p5$;

-- ----------------------------------------------------------------------------- M2.11 accept edge cases
DO $p6$
DECLARE r jsonb; c uuid; m uuid;
BEGIN
  -- Target is queued: the accept removes that queue entry (assumption A4).
  PERFORM pg_temp.clear_pool();
  PERFORM pg_temp.run(pg_temp.u(28), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(29), format('SELECT public.send_challenge(%L)', pg_temp.u(28)));
  PERFORM pg_temp.check_('M2.11a', r->>'status' = 'sent', 'a queued player can be challenged');
  c := (r->>'challenge_id')::uuid;
  r := pg_temp.run(pg_temp.u(28), format('SELECT public.respond_to_challenge(%L, true)', c));
  PERFORM pg_temp.check_('M2.11b', r->>'status' = 'accepted' AND (SELECT kind FROM public.match_slots WHERE user_id = pg_temp.u(28)) = 'matched',
                         'accepting removes the queue entry and holds the seat');

  -- Accepter became busy after the challenge was sent: busy, challenge stays pending.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(30), format('SELECT public.send_challenge(%L)', pg_temp.u(31)));
  c := (r->>'challenge_id')::uuid;
  PERFORM pg_temp.run(pg_temp.u(32), 'SELECT public.join_quick_play()');
  r := pg_temp.run(pg_temp.u(31), 'SELECT public.join_quick_play()');
  PERFORM pg_temp.check_('M2.11c', r->>'status' = 'matched', 'fixture: player 31 is matched through quick play');
  r := pg_temp.run(pg_temp.u(31), format('SELECT public.respond_to_challenge(%L, true)', c));
  PERFORM pg_temp.check_('M2.11d', r->>'status' = 'busy'
                                   AND (SELECT status FROM public.match_challenges WHERE id = c) = 'pending',
                         'a busy accepter gets busy and the challenge stays pending');

  -- Expired pending challenge: accepting returns expired and marks it.
  PERFORM pg_temp.clear_pool();
  r := pg_temp.run(pg_temp.u(33), format('SELECT public.send_challenge(%L)', pg_temp.u(34)));
  c := (r->>'challenge_id')::uuid;
  PERFORM pg_temp.backdate_challenge(c, clock_timestamp() - interval '10 minutes');
  r := pg_temp.run(pg_temp.u(34), format('SELECT public.respond_to_challenge(%L, true)', c));
  PERFORM pg_temp.check_('M2.12a', r->>'status' = 'expired' AND (SELECT status FROM public.match_challenges WHERE id = c) = 'expired',
                         'a challenge past its 5 minutes cannot be accepted and is marked expired');

  -- A stale pending row is marked expired when the pair sends again; the new challenge is then sent.
  r := pg_temp.run(pg_temp.u(35), format('SELECT public.send_challenge(%L)', pg_temp.u(36)));
  c := (r->>'challenge_id')::uuid;
  PERFORM pg_temp.backdate_challenge(c, clock_timestamp() - interval '10 minutes');
  r := pg_temp.run(pg_temp.u(35), format('SELECT public.send_challenge(%L)', pg_temp.u(36)));
  PERFORM pg_temp.check_('M2.12b', r->>'status' = 'sent' AND (SELECT status FROM public.match_challenges WHERE id = c) = 'expired',
                         'an expired pending pair is replaced by a fresh challenge; the old row is marked expired');

  -- The list shows a stale pending challenge as expired without writing it.
  r := pg_temp.run(pg_temp.u(37), format('SELECT public.send_challenge(%L)', pg_temp.u(38)));
  c := (r->>'challenge_id')::uuid;
  PERFORM pg_temp.backdate_challenge(c, clock_timestamp() - interval '10 minutes');
  r := pg_temp.run(pg_temp.u(37), 'SELECT public.list_my_challenges()');
  PERFORM pg_temp.check_('M2.12c', EXISTS (SELECT 1 FROM jsonb_array_elements(r->'challenges') e
                                            WHERE (e->>'challenge_id')::uuid = c AND e->>'status' = 'expired')
                                   AND (SELECT status FROM public.match_challenges WHERE id = c) = 'pending',
                         'the list shows an overdue challenge as expired but does not write it');
END $p6$;

-- ----------------------------------------------------------------------------- M2.13 immutability and account deletion
DO $p7$
DECLARE c uuid; r jsonb;
BEGIN
  SELECT id INTO c FROM public.match_challenges WHERE status = 'accepted' LIMIT 1;
  PERFORM pg_temp.expect_fail('M2.13a', format('UPDATE public.match_challenges SET status = ''cancelled'' WHERE id = %L', c));
  PERFORM pg_temp.expect_fail('M2.13b', format('DELETE FROM public.match_challenges WHERE id = %L', c));
  PERFORM pg_temp.expect_fail('M2.13c', format('UPDATE public.match_challenges SET match_id = NULL WHERE id = %L', c));

  -- Deleting a player with an accepted challenge succeeds; only the party id is cleared.
  DELETE FROM auth.users WHERE id = pg_temp.u(27);
  PERFORM pg_temp.check_('M2.13d', (SELECT challenged_id FROM public.match_challenges WHERE id = c) IS NULL
                                   AND (SELECT status FROM public.match_challenges WHERE id = c) = 'accepted',
                         'account deletion clears the party id and keeps the accepted history');
END $p7$;

-- ----------------------------------------------------------------------------- M2.13b challenge row visibility (real sessions)
DO $prls$
DECLARE cid uuid; r jsonb; visible_c integer; visible_d integer; visible_u integer; sql_sel text;
BEGIN
  -- Fresh, unmatched pair 20 -> 21 with an unrelated player 22.
  r := pg_temp.run(pg_temp.u(20), format('SELECT public.send_challenge(%L)', pg_temp.u(21)));
  cid := (r->>'challenge_id')::uuid;
  PERFORM pg_temp.check_('M2.13b0', r->>'status' = 'sent', 'fixture: a challenge exists for the visibility checks');
  sql_sel := format('SELECT count(*) FROM public.match_challenges WHERE id = %L', cid);

  visible_c := pg_temp.count_as(pg_temp.u(20), sql_sel);
  visible_d := pg_temp.count_as(pg_temp.u(21), sql_sel);
  visible_u := pg_temp.count_as(pg_temp.u(22), sql_sel);
  PERFORM pg_temp.check_('M2.13e', visible_c = 1, 'the challenger can read their own challenge (real row, authenticated session)');
  PERFORM pg_temp.check_('M2.13f', visible_d = 1, 'the challenged player can read that challenge');
  PERFORM pg_temp.check_('M2.13g', visible_u = 0, 'an unrelated authenticated player sees no such row');

  PERFORM pg_temp.check_('M2.13h', pg_temp.attempt_anon(sql_sel) LIKE 'refused:%',
                         'an anonymous session cannot read challenge rows (refused by privilege)');

  PERFORM pg_temp.check_('M2.13i', pg_temp.attempt_as(pg_temp.u(20),
      format('INSERT INTO public.match_challenges (challenger_id, challenged_id, pair_low, pair_high, status, created_at, expiry_seconds, expires_at) VALUES (%L, %L, %L, %L, ''pending'', now(), 300, now() + interval ''300 seconds'')',
             pg_temp.u(20), pg_temp.u(23), least(pg_temp.u(20), pg_temp.u(23)), greatest(pg_temp.u(20), pg_temp.u(23)))) = 'refused:42501',
    'the challenger cannot insert a challenge row directly');
  PERFORM pg_temp.check_('M2.13j', pg_temp.attempt_as(pg_temp.u(20),
      format('UPDATE public.match_challenges SET status = ''cancelled'' WHERE id = %L', cid)) LIKE 'refused:%',
    'the challenger cannot update their challenge row directly');
  PERFORM pg_temp.check_('M2.13k', pg_temp.attempt_as(pg_temp.u(20),
      format('DELETE FROM public.match_challenges WHERE id = %L', cid)) LIKE 'refused:%',
    'the challenger cannot delete their challenge row directly');
  PERFORM pg_temp.check_('M2.13l', pg_temp.attempt_as(pg_temp.u(21),
      format('UPDATE public.match_challenges SET status = ''accepted'' WHERE id = %L', cid)) LIKE 'refused:%',
    'the challenged player cannot update the row directly (must use respond_to_challenge)');
  PERFORM pg_temp.check_('M2.13m', pg_temp.attempt_as(pg_temp.u(21),
      format('DELETE FROM public.match_challenges WHERE id = %L', cid)) LIKE 'refused:%',
    'the challenged player cannot delete the row directly');

  -- Nothing was written by the refused attempts.
  PERFORM pg_temp.check_('M2.13n', (SELECT status FROM public.match_challenges WHERE id = cid) = 'pending',
                         'the refused direct writes left the challenge pending and unchanged');
END $prls$;

-- ----------------------------------------------------------------------------- M2.14 isolation
DO $p8$
DECLARE before_v text;
BEGIN
  SELECT v INTO before_v FROM iso WHERE k = 'before';
  PERFORM pg_temp.check_('M2.14a', pg_temp.snapshot() = before_v,
                         'challenges and handles left workout submissions, rewards, progress and the reward switch unchanged');
  PERFORM pg_temp.check_('M2.14b', NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname IN ('workout_submissions', 'workout_rewards', 'user_progress', 'mission_progress', 'user_achievements')
       AND t.tgname LIKE '%challenge%'),
    'no challenge trigger is attached to any Standard or reward table');
END $p8$;

SELECT 'ALL M2 CHECKS PASSED' AS result;

ROLLBACK;
