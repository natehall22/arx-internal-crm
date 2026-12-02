-- DB test for migration 202612030011 (lot_small_order_sync): a minimal copy of the tables it touches, then the real function.
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF; END $$;
CREATE TABLE production_jobs (id uuid PRIMARY KEY, org_id uuid NOT NULL);
CREATE TABLE pricebook_items (id uuid PRIMARY KEY, org_id uuid NOT NULL);
CREATE TABLE lot_work_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL, job_id uuid NOT NULL, item_id uuid NULL,
  description text NOT NULL, unit text NULL, qty numeric(10,2) NOT NULL, unit_price_cents integer NOT NULL, list_price_cents integer NULL,
  taxable boolean NOT NULL DEFAULT false, line_date date NOT NULL, added_by uuid NULL, invoice_id uuid NULL, removed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), auto_kind text NULL, price_reason text NULL
);
CREATE UNIQUE INDEX lot_work_lines_small_order_once ON lot_work_lines (org_id, job_id, item_id) WHERE auto_kind = 'small_order' AND removed_at IS NULL;
INSERT INTO pricebook_items VALUES ('bbbbbbbb-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111'), ('bbbbbbbb-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222');
INSERT INTO production_jobs VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111'), ('aaaaaaaa-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111');
\i supabase/migrations/202612030011_lot_small_order_sync.sql
\i supabase/migrations/202612030021_lot_small_order_keep_edit.sql

\set org '11111111-1111-4111-8111-111111111111'
\set job '''aaaaaaaa-0000-4000-8000-000000000001'''
\set item '''bbbbbbbb-0000-4000-8000-000000000001'''
CREATE FUNCTION pg_temp.sync(p_below numeric) RETURNS text LANGUAGE sql AS $$
  SELECT lot_small_order_sync_v2('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', p_below, CASE WHEN p_below IS NULL THEN NULL ELSE 7500 END, 'Small order charge', true, NULL) $$;
CREATE FUNCTION pg_temp.live_autos() RETURNS int LANGUAGE sql AS $$ SELECT count(*)::int FROM lot_work_lines WHERE auto_kind = 'small_order' AND removed_at IS NULL $$;
DO $$
DECLARE r text;
BEGIN
  -- nothing yet: no charge
  ASSERT pg_temp.sync(5) = 'none', 'empty lot';
  INSERT INTO lot_work_lines (org_id, job_id, item_id, description, qty, unit_price_cents, line_date)
    VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'Sod', 2, 20000, '2026-12-01');
  ASSERT pg_temp.sync(5) = 'added', 'small total adds a charge';
  ASSERT pg_temp.sync(5) = 'updated' AND pg_temp.live_autos() = 1, 'a second call never makes a second charge';
  INSERT INTO lot_work_lines (org_id, job_id, item_id, description, qty, unit_price_cents, line_date)
    VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'Sod', 3, 20000, '2026-12-02');
  ASSERT pg_temp.sync(5) = 'removed' AND pg_temp.live_autos() = 0, 'at the minimum the charge goes away';
  UPDATE lot_work_lines SET qty = 1 WHERE auto_kind IS NULL AND line_date = '2026-12-02';
  ASSERT pg_temp.sync(5) = 'added', 'back below: the charge returns';
  -- an edited amount (reason + differs from the price book) survives a re-sync; the price book amount and label still follow
  UPDATE lot_work_lines SET unit_price_cents = 5000, price_reason = 'builder rate' WHERE auto_kind = 'small_order' AND removed_at IS NULL;
  ASSERT pg_temp.sync(5) = 'updated', 'a re-sync of an edited charge';
  ASSERT (SELECT unit_price_cents FROM lot_work_lines WHERE auto_kind = 'small_order' AND removed_at IS NULL) = 5000, 'the edited amount is kept';
  ASSERT (SELECT list_price_cents FROM lot_work_lines WHERE auto_kind = 'small_order' AND removed_at IS NULL) = 7500, 'the price book amount follows';
  UPDATE lot_work_lines SET unit_price_cents = 7500, price_reason = NULL WHERE auto_kind = 'small_order' AND removed_at IS NULL; -- moved back to the price book
  -- an invoiced charge stays as billed
  UPDATE lot_work_lines SET invoice_id = gen_random_uuid() WHERE auto_kind = 'small_order';
  UPDATE lot_work_lines SET qty = 9 WHERE auto_kind IS NULL AND line_date = '2026-12-02';
  ASSERT pg_temp.sync(5) = 'none' OR pg_temp.sync(5) = 'billed', 'an invoiced charge is not touched';
  ASSERT (SELECT count(*) FROM lot_work_lines WHERE auto_kind = 'small_order' AND removed_at IS NULL AND invoice_id IS NOT NULL) = 1, 'invoiced charge kept';
  -- the rule removed from the item
  DELETE FROM lot_work_lines WHERE auto_kind = 'small_order';
  UPDATE lot_work_lines SET qty = 1;
  ASSERT pg_temp.sync(5) = 'added';
  ASSERT pg_temp.sync(NULL) = 'removed', 'no rule: no charge';
  -- another company's job is refused
  BEGIN
    PERFORM lot_small_order_sync_v2('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 5, 7500, 'x', true, NULL);
    RAISE EXCEPTION 'should have been refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- another company's price-book item is refused
  BEGIN
    PERFORM lot_small_order_sync_v2('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 5, 7500, 'x', true, NULL);
    RAISE EXCEPTION 'should have been refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
DELETE FROM lot_work_lines;
SELECT 'sequential assertions passed' AS ok;
