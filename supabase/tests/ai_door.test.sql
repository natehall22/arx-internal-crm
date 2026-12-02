-- DB test for the AI door spend ledger (migration 202612020110). Run by supabase/tests/run-ai-door.sh on a THROWAWAY
-- local Postgres (drops schema public). Minimal stubs stand in for the tables the migration references.
\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS arx_private CASCADE;
CREATE SCHEMA public;
CREATE SCHEMA arx_private;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.orgs (id uuid PRIMARY KEY, timezone text);
CREATE TABLE public.users (id uuid PRIMARY KEY);
-- stub with the same contract as 202611230010: the company's calendar day of an instant
CREATE FUNCTION arx_private.org_date(p_org uuid, p_ts timestamptz) RETURNS date LANGUAGE sql STABLE AS
$$ SELECT (p_ts AT TIME ZONE coalesce((SELECT timezone FROM public.orgs WHERE id = p_org), 'UTC'))::date $$;
CREATE TABLE public.ai_audit_log (
  id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES public.orgs(id), user_id uuid, client_id text, tool text NOT NULL,
  record_ids text[] NOT NULL DEFAULT '{}', result text NOT NULL, args_hash text, detail text, created_at timestamptz NOT NULL DEFAULT now()
);

\i supabase/migrations/202612020110_ai_door.sql
-- re-runnable
\i supabase/migrations/202612020110_ai_door.sql

INSERT INTO public.orgs VALUES ('aaaaaaaa-0000-4000-8000-0000000000aa', 'UTC'), ('bbbbbbbb-0000-4000-8000-0000000000bb', 'UTC');

DO $$
DECLARE r jsonb; r2 jsonb; rid uuid; spent bigint; held bigint;
  a uuid := 'aaaaaaaa-0000-4000-8000-0000000000aa'; b uuid := 'bbbbbbbb-0000-4000-8000-0000000000bb';
BEGIN
  -- 1. reserve inside the cap
  r := public.ai_spend_reserve(a, 600, 1000, 300);
  ASSERT (r->>'ok')::boolean, 'reserve under cap';
  rid := (r->>'reservation_id')::uuid;
  -- 2. a second reserve that would pass the cap with the first still held is refused
  r2 := public.ai_spend_reserve(a, 500, 1000, 300);
  ASSERT NOT (r2->>'ok')::boolean, 'held reservation counts against the cap';
  ASSERT (r2->>'used_microusd')::bigint = 600, 'used = held';
  -- 3. settle books the real cost and frees the reservation
  PERFORM public.ai_spend_settle(a, rid, 250);
  SELECT spent_microusd INTO spent FROM public.ai_spend_month WHERE org_id = a;
  ASSERT spent = 250, 'settled cost booked';
  SELECT count(*) INTO held FROM public.ai_spend_reservations WHERE org_id = a AND status = 'held';
  ASSERT held = 0, 'reservation released';
  -- 4. settling the same reservation again changes nothing (idempotent by reservation id), whatever the amount
  r := public.ai_spend_settle(a, rid, 0);
  ASSERT NOT (r->>'settled')::boolean, 'double settle is a no-op';
  r := public.ai_spend_settle(a, rid, 999);
  ASSERT NOT (r->>'settled')::boolean, 'double settle with a cost is a no-op';
  SELECT spent_microusd INTO spent FROM public.ai_spend_month WHERE org_id = a;
  ASSERT spent = 250, 'still booked once';
  -- 5. company B is untouched by A
  r := public.ai_spend_reserve(b, 900, 1000, 300);
  ASSERT (r->>'ok')::boolean, 'B has its own month';
  -- 6. a reservation that outlived its lease is BOOKED AS SPENT at its worst case (never dropped), so the next
  --    900 no longer fits; its late settle changes nothing
  UPDATE public.ai_spend_reservations SET expires_at = now() - interval '1 second' WHERE org_id = b;
  rid := (SELECT id FROM public.ai_spend_reservations WHERE org_id = b);
  r := public.ai_spend_reserve(b, 900, 1000, 300);
  ASSERT NOT (r->>'ok')::boolean, 'expired reservation counts as spent';
  SELECT spent_microusd INTO spent FROM public.ai_spend_month WHERE org_id = b;
  ASSERT spent = 900, 'expired worst case booked';
  ASSERT (SELECT status FROM public.ai_spend_reservations WHERE id = rid) = 'expired', 'marked expired';
  r := public.ai_spend_settle(b, rid, 10);
  ASSERT NOT (r->>'settled')::boolean, 'late settle of an expired run is a no-op';
  r := public.ai_spend_reserve(b, 100, 1000, 300);
  ASSERT (r->>'ok')::boolean, '900 + 100 fits exactly';
  -- 7. bad arguments refuse
  BEGIN PERFORM public.ai_spend_reserve(a, 0, 1000, 300); RAISE EXCEPTION 'zero amount accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.ai_spend_settle(a, rid, -1); RAISE EXCEPTION 'negative cost accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  -- 8. a reservation can only be settled by its own company
  r := public.ai_spend_reserve(a, 100, 1000, 300);
  rid := (r->>'reservation_id')::uuid;
  r := public.ai_spend_settle(b, rid, 0);
  ASSERT NOT (r->>'settled')::boolean, 'B cannot settle A''s reservation';
  ASSERT (SELECT status FROM public.ai_spend_reservations WHERE id = rid) = 'held', 'A''s reservation still held';
  -- 9. usage columns exist on the audit log
  PERFORM task, provider, model, input_tokens, output_tokens, cost_microusd, ms FROM public.ai_audit_log LIMIT 0;
END $$;

-- 10. nobody but the server reaches the ledger
DO $$ BEGIN
  ASSERT NOT has_table_privilege('anon', 'public.ai_spend_month', 'SELECT'), 'anon cannot read spend';
  ASSERT NOT has_table_privilege('authenticated', 'public.ai_spend_month', 'SELECT'), 'authenticated cannot read spend';
  ASSERT NOT has_table_privilege('authenticated', 'public.ai_spend_reservations', 'INSERT'), 'authenticated cannot write reservations';
  ASSERT NOT has_function_privilege('authenticated', 'public.ai_spend_reserve(uuid,bigint,bigint,integer)', 'EXECUTE'), 'authenticated cannot reserve';
  ASSERT NOT has_function_privilege('anon', 'public.ai_spend_settle(uuid,uuid,bigint)', 'EXECUTE'), 'anon cannot settle';
  ASSERT has_function_privilege('service_role', 'public.ai_spend_reserve(uuid,bigint,bigint,integer)', 'EXECUTE'), 'server can reserve';
  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ai_spend_month'::regclass), 'RLS on';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename IN ('ai_spend_month', 'ai_spend_reservations')), 'no policies';
END $$;

-- fresh company for the race in run-ai-door.sh
INSERT INTO public.orgs VALUES ('cccccccc-0000-4000-8000-0000000000cc', 'UTC');
SELECT 'sequential assertions passed';
