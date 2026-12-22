-- DB test for 202612220400_auth_login_throttle (staff sign-in throttle). Throwaway local Postgres only:
--   psql -h <socket> -p <port> -U postgres -f supabase/tests/auth_login_throttle.test.sql   (run from the repo root)
-- Proves: the limit locks, the lock doubles while hot and stops at the max, it always runs out, one account's lock never
-- touches another account, clear forgets only the keys given, and junk keys are refused.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;
DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;

\i supabase/migrations/202612220400_auth_login_throttle.sql

DO $t$
DECLARE
  a text := 'email:' || repeat('a', 64);
  b text := 'email:' || repeat('b', 64);
  ip text := 'ip:' || repeat('c', 64);
  n integer;
  i integer;
  failed boolean;
BEGIN
  -- 9 failures: no lock. The 10th locks for the base 60 s. The shared address (limit 50) is not locked.
  FOR i IN 1..9 LOOP
    n := auth_login_throttle_fail(ARRAY[a, ip], ARRAY[10, 50], ARRAY[900, 900], 60, 900);
    IF n <> 0 THEN RAISE EXCEPTION 'locked early at %', i; END IF;
  END LOOP;
  n := auth_login_throttle_fail(ARRAY[a, ip], ARRAY[10, 50], ARRAY[900, 900], 60, 900);
  IF n NOT BETWEEN 59 AND 60 THEN RAISE EXCEPTION 'first lock should be 60 s, got %', n; END IF;
  IF auth_login_throttle_check(ARRAY[a]) NOT BETWEEN 59 AND 60 THEN RAISE EXCEPTION 'check should see the lock'; END IF;
  -- No global lockout: another account, and the shared address, are free.
  IF auth_login_throttle_check(ARRAY[b]) <> 0 THEN RAISE EXCEPTION 'another account must not be locked'; END IF;
  IF auth_login_throttle_check(ARRAY[ip]) <> 0 THEN RAISE EXCEPTION 'the address must not be locked by one account'; END IF;

  -- Hot: after the lock runs out, a fifth of the limit (2) locks again, twice as long; it stops at the max.
  UPDATE auth_login_throttle SET locked_until = now() - interval '1 second' WHERE key = a;
  IF auth_login_throttle_check(ARRAY[a]) <> 0 THEN RAISE EXCEPTION 'an expired lock must not refuse'; END IF;
  n := auth_login_throttle_fail(ARRAY[a], ARRAY[10], ARRAY[900], 60, 900);
  IF n <> 0 THEN RAISE EXCEPTION 'one failure while hot should not lock yet'; END IF;
  n := auth_login_throttle_fail(ARRAY[a], ARRAY[10], ARRAY[900], 60, 900);
  IF n NOT BETWEEN 119 AND 120 THEN RAISE EXCEPTION 'second lock should be 120 s, got %', n; END IF;
  FOR i IN 1..6 LOOP
    UPDATE auth_login_throttle SET locked_until = now() - interval '1 second' WHERE key = a;
    PERFORM auth_login_throttle_fail(ARRAY[a], ARRAY[10], ARRAY[900], 60, 900);
    n := auth_login_throttle_fail(ARRAY[a], ARRAY[10], ARRAY[900], 60, 900);
  END LOOP;
  IF n NOT BETWEEN 899 AND 900 THEN RAISE EXCEPTION 'lock must stop at the 900 s max, got %', n; END IF;

  -- 24 h after the last lockout the key is cold again: one failure does not lock.
  UPDATE auth_login_throttle SET locked_until = NULL, last_lockout_at = now() - interval '25 hours' WHERE key = a;
  IF auth_login_throttle_fail(ARRAY[a], ARRAY[10], ARRAY[900], 60, 900) <> 0 THEN RAISE EXCEPTION 'a cold key should not lock on one failure'; END IF;

  -- Clear forgets only the keys given.
  PERFORM auth_login_throttle_clear(ARRAY[a]);
  IF EXISTS (SELECT 1 FROM auth_login_throttle WHERE key = a) THEN RAISE EXCEPTION 'clear left the key'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth_login_throttle WHERE key = ip) THEN RAISE EXCEPTION 'clear removed another key'; END IF;

  -- Mismatched arrays and junk keys are refused.
  failed := false;
  BEGIN PERFORM auth_login_throttle_fail(ARRAY[a, b], ARRAY[10], ARRAY[900], 60, 900); EXCEPTION WHEN OTHERS THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'mismatched arrays must be refused'; END IF;
  failed := false;
  BEGIN PERFORM auth_login_throttle_fail(ARRAY['someone@example.com'], ARRAY[10], ARRAY[900], 60, 900); EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'a raw email key must be refused'; END IF;

  RAISE NOTICE 'auth_login_throttle: all checks passed';
END $t$;
