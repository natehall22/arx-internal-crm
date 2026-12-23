-- DB test for 202612220600 (two-step sign-in in the database). Runs on the money-suite database (prod baseline schema + every
-- pending migration, supabase/tests/money/build_db.sh). See run-two-step-rls.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
-- 202612220200 (sub links) runs its own BEGIN / COMMIT, so it is re-applied here, BEFORE this test's transaction (inside it, its
-- COMMIT would end the transaction and every later SET LOCAL ROLE would silently run as the superuser). build_db.sh applied
-- 0200 then 0600; re-applying 0200 alone and then 0600 inside the transaction keeps the 0200 → 0600 order under test.
\set has0200 `test -f supabase/migrations/202612220200_sub_portal_server_reads.sql && echo true || echo false`
\if :has0200
\i supabase/migrations/202612220200_sub_portal_server_reads.sql
\endif
BEGIN;

-- Like live: `authenticated` / `anon` have NO usage on arx_private (build_db.sh grants it after the migrations; take it back), so a
-- policy that called a helper there would fail every signed-in query.
REVOKE USAGE ON SCHEMA arx_private FROM authenticated, anon;
-- The stub's storage.objects has no grants; in live the service role reads it (BYPASSRLS).
GRANT SELECT ON storage.objects TO service_role;
-- Baseline drift: the dump's get_user_role returns the retired enum user_role_old; live's returns text (`SELECT role::TEXT ...`).
-- Make it live's shape BEFORE the migration so the migration's guard on it is exercised: keep the policies that call it.
DO $live$
DECLARE r record; stmts text[] := '{}'; st text;
BEGIN
  IF (SELECT prorettype::regtype::text FROM pg_proc WHERE oid = 'public.get_user_role(uuid)'::regprocedure) <> 'text' THEN
    FOR r IN SELECT * FROM pg_policies WHERE coalesce(qual, '') || coalesce(with_check, '') LIKE '%get_user_role%' LOOP
      stmts := stmts || format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s', r.policyname, r.schemaname, r.tablename, r.permissive, r.cmd,
        array_to_string(r.roles, ', '), CASE WHEN r.qual IS NOT NULL THEN ' USING (' || r.qual || ')' ELSE '' END,
        CASE WHEN r.with_check IS NOT NULL THEN ' WITH CHECK (' || r.with_check || ')' ELSE '' END);
    END LOOP;
    DROP FUNCTION public.get_user_role(uuid) CASCADE;
    CREATE FUNCTION public.get_user_role(user_uuid uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp' AS $b$ SELECT role::TEXT FROM users WHERE id = user_uuid; $b$;
    GRANT EXECUTE ON FUNCTION public.get_user_role(uuid) TO authenticated, service_role;
    -- live's policies compare its text result: the dump's enum casts become text casts
    FOREACH st IN ARRAY stmts LOOP EXECUTE replace(st, '::user_role_old', '::text'); END LOOP;
  END IF;
END $live$;
-- A permissive storage policy like a member bucket's, so the restrictive one has something to narrow (test only, rolled back).
GRANT SELECT, INSERT ON storage.objects TO authenticated;
CREATE POLICY two_step_test_member_files ON storage.objects FOR ALL TO authenticated USING (bucket_id = 'files') WITH CHECK (bucket_id = 'files');
-- Order with the sub-links migration: 0200 was re-applied just before BEGIN (above); 0600 follows here, so 0200 → 0600.
\if :has0200
\else
-- 0200 not in the tree yet: its exact get_user_org_id body stands in (fixture).
CREATE OR REPLACE FUNCTION public.get_user_org_id(user_uuid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ SELECT u.org_id FROM public.users u WHERE u.id = user_uuid AND (u.role::text <> 'sub' OR coalesce(u.is_super_admin, false)); $f$;
\endif
-- Then 0600 (also proves it is re-runnable).
\i supabase/migrations/202612220600_two_step_db_enforcement.sql

CREATE OR REPLACE FUNCTION pg_temp.act(p_uid uuid, p_role text, p_aal text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role, 'aal', p_aal)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  IF current_user <> p_role THEN RAISE EXCEPTION 'two_step_rls: still running as %, not % (outside the transaction?)', current_user, p_role; END IF;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act(uuid, text, text) TO PUBLIC;

INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000005a1'), ('00000000-0000-0000-0000-0000000005b1');
INSERT INTO orgs (id, name) VALUES ('00000000-0000-0000-0000-0000000005c1', 'Two Step Co');
INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000005d1'), ('00000000-0000-0000-0000-0000000005e1');
INSERT INTO users (id, org_id, role, full_name) VALUES
  ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-0000000005c1', 'setter', 'Setter (no app)'),
  ('00000000-0000-0000-0000-0000000005b1', '00000000-0000-0000-0000-0000000005c1', 'owner', 'Owner (app set up)'),
  ('00000000-0000-0000-0000-0000000005d1', '00000000-0000-0000-0000-0000000005c1', 'admin', 'Admin (app set up)'),
  ('00000000-0000-0000-0000-0000000005e1', '00000000-0000-0000-0000-0000000005c1', 'sales_manager', 'Sales manager (no app)');
INSERT INTO auth.mfa_factors (user_id, factor_type, status) VALUES
  ('00000000-0000-0000-0000-0000000005b1', 'totp', 'verified'), ('00000000-0000-0000-0000-0000000005d1', 'totp', 'verified');
INSERT INTO teams (id, org_id, name) VALUES ('00000000-0000-0000-0000-0000000005f1', '00000000-0000-0000-0000-0000000005c1', 'Team A');
INSERT INTO storage.objects (bucket_id, name) VALUES ('files', 'org/00000000-0000-0000-0000-0000000005c1/x.pdf');

DO $tx$ BEGIN
  -- A COMMIT from an included file would leave us outside the transaction: SET LOCAL would then do nothing.
  IF (SELECT count(*) FROM pg_stat_activity WHERE pid = pg_backend_pid() AND state = 'active' AND xact_start IS NOT NULL AND xact_start < statement_timestamp()) = 0 THEN
    RAISE EXCEPTION 'two_step_rls: not inside the test transaction';
  END IF;
END $tx$;
CREATE TEMP TABLE results (name text, got bigint, want bigint);
GRANT ALL ON results TO PUBLIC;

-- Did a write as <user> go through? 1 = yes, 0 = refused (an RLS error or no row changed).
CREATE OR REPLACE FUNCTION pg_temp.wrote(p_uid uuid, p_aal text, p_sql text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.act(p_uid, 'authenticated', p_aal);
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    n := 0;
  END;
  RESET ROLE;
  RETURN CASE WHEN n > 0 THEN 1 ELSE 0 END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.wrote(uuid, text, text) TO PUBLIC;

-- 1. A role with no two-step (setter, no app) at aal1: normal signed-in reads work.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005a1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'no-app aal1: own org', count(*), 1 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'no-app aal1: org users', count(*), 4 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'no-app aal1: get_user_org_id', count(*), 1 FROM (SELECT public.get_user_org_id(auth.uid()) AS o) x WHERE o IS NOT NULL;
RESET ROLE;

-- 2. Enrolled owner at aal2: normal signed-in reads work.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal2');
INSERT INTO results SELECT 'owner aal2: own org', count(*), 1 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'owner aal2: org users', count(*), 4 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
RESET ROLE;

-- 3. Enrolled owner with a password-only token (aal1): nothing, through RLS or the definer helpers.
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'owner aal1: own org', count(*), 0 FROM orgs WHERE id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'owner aal1: own profile', count(*), 0 FROM users WHERE id = auth.uid();
INSERT INTO results SELECT 'owner aal1: get_canvass_visible_user_ids', count(*), 0 FROM public.get_canvass_visible_user_ids(auth.uid());
RESET ROLE;

-- 3b. get_user_role (live's text shape, guarded by the migration).
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'owner aal1: get_user_role', count(*), 0 FROM (SELECT public.get_user_role(auth.uid()) AS r) x WHERE r IS NOT NULL;
RESET ROLE;
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005a1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'no-app aal1: get_user_role = setter', count(*), 1 FROM (SELECT public.get_user_role(auth.uid()) AS r) x WHERE r = 'setter';
RESET ROLE;
INSERT INTO results SELECT 'get_user_role returns text', (prorettype = 'text'::regtype)::int, 1 FROM pg_proc WHERE oid = 'public.get_user_role(uuid)'::regprocedure;
-- 3b'. 0600 keeps live's settings on every helper it redefines (202612220237 pinned search_path; a bare CREATE OR REPLACE drops it).
INSERT INTO results SELECT 'live settings kept: ' || p::text,
  coalesce(provolatile = 'v' AND prosecdef AND proconfig = ARRAY['search_path=public, extensions, pg_temp'], false)::int, 1
  FROM pg_proc, unnest(ARRAY['public.get_user_role(uuid)', 'public.get_sub_id_for_user(uuid)', 'public.get_canvass_visible_user_ids(uuid)']::regprocedure[]) p
  WHERE pg_proc.oid = p;

-- 3c. Writes (teams: admins and managers manage their company's teams).
INSERT INTO results SELECT 'admin aal2: insert team', pg_temp.wrote('00000000-0000-0000-0000-0000000005d1', 'aal2',
  $q$INSERT INTO teams (org_id, name) VALUES ('00000000-0000-0000-0000-0000000005c1', 'by admin aal2')$q$), 1;
INSERT INTO results SELECT 'admin aal2: update team', pg_temp.wrote('00000000-0000-0000-0000-0000000005d1', 'aal2',
  $q$UPDATE teams SET name = 'renamed aal2' WHERE id = '00000000-0000-0000-0000-0000000005f1'$q$), 1;
INSERT INTO results SELECT 'admin aal1: insert team refused', pg_temp.wrote('00000000-0000-0000-0000-0000000005d1', 'aal1',
  $q$INSERT INTO teams (org_id, name) VALUES ('00000000-0000-0000-0000-0000000005c1', 'by admin aal1')$q$), 0;
INSERT INTO results SELECT 'admin aal1: update team refused', pg_temp.wrote('00000000-0000-0000-0000-0000000005d1', 'aal1',
  $q$UPDATE teams SET name = 'renamed aal1' WHERE id = '00000000-0000-0000-0000-0000000005f1'$q$), 0;
INSERT INTO results SELECT 'no-app manager aal1: insert team', pg_temp.wrote('00000000-0000-0000-0000-0000000005e1', 'aal1',
  $q$INSERT INTO teams (org_id, name) VALUES ('00000000-0000-0000-0000-0000000005c1', 'by manager')$q$), 1;
INSERT INTO results SELECT 'no-app manager aal1: update team', pg_temp.wrote('00000000-0000-0000-0000-0000000005e1', 'aal1',
  $q$UPDATE teams SET name = 'renamed by manager' WHERE id = '00000000-0000-0000-0000-0000000005f1'$q$), 1;

-- 3d. Storage (signed in, through RLS).
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005a1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'no-app aal1: storage read', count(*), 1 FROM storage.objects WHERE bucket_id = 'files';
RESET ROLE;
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal2');
INSERT INTO results SELECT 'owner aal2: storage read', count(*), 1 FROM storage.objects WHERE bucket_id = 'files';
RESET ROLE;
SELECT pg_temp.act('00000000-0000-0000-0000-0000000005b1', 'authenticated', 'aal1');
INSERT INTO results SELECT 'owner aal1: storage read', count(*), 0 FROM storage.objects WHERE bucket_id = 'files';
RESET ROLE;
INSERT INTO results SELECT 'no-app aal1: storage upload', pg_temp.wrote('00000000-0000-0000-0000-0000000005a1', 'aal1',
  $q$INSERT INTO storage.objects (bucket_id, name) VALUES ('files', 'org/x/by-setter.pdf')$q$), 1;
INSERT INTO results SELECT 'owner aal2: storage upload', pg_temp.wrote('00000000-0000-0000-0000-0000000005b1', 'aal2',
  $q$INSERT INTO storage.objects (bucket_id, name) VALUES ('files', 'org/x/by-owner-aal2.pdf')$q$), 1;
INSERT INTO results SELECT 'owner aal1: storage upload refused', pg_temp.wrote('00000000-0000-0000-0000-0000000005b1', 'aal1',
  $q$INSERT INTO storage.objects (bucket_id, name) VALUES ('files', 'org/x/by-owner-aal1.pdf')$q$), 0;

-- 4. Service role (every server route): unaffected.
SELECT pg_temp.act(NULL, 'service_role', NULL);
INSERT INTO results SELECT 'service role: org users', count(*), 4 FROM users WHERE org_id = '00000000-0000-0000-0000-0000000005c1';
INSERT INTO results SELECT 'service role: storage', count(*), 1 FROM storage.objects WHERE name LIKE 'org/00000000-0000-0000-0000-0000000005c1/%';
RESET ROLE;

-- 5. 0600 left get_user_org_id to 0200: the sub-login guard is still there, and two-step is still enforced by the policies (section 3).
INSERT INTO results SELECT 'get_user_org_id keeps the sub guard', (position($g$role::text <> 'sub'$g$ in pg_get_functiondef('public.get_user_org_id(uuid)'::regprocedure)) > 0)::int, 1;
INSERT INTO results SELECT 'get_user_org_id not redefined by 0600', (position('mfa_level_ok' in pg_get_functiondef('public.get_user_org_id(uuid)'::regprocedure)) = 0)::int, 1;

-- 6. The helper: in public, callable by authenticated, not by anon.
INSERT INTO results SELECT 'helper schema is public', count(*), 1 FROM pg_proc WHERE proname = 'mfa_level_ok' AND pronamespace = 'public'::regnamespace;
INSERT INTO results SELECT 'authenticated may execute', has_function_privilege('authenticated', 'public.mfa_level_ok()', 'EXECUTE')::int, 1;
INSERT INTO results SELECT 'anon may not execute', has_function_privilege('anon', 'public.mfa_level_ok()', 'EXECUTE')::int, 0;
INSERT INTO results SELECT 'storage.objects has the policy', count(*), 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'two_step_required';

SELECT name, got, want, CASE WHEN got IS NOT DISTINCT FROM want THEN 'ok' ELSE 'FAIL' END AS r FROM results ORDER BY name;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM results WHERE got IS DISTINCT FROM want) THEN RAISE EXCEPTION 'two_step_rls: assertions failed'; END IF;
  RAISE NOTICE 'REPORT (rolled back by design): all assertions passed';
END $$;
ROLLBACK;
