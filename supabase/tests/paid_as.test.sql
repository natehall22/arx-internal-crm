-- "Paid as" (202612300200) on production's schema: nothing existing changes, both lists are server only (a colleague, a payroll admin
-- and the person themself read nothing through the browser's own login), a person of another company is refused, and lines are kept.
-- Rolled back at the end by design.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO public.orgs (id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Co A'), ('00000000-0000-4000-8000-0000000000a2', 'Co B');
INSERT INTO auth.users (id) VALUES ('00000000-0000-4000-8000-0000000000b1'), ('00000000-0000-4000-8000-0000000000b2'), ('00000000-0000-4000-8000-0000000000b3');
INSERT INTO public.users (id, org_id, email, full_name, role) VALUES
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 'a@example.test', 'Office A', 'admin'),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000a1', 'b@example.test', 'Rep A', 'sales_rep'),
  ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000a2', 'c@example.test', 'Rep B', 'sales_rep');
DO $$ DECLARE n int; BEGIN
  SELECT (SELECT count(*) FROM public.user_paid_as) + (SELECT count(*) FROM public.user_w9) INTO n;
  IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the update must set nobody (got %)', n; END IF;
END $$;
SET LOCAL ROLE service_role;
INSERT INTO public.user_paid_as (org_id, user_id, paid_as, starts_on, created_by) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', '1099', '2000-01-01', '00000000-0000-4000-8000-0000000000b1'),
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', 'w2', '2026-07-01', '00000000-0000-4000-8000-0000000000b1');
INSERT INTO public.user_w9 (org_id, user_id, w9_on_file, updated_by) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', true, '00000000-0000-4000-8000-0000000000b1');
INSERT INTO public.user_w9 (org_id, user_id, w9_on_file, updated_by) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', false, '00000000-0000-4000-8000-0000000000b1')
  ON CONFLICT (org_id, user_id) DO UPDATE SET w9_on_file = excluded.w9_on_file;
DO $$ BEGIN
  BEGIN
    INSERT INTO public.user_paid_as (org_id, user_id, paid_as, starts_on, created_by) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b3', '1099', '2026-01-01', '00000000-0000-4000-8000-0000000000b1');
    RAISE EXCEPTION 'a person of another company was accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.user_paid_as (org_id, user_id, paid_as, starts_on, created_by) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', 'k1', '2026-01-01', '00000000-0000-4000-8000-0000000000b1');
    RAISE EXCEPTION 'an unknown type was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.user_paid_as SET removed_at = now();
    RAISE EXCEPTION 'a line was taken off by nobody';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.user_paid_as;
    RAISE EXCEPTION 'a line was erased';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM pg_policies WHERE tablename IN ('user_paid_as', 'user_w9');
  IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the lists must have no browser policy'; END IF;
  BEGIN
    DELETE FROM public.users WHERE id = '00000000-0000-4000-8000-0000000000b2';
    RAISE EXCEPTION 'a person with an answer on record was deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
-- Even with every table grant (as Supabase gives), the person, a colleague and a payroll admin read and write nothing.
GRANT ALL ON public.user_paid_as, public.user_w9 TO authenticated;
CREATE FUNCTION pg_temp.closed(who text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  IF current_user IS DISTINCT FROM 'authenticated' THEN RAISE EXCEPTION 'the role did not switch'; END IF;
  SELECT count(*) INTO n FROM public.users;
  IF n IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'control: % reads their own company''s people (got %)', who, n; END IF;
  SELECT (SELECT count(*) FROM public.user_paid_as) + (SELECT count(*) FROM public.user_w9) INTO n;
  IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% read how somebody is paid', who; END IF;
  BEGIN
    INSERT INTO public.user_paid_as (org_id, user_id, paid_as, starts_on, created_by) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', 'w2', '2026-01-01', '00000000-0000-4000-8000-0000000000b1');
    RAISE EXCEPTION '% set how somebody is paid', who;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.closed(text) TO authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b2', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.closed('the person');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b1', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.closed('a payroll admin');
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'REPORT: all assertions passed'; END $$;
ROLLBACK;
