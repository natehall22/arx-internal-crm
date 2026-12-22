-- DB test for 202612220600 (two-step sign-in in the database). Runs on the money-suite database (prod baseline schema + every
-- pending migration, supabase/tests/money/build_db.sh). See run-two-step-rls.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
BEGIN;

-- Like live: `authenticated` / `anon` have NO usage on arx_private (build_db.sh grants it after the migrations; take it back), so a
-- policy that called a helper there would fail every signed-in query.
REVOKE USAGE ON SCHEMA arx_private FROM authenticated, anon;
-- The stub's storage.objects has no grants; in live the service role reads it (BYPASSRLS).
GRANT SELECT ON storage.objects TO service_role;
-- Re-apply (also proves it is re-runnable).
\i supabase/migrations/202612220600_two_step_db_enforcement.sql

CREATE OR REPLACE FUNCTION pg_temp.act(p_uid uuid, p_role text, p_aal text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role, 'aal', p_aal)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act(uuid, text, text) TO PUBLIC;

INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000005a1'), ('00000000-0000-0000-0000-0000000005b1');
INSERT INTO orgs (id, name) VALUES ('00000000-0000-0000-0000-0000000005c1', 'Two Step Co');
INSERT INTO users (id, org_id, role, full_name) VALUES
  ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-0000000005c1', 'setter', 'Setter (no app)'),
  ('00000000-0000-0000-0000-0000000005b1', '00000000-0000-0000-0000-0000000005c1', 'owner', 'Owner (app set up)');
INSERT INTO auth.mfa_factors (user_id, factor_type, status) VALUES ('00000000-0000-0000-0000-0000000005b1', 'totp', 'verified');
INSERT INTO storage.objects (bucket_id, name) VALUES ('files', 'org/00000000-0000-0000-0000-0000000005c1/x.pdf');

CREATE TEMP TABLE results (name text, got bigint, want bigint);
GRANT ALL ON results TO PUBLIC;

-- 1. A role with no two-step (setter, no app) at aal1: normal signed-in reads work.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005a1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'no-app aal1: own org', count(*), 1 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'no-app aal1: org users', count(*), 2 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'no-app aal1: get_user_org_id', count(*), 1 FROM (SELECT public.get_user_org_id(auth.uid()) AS o) x WHERE o IS NOT NULL;
RESET ROLE;

-- 2. Enrolled owner at aal2: normal signed-in reads work.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal2');
INSERT INTO results SELECT 'owner aal2: own org', count(*), 1 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'owner aal2: org users', count(*), 2 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
RESET ROLE;

-- 3. Enrolled owner with a password-only token (aal1): nothing, through RLS or the definer helpers.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'owner aal1: own org', count(*), 0 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'owner aal1: own profile', count(*), 0 FROM users WHERE id = auth.uid();
INSERT INTO results SELECT 'owner aal1: get_user_org_id', count(*), 0 FROM (SELECT public.get_user_org_id(auth.uid()) AS o) x WHERE o IS NOT NULL;
INSERT INTO results SELECT 'owner aal1: get_canvass_visible_user_ids', count(*), 0 FROM public.get_canvass_visible_user_ids(auth.uid());
RESET ROLE;

-- 4. Service role (every server route): unaffected.
SELECT pg_temp.act(NULL, 'service_role', NULL);
INSERT INTO results SELECT 'service role: org users', count(*), 2 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'service role: storage', count(*), 1 FROM storage.objects WHERE name LIKE 'org/00000000-0000-0000-0000-0000000005c1/%';
RESET ROLE;

-- 5. The helper: in public, callable by authenticated, not by anon.
INSERT INTO results SELECT 'helper schema is public', count(*), 1 FROM pg_proc WHERE proname = 'mfa_level_ok' AND pronamespace = 'public'::regnamespace;
INSERT INTO results SELECT 'authenticated may execute', has_function_privilege('authenticated', 'public.mfa_level_ok()', 'EXECUTE')::int, 1;
INSERT INTO results SELECT 'anon may not execute', has_function_privilege('anon', 'public.mfa_level_ok()', 'EXECUTE')::int, 0;
INSERT INTO results SELECT 'storage.objects has the policy', count(*), 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'two_step_required';

SELECT name, got, want, CASE WHEN got = want THEN 'ok' ELSE 'FAIL' END AS r FROM results ORDER BY name;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM results WHERE got <> want) THEN RAISE EXCEPTION 'two_step_rls: assertions failed'; END IF;
  RAISE NOTICE 'REPORT (rolled back by design): all assertions passed';
END $$;
ROLLBACK;
