-- DB test for 202612220200 (sub portal server reads + the sub deny). Runs on the money-suite database (prod baseline schema + every
-- pending migration, supabase/tests/money/build_db.sh), i.e. against prod's real policy set. See run-sub-login-deny.sh.
-- One transaction, rolled back.
\set ON_ERROR_STOP 1
BEGIN;

-- Baseline drift (same fix as rls_lockdown.test.sql): the dump's get_user_role returns the retired enum user_role_old; prod's returns text.
DO $d$ BEGIN
  IF (SELECT prorettype::regtype::text FROM pg_proc WHERE proname = 'get_user_role' AND pronamespace = 'public'::regnamespace) = 'user_role_old' THEN
    EXECUTE $f$CREATE OR REPLACE FUNCTION public.get_user_role(user_uuid uuid) RETURNS public.user_role_old LANGUAGE sql SECURITY DEFINER AS $b$
      SELECT CASE WHEN role::text = ANY (enum_range(NULL::public.user_role_old)::text[]) THEN role::text::public.user_role_old END FROM users WHERE id = user_uuid $b$$f$;
  END IF;
END $d$;

CREATE OR REPLACE FUNCTION pg_temp.act(p_uid uuid, p_role text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act(uuid, text) TO PUBLIC;
CREATE OR REPLACE FUNCTION pg_temp.count_as(p_uid uuid, p_role text, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.act(p_uid, p_role);
  EXECUTE p_sql INTO n;
  RESET ROLE; RETURN n;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(p_uid uuid, p_role text, p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.act(p_uid, p_role);
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE; RETURN true;
  END;
  RESET ROLE; RETURN false;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.rows_changed(p_uid uuid, p_role text, p_sql text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.act(p_uid, p_role);
  EXECUTE p_sql; GET DIAGNOSTICS n = ROW_COUNT;
  RESET ROLE; RETURN n;
END $$;

-- Server write (table owner, no JWT): clears the claims a previous act() left in the transaction.
CREATE OR REPLACE FUNCTION pg_temp.as_server(p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE p_sql;
END $$;

-- ── Seed (table owner, no JWT; the guard lets the server set the sub role and the link) ──
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-00000000aaa1'), ('00000000-0000-0000-0000-00000000aaa2'), ('00000000-0000-0000-0000-00000000aaa3'), ('00000000-0000-0000-0000-00000000aaa4');
INSERT INTO orgs (id, name) VALUES ('00000000-0000-0000-0000-0000000000a1', 'A Co');
INSERT INTO users (id, org_id, role, full_name) VALUES
  ('00000000-0000-0000-0000-00000000aaa1', '00000000-0000-0000-0000-0000000000a1', 'admin', 'Admin A'),
  ('00000000-0000-0000-0000-00000000aaa2', '00000000-0000-0000-0000-0000000000a1', 'operations', 'Ops A (also a sub contact)'),
  ('00000000-0000-0000-0000-00000000aaa3', '00000000-0000-0000-0000-0000000000a1', 'sub', 'Sub login A'),
  ('00000000-0000-0000-0000-00000000aaa4', '00000000-0000-0000-0000-0000000000a1', 'sales_rep', 'Rep A');
INSERT INTO sub_contractors (id, org_id, company_name, user_id) VALUES
  ('00000000-0000-0000-0000-0000000005b1', '00000000-0000-0000-0000-0000000000a1', 'Green Team', '00000000-0000-0000-0000-00000000aaa3'),
  ('00000000-0000-0000-0000-0000000005b2', '00000000-0000-0000-0000-0000000000a1', 'Ops Crew', '00000000-0000-0000-0000-00000000aaa2');
INSERT INTO customers (id, org_id, name) VALUES ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a1', 'Pat');
INSERT INTO leads (id, org_id, homeowner_name) VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', 'Pat');
INSERT INTO projects (id, org_id) VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO production_jobs (id, org_id, created_by, address_text, job_number, assigned_sub_id, customer_id, project_id)
  VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000aaa1', '1 Main', '26-9101', '00000000-0000-0000-0000-0000000005b1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1');

DO $t$
DECLARE
  admin_a constant uuid := '00000000-0000-0000-0000-00000000aaa1';
  ops_sub constant uuid := '00000000-0000-0000-0000-00000000aaa2';
  sub_a constant uuid := '00000000-0000-0000-0000-00000000aaa3';
  rep_a constant uuid := '00000000-0000-0000-0000-00000000aaa4';
  org_a constant text := '00000000-0000-0000-0000-0000000000a1';
BEGIN
  -- D1 the root helper: a sub-only login has no company; staff (even one linked as a sub contact) keep theirs
  ASSERT get_user_org_id(sub_a) IS NULL, 'D1 sub-only login gets no company from get_user_org_id';
  ASSERT get_user_org_id(admin_a)::text = org_a, 'D1 admin unchanged';
  ASSERT get_user_org_id(ops_sub)::text = org_a, 'D1 staff linked as a sub contact unchanged';
  ASSERT get_user_org_id(rep_a)::text = org_a, 'D1 rep unchanged';

  -- D2 the sub login reads nothing on a sample of broad company tables (get_user_org_id and users-subquery policies alike)
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM production_jobs') = 0, 'D2 sub: no jobs (even its own assigned job)';
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM customers') = 0, 'D2 sub: no customers';
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM leads') = 0, 'D2 sub: no leads';
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM users') = 0, 'D2 sub: no users (not even its own row)';
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM sub_contractors') = 0, 'D2 sub: no sub companies';
  ASSERT pg_temp.count_as(sub_a, 'authenticated', 'SELECT count(*) FROM orgs') <= 1, 'D2 sub: orgs read is not widened';
  ASSERT pg_temp.rows_changed(sub_a, 'authenticated', 'UPDATE customers SET name = ''x''') = 0, 'D2 sub: cannot edit customers';

  -- D3 staff are unaffected
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM production_jobs') = 1, 'D3 admin still sees the job';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM customers') = 1, 'D3 admin still sees the customer';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM leads') = 1, 'D3 admin still sees the lead';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM users') = 4, 'D3 admin still sees the company users';
  ASSERT pg_temp.count_as(ops_sub, 'authenticated', 'SELECT count(*) FROM production_jobs') = 1, 'D3 staff linked as a sub contact is NOT locked out';
  ASSERT pg_temp.count_as(ops_sub, 'authenticated', 'SELECT count(*) FROM customers') = 1, 'D3 staff linked as a sub contact still reads customers';
  ASSERT pg_temp.count_as(ops_sub, 'authenticated', 'SELECT count(*) FROM users') = 4, 'D3 staff linked as a sub contact still reads users';

  -- D4 the server (service role) is unaffected: the portal reads through it
  ASSERT pg_temp.count_as(NULL, 'service_role', 'SELECT count(*) FROM production_jobs') = 1, 'D4 service role reads the job';

  -- D5 nobody links a login to a sub company or hands out the sub role from a browser token
  ASSERT pg_temp.refused(admin_a, 'authenticated', format($$UPDATE sub_contractors SET user_id = %L WHERE id = '00000000-0000-0000-0000-0000000005b2'$$, rep_a)), 'D5 admin JWT cannot link a sub login';
  ASSERT pg_temp.refused(admin_a, 'authenticated', format($$INSERT INTO sub_contractors (org_id, company_name, user_id) VALUES (%L, 'New', %L)$$, org_a, rep_a)), 'D5 admin JWT cannot insert a linked sub';
  ASSERT NOT pg_temp.refused(admin_a, 'authenticated', format($$INSERT INTO sub_contractors (org_id, company_name) VALUES (%L, 'Plain sub')$$, org_a)), 'D5 admin JWT still adds an unlinked sub';
  ASSERT pg_temp.rows_changed(NULL, 'service_role', format($$UPDATE sub_contractors SET user_id = NULL WHERE id = '00000000-0000-0000-0000-0000000005b2'$$)) = 1, 'D5 the server can';

  -- D6 the old sub rules are gone
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'Subs can %'), 'D6 no "Subs can …" rule left';
  ASSERT (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'sub_user_deny' AND permissive = 'RESTRICTIVE') = 11, 'D6 eleven restrictive sub denies';

  -- D7 202612220300 redefines get_user_org_id after this file (adds the inactive guard). Its body must keep 0200's sub guard,
  -- STABLE and the pinned search_path (production applied 0200 -> 0237 -> 0300; run-sub-login-deny.sh re-applies 0200, 0300, 0600 in
  -- that order before this test). D1 above already proves the sub guard survived; this adds the inactive guard and the shape.
  ASSERT (SELECT provolatile = 's' AND prosecdef AND proconfig = ARRAY['search_path=public, pg_temp']
          FROM pg_proc WHERE oid = 'public.get_user_org_id(uuid)'::regprocedure), 'D7 get_user_org_id is STABLE SECURITY DEFINER, search_path public, pg_temp';
  PERFORM pg_temp.as_server($$UPDATE users SET active = false WHERE id = '00000000-0000-0000-0000-00000000aaa4'$$);
  ASSERT get_user_org_id(rep_a) IS NULL, 'D7 inactive person gets no company from get_user_org_id';
  ASSERT pg_temp.count_as(rep_a, 'authenticated', 'SELECT count(*) FROM customers') = 0, 'D7 inactive person reads no customers';
  ASSERT get_user_org_id(sub_a) IS NULL, 'D7 sub-only login still gets no company after 0300';
  ASSERT get_user_org_id(admin_a)::text = org_a, 'D7 active admin unchanged';
  ASSERT get_user_org_id(ops_sub)::text = org_a, 'D7 active staff linked as a sub contact unchanged';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM customers') = 1, 'D7 active admin still reads customers';
  PERFORM pg_temp.as_server($$UPDATE users SET active = true WHERE id = '00000000-0000-0000-0000-00000000aaa4'$$);
  ASSERT get_user_org_id(rep_a)::text = org_a, 'D7 reactivated person gets the company back';
  RESET ROLE;
  RAISE NOTICE 'REPORT (rolled back by design): all assertions passed';
END $t$;

ROLLBACK;
