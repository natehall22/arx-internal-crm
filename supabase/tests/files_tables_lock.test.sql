-- DB test for 202612290500 (job files are server-only). Runs on the money-suite database; one transaction, rolled back.
-- `-v locked=1`: the migration is in. `-v locked=0`: after its rollback (the old doors are back, which also proves the checks can see them).
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('test.locked', :'locked', true);

CREATE OR REPLACE FUNCTION pg_temp.act(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
END $$;
-- Rows a statement read or changed as this person; -1 = refused.
CREATE OR REPLACE FUNCTION pg_temp.n(p_uid uuid, p_sql text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE v int;
BEGIN
  PERFORM pg_temp.act(p_uid);
  BEGIN
    EXECUTE p_sql; GET DIAGNOSTICS v = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN v := -1;
    WHEN unique_violation THEN v := 1; -- past the policies: only the pair already exists
  END;
  RESET ROLE; RETURN v;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act(uuid), pg_temp.n(uuid, text) TO PUBLIC;

INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-00000000a0a0'), ('00000000-0000-0000-0000-00000000b0a0');
INSERT INTO orgs (id, name) VALUES ('00000000-0000-0000-0000-0000000000a1', 'A Co'), ('00000000-0000-0000-0000-0000000000b1', 'B Co');
INSERT INTO users (id, org_id, role, full_name) VALUES
  ('00000000-0000-0000-0000-00000000a0a0', '00000000-0000-0000-0000-0000000000a1', 'admin', 'Admin A'),
  ('00000000-0000-0000-0000-00000000b0a0', '00000000-0000-0000-0000-0000000000b1', 'admin', 'Admin B');
INSERT INTO customers (id, org_id, name) VALUES ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a1', 'Customer');
INSERT INTO projects (id, org_id, customer_id) VALUES ('00000000-0000-0000-0000-00000000cc01', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000c001');
INSERT INTO production_jobs (id, org_id, address_text, created_by, project_id, customer_id) VALUES ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000a1', '1 Main St', '00000000-0000-0000-0000-00000000a0a0', '00000000-0000-0000-0000-00000000cc01', '00000000-0000-0000-0000-00000000c001');
INSERT INTO documents (id, org_id, job_id, storage_path, filename, category) VALUES ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000d001', 'a/bill.pdf', 'bill.pdf', 'cost_attachment');
INSERT INTO photos (id, org_id, job_id, storage_path, filename) VALUES ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000d001', 'a/p.jpg', 'p.jpg');
INSERT INTO job_cost_lines (id, org_id, job_id, description, amount, cost_type) VALUES ('00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000d001', 'Shingles', 1, 'material');
INSERT INTO cost_attachments (id, org_id, job_cost_line_id, document_id) VALUES ('00000000-0000-0000-0000-00000000bb01', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-00000000e001');

DO $t$
DECLARE
  a uuid := '00000000-0000-0000-0000-00000000a0a0';
  b uuid := '00000000-0000-0000-0000-00000000b0a0';
  locked boolean := current_setting('test.locked') = '1';
  org text := '00000000-0000-0000-0000-0000000000a1';
  job text := '00000000-0000-0000-0000-00000000d001';
BEGIN
  ASSERT (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.documents'::regclass, 'public.photos'::regclass, 'public.cost_attachments'::regclass)), 'row level security is on';

  ASSERT pg_temp.n(a, 'SELECT 1 FROM documents') = CASE WHEN locked THEN 0 ELSE 1 END, 'documents read';
  ASSERT pg_temp.n(a, 'UPDATE documents SET category = ''misc''') = CASE WHEN locked THEN 0 ELSE 1 END, 'documents relabel';
  ASSERT pg_temp.n(a, format('INSERT INTO documents (org_id, job_id, storage_path, filename, category) VALUES (%L, %L, ''x'', ''x'', ''misc'')', org, job)) = CASE WHEN locked THEN -1 ELSE 1 END, 'documents insert';
  ASSERT pg_temp.n(a, 'UPDATE photos SET storage_path = storage_path') = CASE WHEN locked THEN 0 ELSE 1 END, 'photos update';
  ASSERT pg_temp.n(a, format('INSERT INTO photos (org_id, job_id, storage_path, filename) VALUES (%L, %L, ''a/costs/bill.pdf'', ''x'')', org, job)) = CASE WHEN locked THEN -1 ELSE 1 END, 'photos insert';
  ASSERT pg_temp.n(a, 'UPDATE cost_attachments SET document_id = document_id') = CASE WHEN locked THEN 0 ELSE 1 END, 'cost_attachments update';
  ASSERT pg_temp.n(a, format('INSERT INTO cost_attachments (org_id, job_cost_line_id, document_id) VALUES (%L, ''00000000-0000-0000-0000-00000000aa01'', ''00000000-0000-0000-0000-00000000e001'')', org)) = CASE WHEN locked THEN -1 ELSE 1 END, 'cost_attachments insert';

  -- Kept either way: the two reads. Another company sees nothing.
  ASSERT pg_temp.n(a, 'SELECT 1 FROM photos WHERE id = ''00000000-0000-0000-0000-00000000f001''') = 1, 'photos read kept';
  ASSERT pg_temp.n(a, 'SELECT 1 FROM cost_attachments WHERE id = ''00000000-0000-0000-0000-00000000bb01''') = 1, 'cost_attachments read kept';
  ASSERT pg_temp.n(b, 'SELECT 1 FROM documents UNION ALL SELECT 1 FROM photos UNION ALL SELECT 1 FROM cost_attachments') = 0, 'another company';

  -- The server's key works as before.
  SET LOCAL ROLE service_role;
  UPDATE documents SET title = 'Bill' WHERE id = '00000000-0000-0000-0000-00000000e001';
  ASSERT FOUND, 'server writes';
  ASSERT (SELECT count(*) FROM documents WHERE title = 'Bill') = 1, 'server reads';
  RESET ROLE;
  RAISE EXCEPTION 'REPORT (rolled back by design): all assertions passed';
END $t$;
ROLLBACK;
