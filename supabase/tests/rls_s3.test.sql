-- DB test for 202612220237 (security batch S3). Runs on the money-suite database (prod baseline + every pending migration,
-- supabase/tests/money/build_db.sh). One transaction, rolled back. See run-rls-s3.sh.
\set ON_ERROR_STOP 1
BEGIN;

-- build_db.sh re-grants EXECUTE on every public function to anon/authenticated after the migrations; put back what section 4 revoked.
REVOKE EXECUTE ON FUNCTION public.org_id_for_subdomain(text), public.company_subdomain_for_alias(text) FROM anon, authenticated, public;

-- Baseline drift: the dump's get_user_role is declared to return the retired enum user_role_old while users.role is now
-- user_role (prod's returns text: `SELECT role::TEXT ...`). Keep the dump's signature, make the body work like prod's.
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
CREATE OR REPLACE FUNCTION pg_temp.count_as(p_uid uuid, p_role text, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.act(p_uid, p_role);
  EXECUTE p_sql INTO n;
  RESET ROLE; RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.refused(uuid, text, text), pg_temp.rows_changed(uuid, text, text), pg_temp.count_as(uuid, text, text) TO PUBLIC;

-- ── Seed (no JWT) ── company A: admin, regional manager, two closers, setter. company B: admin.
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-00000000a0a0'), ('00000000-0000-0000-0000-00000000a0b0'), ('00000000-0000-0000-0000-00000000a0c0'),
  ('00000000-0000-0000-0000-00000000a0c1'), ('00000000-0000-0000-0000-00000000a0d0'), ('00000000-0000-0000-0000-00000000b0a0');
INSERT INTO orgs (id, name) VALUES ('00000000-0000-0000-0000-0000000000a1', 'A Co'), ('00000000-0000-0000-0000-0000000000b1', 'B Co');
INSERT INTO users (id, org_id, role, full_name) VALUES
  ('00000000-0000-0000-0000-00000000a0a0', '00000000-0000-0000-0000-0000000000a1', 'admin', 'Admin A'),
  ('00000000-0000-0000-0000-00000000a0b0', '00000000-0000-0000-0000-0000000000a1', 'regional_manager', 'Manager A'),
  ('00000000-0000-0000-0000-00000000a0c0', '00000000-0000-0000-0000-0000000000a1', 'closer', 'Closer A'),
  ('00000000-0000-0000-0000-00000000a0c1', '00000000-0000-0000-0000-0000000000a1', 'closer', 'Closer A2'),
  ('00000000-0000-0000-0000-00000000a0d0', '00000000-0000-0000-0000-0000000000a1', 'setter', 'Setter A'),
  ('00000000-0000-0000-0000-00000000b0a0', '00000000-0000-0000-0000-0000000000b1', 'admin', 'Admin B');
-- Customers: c1 (closer A's deal), c2 (closer A2's deal), c3 (a job closer A sold, no deal), c4 (closer A was the appointment canvasser)
INSERT INTO customers (id, org_id) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO opportunities (id, org_id, owner_user_id, customer_id) VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0c0', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0c1', '00000000-0000-0000-0000-0000000000c2'),
  ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0c1', '00000000-0000-0000-0000-0000000000c4');
INSERT INTO projects (id, org_id) VALUES ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO production_jobs (id, org_id, address_text, job_number, customer_id, salesperson_id, project_id, created_by)
  VALUES ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000a1', '3 Main', '26-9003', '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-00000000a0c0', '00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-00000000a0a0');
INSERT INTO leads (id, org_id, owner_user_id) VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0d0');
INSERT INTO scheduled_appointments (id, org_id, scheduled_for, lead_id, opportunity_id, closer_user_id, canvasser_user_id) VALUES
  ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000a1', now() + interval '3 days', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-00000000a0c1', '00000000-0000-0000-0000-00000000a0c0');
-- c5: closer A2's deal, but closer A wrote the proposal on it (closer_own_deals parity: the proposal creator sees the deal and customer)
INSERT INTO customers (id, org_id) VALUES ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO opportunities (id, org_id, owner_user_id, customer_id)
  VALUES ('00000000-0000-0000-0000-0000000000e5', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0c1', '00000000-0000-0000-0000-0000000000c5');
INSERT INTO proposals (id, org_id, created_by, customer_name, customer_address, proposal_number, opportunity_id)
  VALUES ('00000000-0000-0000-0000-0000000000a7', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0c0', 'Pat', '5 Main', 'P-9005', '00000000-0000-0000-0000-0000000000e5');
INSERT INTO lead_sources (id, org_id, name, source_type) VALUES ('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000a1', 'Web', 'website');

DO $t$
DECLARE
  admin_a constant uuid := '00000000-0000-0000-0000-00000000a0a0';
  mgr_a constant uuid := '00000000-0000-0000-0000-00000000a0b0';
  closer_a constant uuid := '00000000-0000-0000-0000-00000000a0c0';
  closer_a2 constant uuid := '00000000-0000-0000-0000-00000000a0c1';
  setter_a constant uuid := '00000000-0000-0000-0000-00000000a0d0';
  admin_b constant uuid := '00000000-0000-0000-0000-00000000b0a0';
  org_a constant text := '00000000-0000-0000-0000-0000000000a1';
BEGIN
  -- H3 pay credit: no member rewrites attribution or deletes appointments, admins included (the server does it)
  ASSERT pg_temp.rows_changed(setter_a, 'authenticated', format($$UPDATE leads SET owner_user_id = %L, ownership_reassigned_at = now()$$, setter_a)) = 0, 'H3 lead credit cannot be claimed';
  ASSERT pg_temp.rows_changed(admin_a, 'authenticated', $$UPDATE leads SET closer_user_id = NULL$$) = 0, 'H3 admin JWT cannot rewrite lead credit either';
  ASSERT pg_temp.rows_changed(admin_a, 'authenticated', $$DELETE FROM leads$$) = 0, 'H3 leads cannot be deleted through the API';
  ASSERT pg_temp.rows_changed(closer_a, 'authenticated', format($$UPDATE scheduled_appointments SET closer_user_id = %L$$, closer_a)) = 0, 'H3 appointment credit cannot be moved';
  ASSERT pg_temp.rows_changed(closer_a, 'authenticated', $$DELETE FROM scheduled_appointments$$) = 0, 'H3 appointments cannot be deleted';
  ASSERT pg_temp.rows_changed(closer_a, 'authenticated', format($$UPDATE projects SET owner_user_id = %L$$, closer_a)) = 0, 'H3 project owner cannot be moved';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND permissive = 'PERMISSIVE' AND cmd IN ('UPDATE', 'DELETE', 'ALL')
                      AND tablename IN ('leads', 'scheduled_appointments', 'close_appointments', 'inspection_results')), 'H3 no member UPDATE/DELETE/ALL left';
  -- reads unchanged for the people who had them
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM scheduled_appointments') = 1, 'H3 admin still reads appointments';
  ASSERT pg_temp.count_as(closer_a2, 'authenticated', 'SELECT count(*) FROM scheduled_appointments') = 1, 'H3 closer still reads appointments (no closer limit here)';
  ASSERT pg_temp.count_as(setter_a, 'authenticated', 'SELECT count(*) FROM leads') = 1, 'H3 setter still reads own lead';
  -- INSERT kept for leads (canvass CSV import with the user token)
  ASSERT NOT pg_temp.refused(setter_a, 'authenticated', format($$INSERT INTO leads (org_id, owner_user_id) VALUES (%L, %L)$$, org_a, setter_a)), 'H3 lead insert still allowed';

  -- H4 payroll / money writers: no member write policy at all
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('payroll_bonus_lines', 'commissions', 'production_jobs')
                      AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')), 'H4 no member writes on payroll_bonus_lines / commissions / production_jobs';
  ASSERT pg_temp.rows_changed(admin_a, 'authenticated', $$UPDATE production_jobs SET sale_amount = 1$$) = 0, 'H4 admin JWT cannot change a sale amount';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM production_jobs') = 1, 'H4 admin still reads jobs';

  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('commissions', 'production_jobs', 'referrals') AND policyname LIKE '%(read)'),
    'H4 no redundant read copies where a broader SELECT exists';

  -- M2 customers / price books
  ASSERT pg_temp.rows_changed(closer_a, 'authenticated', $$UPDATE customers SET tax_exempt = true$$) = 0, 'M2 nobody makes a customer tax exempt through the API';
  ASSERT pg_temp.refused(closer_a, 'authenticated', format($$INSERT INTO customers (org_id, tax_exempt) VALUES (%L, true)$$, org_a)), 'M2 customer insert refused';
  ASSERT pg_temp.refused(mgr_a, 'authenticated', format($$INSERT INTO pricebooks (org_id, name) VALUES (%L, 'x')$$, org_a)), 'M2 price book insert refused';

  -- M1 closers: own customers and deals only; everyone else unchanged
  ASSERT pg_temp.count_as(closer_a, 'authenticated', 'SELECT count(*) FROM customers') = 4, 'M1 closer A sees c1 (deal), c3 (sold job), c4 (canvasser), c5 (wrote the proposal)';
  ASSERT pg_temp.count_as(closer_a, 'authenticated', $$SELECT count(*) FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c2'$$) = 0, 'M1 not another rep''s customer';
  ASSERT pg_temp.count_as(closer_a2, 'authenticated', 'SELECT count(*) FROM customers') = 3, 'M1 closer A2 sees c2, c4, c5';
  ASSERT pg_temp.count_as(closer_a, 'authenticated', 'SELECT count(*) FROM opportunities') = 3, 'M1 closer A sees own deal, the one they canvassed, the one they wrote a proposal on';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM customers') = 5, 'M1 admin sees all';
  ASSERT pg_temp.count_as(mgr_a, 'authenticated', 'SELECT count(*) FROM opportunities') = 4, 'M1 manager sees all deals';
  ASSERT pg_temp.count_as(admin_b, 'authenticated', 'SELECT count(*) FROM customers') = 0, 'M1 other company still nothing';

  -- M3 "view" policies are read-only
  ASSERT pg_temp.refused(closer_a, 'authenticated', format($$INSERT INTO teams (org_id, name) VALUES (%L, 'x')$$, org_a)), 'M3 closer cannot create a team';
  ASSERT pg_temp.refused(closer_a, 'authenticated', format($$INSERT INTO adder_categories (org_id, name) VALUES (%L, 'x')$$, org_a)), 'M3 closer cannot add an adder category';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname ILIKE '%view%' AND cmd <> 'SELECT'
                      AND tablename IN ('regions', 'teams', 'dashboard_settings', 'appointment_types', 'adder_categories', 'custom_reports', 'inspection_status_updates')), 'M3 no view-named write policy';

  -- M4 / M5
  ASSERT pg_temp.refused(closer_a, 'authenticated', format($$INSERT INTO referrals (org_id, referrer_customer_id, referred_name, status, bonus_amount) VALUES (%L, '00000000-0000-0000-0000-0000000000c1', 'x', 'paid', 500)$$, org_a)), 'M4 no pre-approved referral';
  ASSERT pg_temp.refused(closer_a, 'authenticated', format($$INSERT INTO notifications (org_id, recipient_user_id, type, title, link_url) VALUES (%L, %L, 'x', 'x', 'https://evil.example')$$, org_a, admin_a)), 'M5 no notification to someone else';

  -- M6 lead source token: admins / owners only
  ASSERT pg_temp.count_as(mgr_a, 'authenticated', 'SELECT count(*) FROM lead_sources') = 0, 'M6 manager cannot read the token row';
  ASSERT pg_temp.count_as(closer_a, 'authenticated', 'SELECT count(*) FROM lead_sources') = 0, 'M6 closer cannot read it';
  ASSERT pg_temp.count_as(admin_a, 'authenticated', 'SELECT count(*) FROM lead_sources') = 1, 'M6 admin can';
  ASSERT pg_temp.rows_changed(admin_a, 'authenticated', $$UPDATE lead_sources SET webhook_token = 'x'$$) = 0, 'M6 nobody writes it through the API';

  -- L1 host lookups: server only
  ASSERT pg_temp.refused(NULL, 'anon', $$SELECT public.org_id_for_subdomain('a')$$), 'L1 anon cannot enumerate org ids';
  ASSERT pg_temp.refused(closer_a, 'authenticated', $$SELECT public.company_subdomain_for_alias('a')$$), 'L1 nor a signed-in user';
  ASSERT NOT pg_temp.refused(NULL, 'service_role', $$SELECT public.org_id_for_subdomain('a')$$), 'L1 the server can';

  -- L4 search_path pinned on the RLS helpers
  ASSERT (SELECT proconfig::text FROM pg_proc WHERE oid = 'public.get_user_org_id(uuid)'::regprocedure) LIKE '%search_path=public, extensions, pg_temp%', 'L4 get_user_org_id pinned';
END $t$;

SELECT 'REPORT (rolled back by design): all assertions passed' AS report;
ROLLBACK;
