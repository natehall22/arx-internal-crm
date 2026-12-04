-- Insurance deals that were stamped "contingency signed" when nothing was signed (reversible data fix; NOTHING runs on its own).
--
-- Cause: an inspection / close outcome of "insurance follow-up" or "waiting on insurance" wrote insurance_stage = 'contingency_signed'
-- (fixed in code in the same change). A NULL stage now means "insurance lead, nothing signed yet".
--
-- Running this file only (re)creates the schema, backup table and functions. To use it:
--   1. Look:  SELECT * FROM release_backups.insurance_false_contingency('<org id>', 'preview');
--   2. Apply: SELECT * FROM release_backups.insurance_false_contingency('<org id>', 'apply');
--   3. Undo:  SELECT * FROM release_backups.undo_insurance_false_contingency();
--
-- Which deals: opportunities with job_source = 'insurance' AND insurance_stage = 'contingency_signed' that have NO completed
-- order_form_contracts row (any agreement type), NO production job (through its project), and NO claim stage history behind them.
-- A deal with any of those is a real claim and is never touched (at ARX: the 10 'won' deals).
-- job_source stays 'insurance'; only the stage is cleared. updated_at is not touched (opportunities has no stamp trigger).
-- Undo restores the previous value only where the stage is STILL NULL (someone who set a real stage since is left alone).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.insurance_false_contingency_rows (
  run_id        uuid        NOT NULL,
  opportunity_id uuid       NOT NULL,
  org_id        uuid        NOT NULL,
  status        text        NULL,
  prev_stage    text        NULL,
  applied_stage text        NULL,
  applied_at    timestamptz NOT NULL DEFAULT now(),
  undone_at     timestamptz NULL,
  PRIMARY KEY (run_id, opportunity_id)
);
ALTER TABLE release_backups.insurance_false_contingency_rows ADD COLUMN IF NOT EXISTS status text NULL;

CREATE OR REPLACE FUNCTION release_backups.insurance_false_contingency_candidates()
RETURNS TABLE (opportunity_id uuid, org_id uuid, status text, prev_stage text)
LANGUAGE sql STABLE AS $$
  SELECT o.id, o.org_id, o.status::text, o.insurance_stage::text
    FROM public.opportunities o
   WHERE o.job_source = 'insurance'
     AND o.insurance_stage = 'contingency_signed'
     AND NOT EXISTS (SELECT 1 FROM public.order_form_contracts c WHERE c.opportunity_id = o.id AND c.org_id = o.org_id AND c.status = 'completed')
     AND NOT EXISTS (SELECT 1 FROM public.projects p JOIN public.production_jobs j ON j.project_id = p.id
                      WHERE p.opportunity_id = o.id AND p.org_id = o.org_id)
     AND NOT EXISTS (SELECT 1 FROM public.projects p JOIN public.production_jobs j ON j.project_id = p.id
                      JOIN public.job_insurance_stage_log l ON l.job_id = j.id
                      WHERE p.opportunity_id = o.id AND p.org_id = o.org_id)
$$;

-- 'preview' (default) reads only; 'apply' writes. Returns one row per status: how many deals it covers (or changed).
CREATE OR REPLACE FUNCTION release_backups.insurance_false_contingency(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS TABLE (mode text, status text, deals bigint, run_id uuid)
LANGUAGE plpgsql AS $$
DECLARE v_run uuid := gen_random_uuid();
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN
    INSERT INTO release_backups.insurance_false_contingency_rows (run_id, opportunity_id, org_id, status, prev_stage, applied_stage)
    SELECT v_run, c.opportunity_id, c.org_id, c.status, c.prev_stage, NULL FROM release_backups.insurance_false_contingency_candidates() c WHERE c.org_id = p_org;
    UPDATE public.opportunities o SET insurance_stage = NULL
      FROM release_backups.insurance_false_contingency_rows r
     WHERE r.run_id = v_run AND r.opportunity_id = o.id AND o.org_id = r.org_id AND o.insurance_stage = 'contingency_signed';
  END IF;
  -- Apply reports what THIS run changed, read back from its backup rows (the deal's stage is now NULL); preview reports what it would.
  IF p_mode = 'apply' THEN
    RETURN QUERY
      SELECT p_mode, r.status, count(*)::bigint, v_run
        FROM release_backups.insurance_false_contingency_rows r
        JOIN public.opportunities o ON o.id = r.opportunity_id AND o.org_id = r.org_id
       WHERE r.run_id = v_run AND o.insurance_stage IS NULL
       GROUP BY r.status;
  ELSE
    RETURN QUERY
      SELECT p_mode, c.status, count(*)::bigint, NULL::uuid
        FROM release_backups.insurance_false_contingency_candidates() c WHERE c.org_id = p_org GROUP BY c.status;
  END IF;
  RETURN QUERY
    SELECT p_mode, 'kept (won / real claim)', count(*)::bigint, NULL::uuid
      FROM public.opportunities o
     WHERE o.org_id = p_org AND o.job_source = 'insurance' AND o.insurance_stage = 'contingency_signed'
       AND o.id NOT IN (SELECT x.opportunity_id FROM release_backups.insurance_false_contingency_candidates() x);
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_insurance_false_contingency(p_run uuid DEFAULT NULL)
RETURNS TABLE (restored bigint, left_alone bigint)
LANGUAGE plpgsql AS $$
DECLARE v_restored bigint; v_total bigint;
BEGIN
  WITH target AS (
    SELECT * FROM release_backups.insurance_false_contingency_rows r
     WHERE r.undone_at IS NULL AND (p_run IS NULL OR r.run_id = p_run)
  ), upd AS (
    UPDATE public.opportunities o SET insurance_stage = t.prev_stage
      FROM target t
     WHERE o.id = t.opportunity_id AND o.org_id = t.org_id AND o.insurance_stage IS NOT DISTINCT FROM t.applied_stage
    RETURNING o.id
  ), mark AS (
    UPDATE release_backups.insurance_false_contingency_rows r SET undone_at = now()
      FROM target t WHERE r.run_id = t.run_id AND r.opportunity_id = t.opportunity_id RETURNING 1
  )
  SELECT (SELECT count(*) FROM upd), (SELECT count(*) FROM mark) INTO v_restored, v_total;
  RETURN QUERY SELECT v_restored, v_total - v_restored;
END;
$$;

REVOKE ALL ON FUNCTION release_backups.insurance_false_contingency_candidates() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.insurance_false_contingency(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_insurance_false_contingency(uuid) FROM PUBLIC;
