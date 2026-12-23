-- Evening sales and payments dated a day late (edge-case audit M2, 2026-12-23). NOT APPLIED: waits for Nathan's approval.
--
-- WHY: the app stamped `sale_date` / `paid_at` with the UTC day, which is already tomorrow from 7 or 8 pm Eastern. The code is fixed
-- (the company's own day); this puts back the rows already written. ARX only: 5 jobs' sale_date and 7 payments' paid_at, each
-- listed below with the value it has now and the value it gets.
--   NOT here: job 26-0012's sale_date (the row was created 3:28 pm Apr 2, so not the UTC bug; whether it should read the
--   Apr 1 signing day is a policy call). Its two payments ARE here: they were entered in the evening.
--   26-0035 moves Sunday <- Monday, across a pay-week line into a locked / paid week: stored pay lines do not change, reports by
--   sale date do.
--   Snapshots already paid on a job are not touched; only the date on the job / payment changes.
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to existing tables):
--   1. Running the file (re)creates a backup table + functions in the private schema `release_backups`.
--   2. Preview (read-only): SELECT release_backups.fix_evening_dates('preview');
--   3. Apply:               SELECT release_backups.fix_evening_dates('apply');
--   4. Undo:                SELECT release_backups.undo_evening_dates();   (or ('<run id>'))
-- Apply changes a row only while it still holds the old value; undo only while it still holds the value this fix wrote.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.evening_dates (
  run_id      uuid        NOT NULL,
  table_name  text        NOT NULL CHECK (table_name IN ('production_jobs', 'job_payments')),
  row_id      uuid        NOT NULL,
  prev_date   date        NOT NULL,
  applied_date date       NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  PRIMARY KEY (run_id, table_name, row_id)
);

CREATE OR REPLACE FUNCTION release_backups.evening_dates_list()
RETURNS TABLE (table_name text, row_id uuid, job_number text, from_date date, to_date date) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('production_jobs'::text, '646b7959-b63f-4950-a090-4d52e25981b6'::uuid, '26-0016'::text, DATE '2026-04-17', DATE '2026-04-16'),
    ('production_jobs', 'f49802eb-b07c-4be9-b42c-6774c1e15dd7', '26-0026', DATE '2026-06-12', DATE '2026-06-11'),
    ('production_jobs', 'd996e15d-2f72-4b36-b4ed-b341de5684f6', '26-0033', DATE '2026-07-14', DATE '2026-07-13'),
    ('production_jobs', 'd70f2972-4a52-47ee-a27a-19b41f5305e4', '26-0035', DATE '2026-07-27', DATE '2026-07-26'),
    ('production_jobs', '97e09453-4322-48b3-8179-63de2a60fa66', '26-0052', DATE '2026-12-09', DATE '2026-12-08'),
    ('job_payments', '1b30d9f0-918b-4281-871a-db6043a03343', '26-0010', DATE '2026-04-03', DATE '2026-04-02'),
    ('job_payments', 'da4ced2e-0fc8-4340-bb69-57a112653a25', '26-0012', DATE '2026-05-08', DATE '2026-05-07'),
    ('job_payments', 'c0bd008e-d2a5-4c98-85bf-63161c0ac488', '26-0012', DATE '2026-05-08', DATE '2026-05-07'),
    ('job_payments', '6af69a7e-35d1-4f9f-91b7-f7f30cbe301a', '26-0015', DATE '2026-04-28', DATE '2026-04-27'),
    ('job_payments', '216f88ee-1131-483c-be9c-ac628cd2b4b5', '26-0016', DATE '2026-04-17', DATE '2026-04-16'),
    ('job_payments', '74781929-3bdb-4635-a300-7c866ca648cb', '26-0027', DATE '2026-06-30', DATE '2026-06-29'),
    ('job_payments', 'f5b24f15-c1ae-4a46-8659-bdf5a5290451', '26-0033', DATE '2026-07-24', DATE '2026-07-23')
$$;

CREATE OR REPLACE FUNCTION release_backups.fix_evening_dates(p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_org  constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  v_run  uuid := gen_random_uuid();
  v_rows jsonb := '[]'::jsonb;
  v_done int := 0;
  v_now  date;
  v_hit  uuid;
  r      record;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  FOR r IN SELECT * FROM release_backups.evening_dates_list() LOOP
    v_hit := NULL;
    IF r.table_name = 'production_jobs' THEN
      SELECT sale_date INTO v_now FROM production_jobs WHERE id = r.row_id AND org_id = v_org;
      IF p_mode = 'apply' THEN
        UPDATE production_jobs SET sale_date = r.to_date WHERE id = r.row_id AND org_id = v_org AND sale_date = r.from_date RETURNING id INTO v_hit;
      END IF;
    ELSE
      SELECT p.paid_at INTO v_now FROM job_payments p JOIN production_jobs j ON j.id = p.job_id WHERE p.id = r.row_id AND j.org_id = v_org;
      IF p_mode = 'apply' THEN
        UPDATE job_payments p SET paid_at = r.to_date FROM production_jobs j
         WHERE p.id = r.row_id AND j.id = p.job_id AND j.org_id = v_org AND p.paid_at = r.from_date RETURNING p.id INTO v_hit;
      END IF;
    END IF;
    IF v_hit IS NOT NULL THEN
      INSERT INTO release_backups.evening_dates (run_id, table_name, row_id, prev_date, applied_date)
      VALUES (v_run, r.table_name, r.row_id, r.from_date, r.to_date);
      v_done := v_done + 1;
    END IF;
    v_rows := v_rows || jsonb_build_object('table', r.table_name, 'job', r.job_number, 'id', r.row_id, 'now', v_now,
      'from', r.from_date, 'to', r.to_date, 'will_change', v_now IS NOT DISTINCT FROM r.from_date, 'changed', v_hit IS NOT NULL);
  END LOOP;
  RETURN jsonb_build_object('mode', p_mode, 'run_id', CASE WHEN p_mode = 'apply' THEN v_run END, 'changed', v_done, 'rows', v_rows);
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_evening_dates(p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_org  constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  v_done int := 0;
  v_kept jsonb := '[]'::jsonb;
  v_hit  uuid;
  b      record;
BEGIN
  FOR b IN SELECT * FROM release_backups.evening_dates WHERE undone_at IS NULL AND (p_run IS NULL OR run_id = p_run) LOOP
    v_hit := NULL;
    IF b.table_name = 'production_jobs' THEN
      UPDATE production_jobs SET sale_date = b.prev_date WHERE id = b.row_id AND org_id = v_org AND sale_date = b.applied_date RETURNING id INTO v_hit;
    ELSE
      UPDATE job_payments p SET paid_at = b.prev_date FROM production_jobs j
       WHERE p.id = b.row_id AND j.id = p.job_id AND j.org_id = v_org AND p.paid_at = b.applied_date RETURNING p.id INTO v_hit;
    END IF;
    IF v_hit IS NOT NULL THEN
      v_done := v_done + 1;
      UPDATE release_backups.evening_dates SET undone_at = now() WHERE run_id = b.run_id AND table_name = b.table_name AND row_id = b.row_id;
    ELSE
      v_kept := v_kept || jsonb_build_object('table', b.table_name, 'id', b.row_id, 'reason', 'edited since the fix (or gone)');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('restored', v_done, 'kept', v_kept);
END $$;

REVOKE ALL ON FUNCTION release_backups.evening_dates_list() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.fix_evening_dates(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_evening_dates(uuid) FROM PUBLIC;
