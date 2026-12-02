-- DB test for proposal numbers + the roof-estimate quote columns (migration 202612020120). Run by
-- supabase/tests/run-proposal-numbers.sh on a THROWAWAY local Postgres (drops schema public). Minimal stubs stand in for
-- the tables the migration references.
\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.orgs (id uuid PRIMARY KEY);
CREATE TABLE public.roof_measurements (id uuid PRIMARY KEY, org_id uuid);
-- No unique index on numbers, as in prod (7 numbers used twice at the original company).
CREATE TABLE public.proposals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL, proposal_number text);

INSERT INTO public.orgs VALUES ('aaaaaaaa-0000-4000-8000-0000000000aa'), ('bbbbbbbb-0000-4000-8000-0000000000bb'),
  ('cccccccc-0000-4000-8000-0000000000cc'), ('dddddddd-0000-4000-8000-0000000000dd');
-- A: duplicates, a gap, another format and a number past 99,999 in text order trouble
INSERT INTO public.proposals (org_id, proposal_number) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P-00018'), ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P-00018'),
  ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P-00188'), ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P-00187'),
  ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P-00187'), ('aaaaaaaa-0000-4000-8000-0000000000aa', 'Q-9999'),
  ('aaaaaaaa-0000-4000-8000-0000000000aa', 'P26-0001'),
  ('bbbbbbbb-0000-4000-8000-0000000000bb', 'P-99999'), ('bbbbbbbb-0000-4000-8000-0000000000bb', 'P-100000');

\i supabase/migrations/202612020120_proposal_estimate_source.sql
-- re-runnable
\i supabase/migrations/202612020120_proposal_estimate_source.sql

DO $$
DECLARE n text;
  a uuid := 'aaaaaaaa-0000-4000-8000-0000000000aa'; b uuid := 'bbbbbbbb-0000-4000-8000-0000000000bb';
  c uuid := 'cccccccc-0000-4000-8000-0000000000cc';
BEGIN
  -- 1. seeded from the highest P-<n> (duplicates and other formats ignored), then counts up
  n := public.next_proposal_number(a); ASSERT n = 'P-00189', 'A starts after its highest: ' || n;
  n := public.next_proposal_number(a); ASSERT n = 'P-00190', 'A counts up: ' || n;
  -- 2. numeric, not text order: past 99,999 written in full
  n := public.next_proposal_number(b); ASSERT n = 'P-100001', 'B numeric max: ' || n;
  -- 3. a company with no proposals starts at 1; companies never share a counter
  n := public.next_proposal_number(c); ASSERT n = 'P-00001', 'C first: ' || n;
  n := public.next_proposal_number(a); ASSERT n = 'P-00191', 'A untouched by B/C: ' || n;
  -- 4. a deleted proposal never frees its number (the old COUNT + 1 did)
  DELETE FROM public.proposals WHERE org_id = a AND proposal_number = 'P-00188';
  n := public.next_proposal_number(a); ASSERT n = 'P-00192', 'no reuse after delete: ' || n;
  -- 5. the quote columns are there and the source key is unique per company only
  INSERT INTO public.proposals (org_id, proposal_number, estimate_source_key) VALUES (a, 'P-x', 'roof:k1'), (b, 'P-y', 'roof:k1');
  BEGIN
    INSERT INTO public.proposals (org_id, proposal_number, estimate_source_key) VALUES (a, 'P-z', 'roof:k1');
    RAISE EXCEPTION 'duplicate key in one company was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO public.proposals (org_id, proposal_number) VALUES (a, 'P-w'), (a, 'P-v'); -- NULL keys never clash
  PERFORM 1 FROM information_schema.columns WHERE table_name = 'proposals' AND column_name = 'roof_measurement_id';
  ASSERT FOUND, 'roof_measurement_id column';
  -- 6. only the server may call it
  ASSERT NOT has_function_privilege('authenticated', 'public.next_proposal_number(uuid)', 'EXECUTE'), 'authenticated cannot call';
  ASSERT NOT has_function_privilege('anon', 'public.next_proposal_number(uuid)', 'EXECUTE'), 'anon cannot call';
  ASSERT has_function_privilege('service_role', 'public.next_proposal_number(uuid)', 'EXECUTE'), 'service_role can call';
  RAISE NOTICE 'sequential assertions passed';
END $$;
