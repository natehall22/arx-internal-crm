-- DB test for migration 202612220700_rpt_sales_change_orders ("Sold" includes signed change orders). Run by
-- supabase/tests/run-sold-change-orders.sh on the money-suite database (prod baseline schema + every pending migration) on a
-- THROWAWAY local Postgres. Everything below runs in one transaction that is rolled back.
\set ON_ERROR_STOP on
BEGIN;
-- Triggers and FKs off for seeding (a view test: only the rows matter).
SET LOCAL session_replication_role = replica;

DO $$
DECLARE
  org uuid := '11111111-0000-4000-8000-000000000001';
  other uuid := '11111111-0000-4000-8000-000000000002';
  closer uuid := '22222222-0000-4000-8000-000000000001';
  setter uuid := '22222222-0000-4000-8000-000000000002';
  opp1 uuid := '33333333-0000-4000-8000-000000000001';
  opp2 uuid := '33333333-0000-4000-8000-000000000002';
  opp3 uuid := '33333333-0000-4000-8000-000000000003';
  opp4 uuid := '33333333-0000-4000-8000-000000000004';
  opp5 uuid := '33333333-0000-4000-8000-000000000005';
  opp6 uuid := '33333333-0000-4000-8000-000000000006';
  r record; n int; v numeric;
BEGIN
  INSERT INTO public.orgs (id, name) VALUES (org, 'Test roofing'), (other, 'Other co');
  INSERT INTO public.users (id, org_id, full_name) VALUES (closer, org, 'Cara Closer'), (setter, org, 'Sam Setter');
  INSERT INTO public.opportunities (id, org_id, owner_user_id, setter_user_id) VALUES
    (opp1, org, closer, setter), (opp2, org, closer, NULL), (opp3, org, closer, NULL), (opp4, org, closer, NULL), (opp5, org, closer, NULL), (opp6, org, closer, NULL);
  INSERT INTO public.projects (id, org_id, opportunity_id) VALUES
    ('44444444-0000-4000-8000-000000000001', org, opp1), ('44444444-0000-4000-8000-000000000002', org, opp2),
    ('44444444-0000-4000-8000-000000000003', org, opp3), ('44444444-0000-4000-8000-000000000004', org, opp4),
    ('44444444-0000-4000-8000-000000000005', org, opp5), ('44444444-0000-4000-8000-000000000006', org, opp6);
  INSERT INTO public.production_jobs (id, org_id, project_id, job_number, address_text, created_by, status, cancelled_at, cancellation_reason, cancellation_notes) VALUES
    ('55555555-0000-4000-8000-000000000001', org, '44444444-0000-4000-8000-000000000001', 'T-1', '1 Main', closer, 'sold', NULL, NULL, NULL),
    ('55555555-0000-4000-8000-000000000002', org, '44444444-0000-4000-8000-000000000002', 'T-2', '2 Main', closer, 'sold', NULL, NULL, NULL),
    ('55555555-0000-4000-8000-000000000003', org, '44444444-0000-4000-8000-000000000003', 'T-3', '3 Main', closer, 'cancelled', now(), 'other', 'test'),
    ('55555555-0000-4000-8000-000000000004', org, '44444444-0000-4000-8000-000000000004', 'T-4', '4 Main', closer, 'sold', NULL, NULL, NULL),
    ('55555555-0000-4000-8000-000000000005', org, '44444444-0000-4000-8000-000000000005', 'T-5', '5 Main', closer, 'cancelled', now(), 'other', 'test'),
    ('55555555-0000-4000-8000-000000000006', org, '44444444-0000-4000-8000-000000000006', 'T-6', '6 Main', closer, 'sold', NULL, NULL, NULL);
  -- Signed agreements: opp1 Oct 10 $10,000; opp2 Nov 5 $20,000; opp3 (job cancelled -> agreement voided by the cancel); opp4 none live.
  INSERT INTO public.order_form_contracts (id, org_id, opportunity_id, customer_name, project_address, project_cost, status, agreement_type, customer_signed_at) VALUES
    ('66666666-0000-4000-8000-000000000001', org, opp1, 'A', '1 Main', 10000, 'completed', 'installation', '2026-10-10T15:00:00Z'),
    ('66666666-0000-4000-8000-000000000002', org, opp2, 'B', '2 Main', 20000, 'completed', 'installation', '2026-11-05T15:00:00Z'),
    ('66666666-0000-4000-8000-000000000003', org, opp3, 'C', '3 Main', 5000, 'voided', 'installation', '2026-11-06T15:00:00Z'),
    ('66666666-0000-4000-8000-000000000004', org, opp4, 'D', '4 Main', 7000, 'voided', 'installation', '2026-11-07T15:00:00Z'),
    -- opp5: agreement still completed although its job is cancelled (data that slipped past the cancel's void)
    ('66666666-0000-4000-8000-000000000005', org, opp5, 'E', '5 Main', 9000, 'completed', 'installation', '2026-11-08T15:00:00Z'),
    -- opp6: a voided agreement A and a live agreement B on the same deal
    ('66666666-0000-4000-8000-00000000006a', org, opp6, 'F', '6 Main', 8000, 'voided', 'installation', '2026-11-09T15:00:00Z'),
    ('66666666-0000-4000-8000-00000000006b', org, opp6, 'F', '6 Main', 8500, 'completed', 'installation', '2026-11-10T15:00:00Z');
  INSERT INTO public.job_change_orders (id, org_id, project_id, job_id, co_number, description, customer_print_name, customer_signature_data, rep_name, rep_signature_data, original_amount, updated_total, status, signed_at, customer_signed_at, created_at, token_expires_at) VALUES
    -- project CO with no job on a project whose only job is cancelled: no
    ('77777777-0000-4000-8000-000000000008', org, '44444444-0000-4000-8000-000000000005', NULL, 'CO-001', 'x', 'E', 's', 'R', 's', 9000, 9900, 'completed', '2026-12-08T12:00:00Z', '2026-12-08T12:00:00Z', '2026-12-08T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- positive CO signed in a LATER month (Dec) on the Oct sale
    ('77777777-0000-4000-8000-000000000001', org, '44444444-0000-4000-8000-000000000001', '55555555-0000-4000-8000-000000000001', 'CO-001', 'x', 'A', 's', 'R', 's', 10000, 11500, 'completed', '2026-12-01T12:00:00Z', '2026-12-02T12:00:00Z', '2026-12-01T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- negative CO in the sale's own month
    ('77777777-0000-4000-8000-000000000002', org, '44444444-0000-4000-8000-000000000002', '55555555-0000-4000-8000-000000000002', 'CO-001', 'x', 'B', 's', 'R', 's', 20000, 19941.68, 'completed', '2026-11-20T12:00:00Z', '2026-11-20T12:00:00Z', '2026-11-20T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- voided and unsigned COs never count
    ('77777777-0000-4000-8000-000000000003', org, '44444444-0000-4000-8000-000000000002', '55555555-0000-4000-8000-000000000002', 'CO-002', 'x', 'B', 's', 'R', 's', 19941.68, 25000, 'voided', '2026-12-03T12:00:00Z', '2026-12-03T12:00:00Z', '2026-12-03T12:00:00Z', '2027-01-01T00:00:00Z'),
    ('77777777-0000-4000-8000-000000000004', org, '44444444-0000-4000-8000-000000000002', '55555555-0000-4000-8000-000000000002', 'CO-003', 'x', 'B', 's', 'R', 's', 19941.68, 26000, 'pending_customer', '2026-12-04T12:00:00Z', NULL, '2026-12-04T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- a signed CO on a cancelled job: no
    ('77777777-0000-4000-8000-000000000005', org, '44444444-0000-4000-8000-000000000003', '55555555-0000-4000-8000-000000000003', 'CO-001', 'x', 'C', 's', 'R', 's', 5000, 6000, 'completed', '2026-12-05T12:00:00Z', '2026-12-05T12:00:00Z', '2026-12-05T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- a signed CO on a deal with no live agreement: no (a CO never makes a sale on its own)
    ('77777777-0000-4000-8000-000000000006', org, '44444444-0000-4000-8000-000000000004', '55555555-0000-4000-8000-000000000004', 'CO-001', 'x', 'D', 's', 'R', 's', 7000, 8000, 'completed', '2026-12-06T12:00:00Z', '2026-12-06T12:00:00Z', '2026-12-06T12:00:00Z', '2027-01-01T00:00:00Z'),
    -- a project CO with no job yet counts (same as the commission base); signed day = customer signature, else rep
    ('77777777-0000-4000-8000-000000000007', org, '44444444-0000-4000-8000-000000000001', NULL, 'CO-002', 'x', 'A', 's', 'R', 's', 11500, 11600, 'completed', '2026-12-07T12:00:00Z', NULL, '2026-12-07T12:00:00Z', '2027-01-01T00:00:00Z');

  -- Re-signed deal: agreement A was voided by signing B. A CO on A (+1,000, Dec 9) still counts, like the sale amount, Billed
  -- and commission (nothing re-points it); the CO on B (+250) counts too.
  INSERT INTO public.job_change_orders (id, org_id, project_id, job_id, co_number, description, customer_print_name, customer_signature_data, rep_name, rep_signature_data, original_amount, updated_total, status, signed_at, customer_signed_at, created_at, token_expires_at, original_contract_id) VALUES
    ('77777777-0000-4000-8000-000000000009', org, '44444444-0000-4000-8000-000000000006', '55555555-0000-4000-8000-000000000006', 'CO-001', 'x', 'F', 's', 'R', 's', 8000, 9000, 'completed', '2026-12-09T12:00:00Z', '2026-12-09T12:00:00Z', '2026-12-09T12:00:00Z', '2027-01-01T00:00:00Z', '66666666-0000-4000-8000-00000000006a'),
    ('77777777-0000-4000-8000-000000000010', org, '44444444-0000-4000-8000-000000000006', '55555555-0000-4000-8000-000000000006', 'CO-002', 'x', 'F', 's', 'R', 's', 8500, 8750, 'completed', '2026-12-09T13:00:00Z', '2026-12-09T13:00:00Z', '2026-12-09T13:00:00Z', '2027-01-01T00:00:00Z', '66666666-0000-4000-8000-00000000006b');

  -- rpt_signed_change_orders = every completed CO (8 here), with its delta and signing day; the sales filters are not in it.
  SELECT count(*) INTO n FROM public.rpt_signed_change_orders WHERE org_id = org;
  IF n <> 8 THEN RAISE EXCEPTION 'FAIL rpt_signed_change_orders rows = % (expected the 8 completed COs)', n; END IF;
  SELECT delta INTO v FROM public.rpt_signed_change_orders WHERE id = '77777777-0000-4000-8000-000000000002';
  IF v <> -58.32 THEN RAISE EXCEPTION 'FAIL delta = %', v; END IF;
  IF EXISTS (SELECT 1 FROM public.rpt_signed_change_orders WHERE id IN ('77777777-0000-4000-8000-000000000003', '77777777-0000-4000-8000-000000000004')) THEN RAISE EXCEPTION 'FAIL voided / unsigned CO in the signed view'; END IF;
  -- The two new exclusions.
  IF EXISTS (SELECT 1 FROM public.rpt_sales WHERE contract_id = '77777777-0000-4000-8000-000000000008') THEN RAISE EXCEPTION 'FAIL project CO counted on a project whose job is cancelled'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rpt_sales WHERE contract_id = '77777777-0000-4000-8000-000000000009') THEN RAISE EXCEPTION 'FAIL CO on a re-signed deal''s voided agreement dropped out of Sold'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rpt_sales WHERE contract_id = '77777777-0000-4000-8000-000000000010') THEN RAISE EXCEPTION 'FAIL CO on the live agreement is missing'; END IF;

  -- Positive CO, later month: Dec = +1,500 + 100; Oct unchanged at 10,000.
  SELECT COALESCE(SUM(amount), 0) INTO v FROM public.rpt_sales WHERE org_id = org AND signed_at >= '2026-10-01' AND signed_at < '2026-11-01';
  IF v <> 10000 THEN RAISE EXCEPTION 'FAIL Oct sold = % (expected 10000: the original month is never restated)', v; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO v FROM public.rpt_sales WHERE org_id = org AND signed_at >= '2026-12-01' AND signed_at < '2027-01-01';
  IF v <> 2850 THEN RAISE EXCEPTION 'FAIL Dec sold = % (expected 2850: +1500 CO-001, +100 project CO, +1000 and +250 on the re-signed deal; voided, unsigned, cancelled-job, cancelled-project and no-sale COs never count)', v; END IF;
  -- Negative CO, same month: Nov = 20,000 - 58.32.
  SELECT COALESCE(SUM(amount), 0) INTO v FROM public.rpt_sales WHERE org_id = org AND signed_at >= '2026-11-01' AND signed_at < '2026-12-01';
  IF v <> 37441.68 THEN RAISE EXCEPTION 'FAIL Nov sold = % (expected 37441.68: 20,000 - 58.32 + the opp5 and opp6 agreements 9,000 + 8,500)', v; END IF;
  -- Day signed = the customer's signature (Dec 2), not the rep's (Dec 1).
  SELECT signed_at INTO r FROM public.rpt_sales WHERE contract_id = '77777777-0000-4000-8000-000000000001';
  IF r.signed_at <> '2026-12-02T12:00:00Z'::timestamptz THEN RAISE EXCEPTION 'FAIL CO day signed = %', r.signed_at; END IF;
  -- Rep credit: the deal's closer and setter, flagged as a change order, address from the agreement.
  SELECT * INTO r FROM public.rpt_sales WHERE contract_id = '77777777-0000-4000-8000-000000000001';
  IF r.closer_user_id <> closer OR r.setter_user_id IS DISTINCT FROM setter OR r.closer <> 'Cara Closer' OR r.agreement_type <> 'change_order'
     OR r.is_change_order IS NOT TRUE OR r.is_soft_wash OR r.address <> '1 Main' OR r.opportunity_id <> opp1 THEN
    RAISE EXCEPTION 'FAIL CO credit row: %', row_to_json(r);
  END IF;
  -- Agreements are not change orders.
  SELECT count(*) INTO n FROM public.rpt_sales WHERE org_id = org AND agreement_type = 'installation' AND is_change_order IS NOT FALSE;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL agreements flagged as change orders: %', n; END IF;
  -- Exactly 5 CO rows, never for the voided / unsigned / cancelled / no-sale ones.
  SELECT count(*) INTO n FROM public.rpt_sales WHERE org_id = org AND is_change_order;
  IF n <> 5 THEN RAISE EXCEPTION 'FAIL change-order rows = % (expected 5)', n; END IF;
  -- Close rate's is_sold is unchanged: opp4 (CO, no live agreement) is NOT sold.
  IF (SELECT is_sold FROM public.rpt_opportunities WHERE opportunity_id = opp4) THEN RAISE EXCEPTION 'FAIL a CO made a deal sold'; END IF;
  IF NOT (SELECT is_sold FROM public.rpt_opportunities WHERE opportunity_id = opp1) THEN RAISE EXCEPTION 'FAIL opp1 should be sold'; END IF;
  -- Company scope: nothing leaks into the other company.
  SELECT count(*) INTO n FROM public.rpt_sales WHERE org_id = other;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL other company sees % rows', n; END IF;
  RAISE NOTICE 'view assertions passed';
END $$;

-- The migration is re-runnable.
\i supabase/migrations/202612220700_rpt_sales_change_orders.sql
DO $$ BEGIN
  IF (SELECT count(*) FROM public.rpt_sales WHERE is_change_order) <> 5 THEN RAISE EXCEPTION 'FAIL after re-run'; END IF;
  IF has_table_privilege('anon', 'public.rpt_signed_change_orders', 'SELECT') OR has_table_privilege('authenticated', 'public.rpt_signed_change_orders', 'SELECT') THEN RAISE EXCEPTION 'FAIL anon/authenticated can read rpt_signed_change_orders'; END IF;
  -- Grants (checked after a run of the migration itself: build_db.sh grants the API roles everything at the end, as Supabase does):
  -- anon / authenticated have nothing; service_role reads it.
  IF has_table_privilege('anon', 'public.rpt_sales', 'SELECT') OR has_table_privilege('authenticated', 'public.rpt_sales', 'SELECT') THEN RAISE EXCEPTION 'FAIL anon/authenticated can read rpt_sales'; END IF;
  IF NOT has_table_privilege('service_role', 'public.rpt_sales', 'SELECT') THEN RAISE EXCEPTION 'FAIL service_role cannot read rpt_sales'; END IF;
  RAISE NOTICE 're-run assertions passed';
END $$;
-- Columns before the new one keep their order and types (CREATE OR REPLACE would have refused otherwise; checked anyway).
DO $$ DECLARE cols text; BEGIN
  SELECT string_agg(attname, ',' ORDER BY attnum) INTO cols FROM pg_attribute WHERE attrelid = 'public.rpt_sales'::regclass AND attnum > 0 AND NOT attisdropped;
  IF cols <> 'org_id,contract_id,agreement_type,signed_at,address,amount,payment_method,opportunity_id,closer_user_id,closer,setter_user_id,setter,job_source,is_self_generated,is_soft_wash,is_change_order' THEN
    RAISE EXCEPTION 'FAIL columns: %', cols;
  END IF;
  RAISE NOTICE 'column assertions passed';
END $$;
ROLLBACK;

-- The rollback file restores the exact old shape (in its own transaction; the database is thrown away after).
\i supabase/data-fixes/2026-12-22_rpt_sales_change_orders_ROLLBACK.sql
DO $$ DECLARE cols text; BEGIN
  SELECT string_agg(attname, ',' ORDER BY attnum) INTO cols FROM pg_attribute WHERE attrelid = 'public.rpt_sales'::regclass AND attnum > 0 AND NOT attisdropped;
  IF cols <> 'org_id,contract_id,agreement_type,signed_at,address,amount,payment_method,opportunity_id,closer_user_id,closer,setter_user_id,setter,job_source,is_self_generated,is_soft_wash' THEN
    RAISE EXCEPTION 'FAIL rollback columns: %', cols;
  END IF;
  IF has_table_privilege('anon', 'public.rpt_sales', 'SELECT') OR has_table_privilege('authenticated', 'public.rpt_opportunities', 'SELECT') THEN RAISE EXCEPTION 'FAIL rollback left anon/authenticated grants'; END IF;
  IF NOT has_table_privilege('service_role', 'public.rpt_opportunities', 'SELECT') THEN RAISE EXCEPTION 'FAIL rollback lost service_role'; END IF;
  IF to_regclass('public.rpt_signed_change_orders') IS NOT NULL THEN RAISE EXCEPTION 'FAIL rollback left rpt_signed_change_orders'; END IF;
  RAISE NOTICE 'rollback assertions passed';
END $$;
