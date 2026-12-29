-- Copy each job's one old permit into the new permit list (2026-12-29). NOT RUN: waits for Nathan's approval.
--
-- NEEDS FIRST: migration 202612290200_job_permits.sql applied AND the code that uses it live. (Older code writes only the old fields, so a
-- copy made before the deploy could drift.) Nothing breaks if this is never run: a job's old permit is shown from the old fields and becomes
-- a row the first time somebody touches it. The copy only makes the list complete at once.
--
-- WHAT IT COPIES, one "Building" row per job, all companies (or one, with the company's id):
--   * the job needs a permit                    -> a live row with the same status and number
--   * the job does not need one but has a number -> a REMOVED row that keeps the number; the job still says "not needed"
-- WHAT IT LEAVES ALONE: a job that already has a row in the list, and a job whose old fields disagree with each other ("needs one" but
-- status "not needed", or the reverse). Those are listed under needs_a_person.
-- It never changes the job itself: if a copied row would change the job's old fields, that job stops the whole apply.
--
-- HOW THIS FILE RUNS (running it as-is copies nothing):
--   1. Running the file (re)creates a backup table + functions in the private schema `release_backups`.
--   2. Preview (read-only): SELECT release_backups.copy_old_permits('preview');           one company: ('preview', '<company id>')
--   3. Apply:               SELECT release_backups.copy_old_permits('apply');
--   4. Undo:                SELECT release_backups.undo_copy_old_permits();               or ('<run id>')
-- Undo takes a copied row away only while it is exactly as it was copied and nothing hangs on it (permit inspections, another permit on
-- the job, a cost line, a file). Anything a person has touched since is kept and listed.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.copied_old_permits (
  run_id        uuid        NOT NULL,
  org_id        uuid        NOT NULL,
  job_id        uuid        NOT NULL,
  permit_id     uuid        NOT NULL,
  prev_required boolean     NOT NULL,
  prev_status   text        NOT NULL,
  prev_number   text        NULL,
  applied_row   jsonb       NOT NULL,
  applied_at    timestamptz NOT NULL DEFAULT now(),
  undone_at     timestamptz NULL,
  PRIMARY KEY (run_id, job_id)
);

CREATE OR REPLACE FUNCTION release_backups.old_permits_list(p_org uuid)
RETURNS TABLE (job_id uuid, org_id uuid, job_number text, required boolean, status text, number text, plan text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT j.id, j.org_id, j.job_number, j.permit_required, j.permit_status, j.permit_number,
    CASE WHEN j.permit_required AND j.permit_status <> 'not_needed' THEN 'live'
         WHEN NOT j.permit_required AND j.permit_status = 'not_needed' THEN 'removed'
         ELSE 'needs_a_person' END
  FROM production_jobs j
  WHERE (p_org IS NULL OR j.org_id = p_org)
    AND (j.permit_required OR j.permit_status <> 'not_needed' OR btrim(coalesce(j.permit_number, '')) <> '')
    AND NOT EXISTS (SELECT 1 FROM job_permits p WHERE p.job_id = j.id)
$$;

CREATE OR REPLACE FUNCTION release_backups.copy_old_permits(p_mode text DEFAULT 'preview', p_org uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid(); v_copied int := 0; v_rows jsonb := '[]'::jsonb; v_person jsonb := '[]'::jsonb;
  v_row job_permits%ROWTYPE; r record; v_line jsonb;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN
    -- Nobody may tap a permit button on these jobs between the list and the copy.
    PERFORM 1 FROM production_jobs j WHERE j.id IN (SELECT l.job_id FROM release_backups.old_permits_list(p_org) l) ORDER BY j.id FOR UPDATE;
  END IF;
  FOR r IN SELECT * FROM release_backups.old_permits_list(p_org) ORDER BY org_id, job_number, job_id LOOP
    v_line := jsonb_build_object('job', r.job_number, 'job_id', r.job_id, 'company', r.org_id, 'needed', r.required, 'status', r.status, 'number', r.number, 'copied_as', r.plan);
    IF r.plan = 'needs_a_person' THEN v_person := v_person || v_line; CONTINUE; END IF;
    v_rows := v_rows || v_line;
    IF p_mode = 'preview' THEN CONTINUE; END IF;
    INSERT INTO job_permits (org_id, job_id, permit_type, permit_number, status, voided_at, void_reason)
      VALUES (r.org_id, r.job_id, 'Building', nullif(r.number, ''), CASE WHEN r.plan = 'live' THEN r.status ELSE 'pending' END,
              CASE WHEN r.plan = 'removed' THEN now() END, CASE WHEN r.plan = 'removed' THEN 'not_needed' END)
      RETURNING * INTO v_row;
    IF NOT EXISTS (SELECT 1 FROM production_jobs j WHERE j.id = r.job_id AND j.permit_required = r.required AND j.permit_status = r.status
                   AND nullif(j.permit_number, '') IS NOT DISTINCT FROM nullif(r.number, '')) THEN
      RAISE EXCEPTION 'job % would change; nothing was copied', r.job_number;
    END IF;
    INSERT INTO release_backups.copied_old_permits (run_id, org_id, job_id, permit_id, prev_required, prev_status, prev_number, applied_row)
      VALUES (v_run, r.org_id, r.job_id, v_row.id, r.required, r.status, r.number, to_jsonb(v_row));
    v_copied := v_copied + 1;
  END LOOP;
  RETURN jsonb_build_object('mode', p_mode, 'run_id', CASE WHEN p_mode = 'apply' THEN v_run END, 'to_copy', jsonb_array_length(v_rows), 'copied', v_copied, 'rows', v_rows, 'needs_a_person', v_person);
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_copy_old_permits(p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_done int := 0; v_kept jsonb := '[]'::jsonb; v_hit uuid; b record;
BEGIN
  FOR b IN SELECT * FROM release_backups.copied_old_permits WHERE undone_at IS NULL AND (p_run IS NULL OR run_id = p_run) ORDER BY job_id LOOP
    v_hit := NULL;
    PERFORM 1 FROM production_jobs WHERE id = b.job_id FOR UPDATE;
    -- The delete does not touch the job: its old fields already hold what they held before the copy (checked here).
    DELETE FROM job_permits p WHERE p.id = b.permit_id AND to_jsonb(p) = b.applied_row
      AND NOT EXISTS (SELECT 1 FROM job_permit_inspections i WHERE i.permit_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM job_permits o WHERE o.job_id = p.job_id AND o.id <> p.id)
      AND EXISTS (SELECT 1 FROM production_jobs j WHERE j.id = p.job_id AND j.permit_required = b.prev_required AND j.permit_status = b.prev_status
                  AND nullif(j.permit_number, '') IS NOT DISTINCT FROM nullif(b.prev_number, ''))
      RETURNING p.id INTO v_hit;
    IF v_hit IS NOT NULL THEN
      v_done := v_done + 1;
      UPDATE release_backups.copied_old_permits SET undone_at = now() WHERE run_id = b.run_id AND job_id = b.job_id;
    ELSE
      v_kept := v_kept || jsonb_build_object('job_id', b.job_id, 'permit_id', b.permit_id, 'reason', 'changed since the copy (or gone)');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('undone', v_done, 'kept', v_kept);
END $$;

REVOKE ALL ON FUNCTION release_backups.old_permits_list(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.copy_old_permits(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_copy_old_permits(uuid) FROM PUBLIC;
