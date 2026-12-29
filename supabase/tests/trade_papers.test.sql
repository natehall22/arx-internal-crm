-- Trade partner papers (202612290300) on production's schema: nothing existing changes, the files list is server only, a retry is one
-- row, running it twice is harmless, and the rollback leaves the columns that were there before. Rolled back at the end by design.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO public.orgs (id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Co A');
INSERT INTO auth.users (id) VALUES ('00000000-0000-4000-8000-0000000000b1');
INSERT INTO public.users (id, org_id, email, full_name, role) VALUES ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 'a@example.test', 'Office A', 'admin');
INSERT INTO public.sub_contractors (id, org_id, company_name, insurance_expiry, w9_on_file, license_number)
VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Peak', '2027-01-04', true, 'L1');
INSERT INTO public.sub_contractor_papers (id, org_id, sub_contractor_id, kind, storage_path, filename, uploaded_by)
VALUES ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'w9', 'p', 'w9.pdf', '00000000-0000-4000-8000-0000000000b1');
DO $$
DECLARE r record; n int;
BEGIN
  SELECT * INTO r FROM public.sub_contractors WHERE id = '00000000-0000-4000-8000-0000000000c1';
  IF r.workers_comp_expiry IS NOT NULL OR r.license_expiry IS NOT NULL THEN RAISE EXCEPTION 'new dates must start blank'; END IF;
  BEGIN
    INSERT INTO public.sub_contractor_papers (org_id, sub_contractor_id, kind, storage_path, filename) VALUES (r.org_id, r.id, 'bank', 'p', 'x');
    RAISE EXCEPTION 'an unknown kind was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.sub_contractor_papers (id, org_id, sub_contractor_id, kind, storage_path, filename) VALUES ('00000000-0000-4000-8000-0000000000d1', r.org_id, r.id, 'w9', 'p', 'x');
    RAISE EXCEPTION 'a retry made a second row';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.sub_contractors WHERE id = r.id;
    RAISE EXCEPTION 'a crew with papers was deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  SELECT count(*) INTO n FROM public.sub_contractor_papers WHERE arrived_at IS NULL AND NOT marked_w9;
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'a new row must wait for its file'; END IF;
  SELECT count(*) INTO n FROM pg_policies WHERE tablename = 'sub_contractor_papers';
  IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the files list must have no browser policy'; END IF;
END $$;
-- A signed-in admin of the same company, holding every table grant (as Supabase gives), still sees and writes nothing.
GRANT ALL ON public.sub_contractor_papers TO authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b1', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
  IF current_user IS DISTINCT FROM 'authenticated' THEN RAISE EXCEPTION 'the role did not switch'; END IF;
  SELECT count(*) INTO n FROM public.sub_contractors;
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'control: this person should read their own crew list (got %)', n; END IF;
  SELECT count(*) INTO n FROM public.sub_contractor_papers;
  IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a browser login read the papers'; END IF;
  BEGIN
    INSERT INTO public.sub_contractor_papers (org_id, sub_contractor_id, kind, storage_path, filename) VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'w9', 'p', 'x');
    RAISE EXCEPTION 'a browser login added a paper';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- What closing a whole company does today must not start failing on its papers.
DO $$ BEGIN
  DELETE FROM public.sub_contractor_papers WHERE org_id = '00000000-0000-4000-8000-0000000000a1';
  DELETE FROM public.sub_contractors WHERE org_id = '00000000-0000-4000-8000-0000000000a1';
END $$;
DO $$ BEGIN RAISE NOTICE 'REPORT: all assertions passed'; END $$;
ROLLBACK;
