-- Date past LOST deals for the win-rate card (reversible data fix; NOTHING runs on its own). Needs 202612170100 applied first.
--
-- Running this file only (re)creates the backup table and functions. To use it:
--   1. Look:  SELECT * FROM release_backups.opportunity_closed_at_backfill('<org id>', 'preview');
--   2. Apply: SELECT * FROM release_backups.opportunity_closed_at_backfill('<org id>', 'apply');
--   3. Undo:  SELECT * FROM release_backups.undo_opportunity_closed_at_backfill();
--
-- Which deals: status = 'lost' with closed_at still NULL (lost before the stamp existed). The date, in this order:
--   1. the LAST "marked lost" activity on the deal (type 'status_change'; the notes every lost writer leaves:
--      'Inside sales marked lost…', 'Opportunity marked as lost.', 'Inspection completed: said_no…',
--      'Inspection completed: no_problems_found…');
--   2. else inspection_outcome_at when the outcome itself closed the deal (said_no / no_problems_found).
-- A deal with neither stays NULL and is counted as "no date found" (ARX, read-only 2026-12-17: 107 lost, 106 dated, 1 not).
-- Won deals are not touched: the card dates a win by its first signed sale agreement. Writing closed_at does not fire the
-- stamp trigger (it fires on status only). Undo restores NULL only where closed_at still equals the value this run wrote.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.opportunity_closed_at_rows (
  run_id         uuid        NOT NULL,
  opportunity_id uuid        NOT NULL,
  org_id         uuid        NOT NULL,
  source         text        NOT NULL,
  prev_closed_at timestamptz NULL,
  applied_closed_at timestamptz NOT NULL,
  applied_at     timestamptz NOT NULL DEFAULT now(),
  undone_at      timestamptz NULL,
  PRIMARY KEY (run_id, opportunity_id)
);

CREATE OR REPLACE FUNCTION release_backups.opportunity_closed_at_candidates()
RETURNS TABLE (opportunity_id uuid, org_id uuid, source text, closed_at timestamptz)
LANGUAGE sql STABLE AS $$
  WITH lost AS (
    SELECT o.id, o.org_id, o.inspection_outcome, o.inspection_outcome_at
      FROM public.opportunities o
     WHERE o.status = 'lost' AND o.closed_at IS NULL
  ), dated AS (
    SELECT l.id, l.org_id,
           (SELECT max(a.created_at) FROM public.activities a
             WHERE a.opportunity_id = l.id AND a.org_id = l.org_id AND a.type = 'status_change'
               AND (a.body LIKE 'Inside sales marked lost%' OR a.body LIKE 'Opportunity marked as lost.%'
                    OR a.body LIKE 'Inspection completed: said_no%' OR a.body LIKE 'Inspection completed: no_problems_found%')) AS by_activity,
           CASE WHEN l.inspection_outcome IN ('said_no', 'no_problems_found') THEN l.inspection_outcome_at END AS by_outcome
      FROM lost l
  )
  SELECT d.id, d.org_id,
         CASE WHEN d.by_activity IS NOT NULL THEN 'activity' WHEN d.by_outcome IS NOT NULL THEN 'inspection outcome' ELSE 'no date found' END,
         coalesce(d.by_activity, d.by_outcome)
    FROM dated d
$$;

-- 'preview' (default) reads only; 'apply' writes. One row per source: how many deals (and the date range) it covers or changed.
CREATE OR REPLACE FUNCTION release_backups.opportunity_closed_at_backfill(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS TABLE (mode text, source text, deals bigint, earliest timestamptz, latest timestamptz, run_id uuid)
LANGUAGE plpgsql AS $$
DECLARE v_run uuid := gen_random_uuid();
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN
    INSERT INTO release_backups.opportunity_closed_at_rows (run_id, opportunity_id, org_id, source, prev_closed_at, applied_closed_at)
    SELECT v_run, c.opportunity_id, c.org_id, c.source, NULL, c.closed_at
      FROM release_backups.opportunity_closed_at_candidates() c
     WHERE c.org_id = p_org AND c.closed_at IS NOT NULL;
    -- Only deals still lost and still undated (a deal reopened or dated since the read is left alone).
    UPDATE public.opportunities o SET closed_at = r.applied_closed_at
      FROM release_backups.opportunity_closed_at_rows r
     WHERE r.run_id = v_run AND r.opportunity_id = o.id AND o.org_id = r.org_id AND o.status = 'lost' AND o.closed_at IS NULL;
    RETURN QUERY
      SELECT p_mode, r.source, count(*)::bigint, min(r.applied_closed_at), max(r.applied_closed_at), v_run
        FROM release_backups.opportunity_closed_at_rows r
        JOIN public.opportunities o ON o.id = r.opportunity_id AND o.org_id = r.org_id
       WHERE r.run_id = v_run AND o.closed_at = r.applied_closed_at
       GROUP BY r.source;
  ELSE
    RETURN QUERY
      SELECT p_mode, c.source, count(*)::bigint, min(c.closed_at), max(c.closed_at), NULL::uuid
        FROM release_backups.opportunity_closed_at_candidates() c WHERE c.org_id = p_org GROUP BY c.source;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_opportunity_closed_at_backfill(p_run uuid DEFAULT NULL)
RETURNS TABLE (restored bigint, left_alone bigint)
LANGUAGE plpgsql AS $$
DECLARE v_restored bigint; v_total bigint;
BEGIN
  WITH target AS (
    SELECT * FROM release_backups.opportunity_closed_at_rows r
     WHERE r.undone_at IS NULL AND (p_run IS NULL OR r.run_id = p_run)
  ), upd AS (
    UPDATE public.opportunities o SET closed_at = t.prev_closed_at
      FROM target t
     WHERE o.id = t.opportunity_id AND o.org_id = t.org_id AND o.closed_at IS NOT DISTINCT FROM t.applied_closed_at
    RETURNING o.id
  ), mark AS (
    UPDATE release_backups.opportunity_closed_at_rows r SET undone_at = now()
      FROM target t WHERE r.run_id = t.run_id AND r.opportunity_id = t.opportunity_id RETURNING 1
  )
  SELECT (SELECT count(*) FROM upd), (SELECT count(*) FROM mark) INTO v_restored, v_total;
  RETURN QUERY SELECT v_restored, v_total - v_restored;
END;
$$;

REVOKE ALL ON FUNCTION release_backups.opportunity_closed_at_candidates() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.opportunity_closed_at_backfill(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_opportunity_closed_at_backfill(uuid) FROM PUBLIC;
