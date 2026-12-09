-- Sold add-ons as order lines (Nathan, 2026-12-09): keep already-sent supplier POs as they were.
--
-- WHY: from this deploy on, every sold physical add-on (OSB, rafters, pipe boots, gutters …) is a materials order line
-- (key addon:<price book item id>, or addon:<proposal line id>). With no supplier picked it goes to its trade's supplier — on ARX,
-- ABC Supply. A PO that was sent BEFORE the deploy never carried those lines, so its line hash would no longer match and the card
-- would show "Changed since sent" (and a revision would list "Added: 4 x 8 OSB — 85 ea" …) although nothing changed on the job.
-- This fix starts those add-on lines EXCLUDED on such jobs. Ops sees them under "Excluded from order" on the Materials Order List
-- and taps Include (and picks Lowes, ABC …) for the ones that still need ordering. Jobs with no sent PO are untouched: their
-- add-ons are ordered normally.
--
-- WHICH ROWS (all must hold, per company):
--   * the job has a materials supplier order (supplier_orders.kind = 'materials' or NULL) with status 'sent' whose last send is
--     BEFORE p_sent_before (pass the deploy time; an order sent after the deploy already carried the add-on lines);
--   * a physical add-on line on the job's proposal — the same rule as isPhysicalAddOn: is_adder, quantity > 0, unit not 'percent',
--     a name that is not blank and has no word "pricing", and a price book item not flagged Labor — on linked_proposal_id, else
--     accepted_proposal_id (the precedence buildJobSoldScope uses). A job whose proposal is found only through its project is NOT covered; preview lists
--     how many sent jobs have neither id so they can be checked by hand;
--   * no override row exists yet for that (job, key) — an existing row (a pick, an edit) is never touched.
-- KEY: the same rule as buildAddOnOrderItems — addon:<pricebook_item_id> for the first physical add-on from an item (proposal
-- sort order, then line id), addon:<line id> for a line with no item or a second line from the same item.
-- WHAT IT CHANGES: inserts job_material_order_overrides (excluded = true, nothing else set). Nothing is sent or emailed.
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to existing tables). Safe to apply BEFORE the code deploy (the current code
-- ignores override rows for keys it does not list) — apply it right before deploying so no PO sent in between is missed.
--   1. Running the file (re)creates a backup table + functions in the private schema `release_backups`.
--   2. Preview (read-only): SELECT release_backups.addon_lines_off_sent_orders('<org id>', '<deploy time, e.g. 2026-12-10 06:00-05>', 'preview');
--   3. Apply:               SELECT release_backups.addon_lines_off_sent_orders('<org id>', '<deploy time>', 'apply');
--   4. Undo:                SELECT release_backups.undo_addon_lines_off_sent_orders('<org id>');   (or (NULL, '<run id>'))
-- Undo deletes only rows this fix inserted that STILL hold exactly what it wrote (excluded, no qty, note, supplier or source);
-- a row someone has since edited (Include, a qty, a supplier) is kept and listed.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.addon_lines_off_sent_orders (
  run_id       uuid        NOT NULL,
  override_id  uuid        NOT NULL,
  org_id       uuid        NOT NULL,
  job_id       uuid        NOT NULL,
  item_key     text        NOT NULL,
  prev_row     jsonb       NULL,            -- always NULL: only rows that did not exist are inserted
  applied_row  jsonb       NOT NULL,        -- what was inserted
  applied_at   timestamptz NOT NULL DEFAULT now(),
  undone_at    timestamptz NULL,
  PRIMARY KEY (run_id, override_id)
);

CREATE OR REPLACE FUNCTION release_backups.addon_lines_off_sent_orders(p_org uuid, p_sent_before timestamptz, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_rows jsonb;
  v_unresolved int;
  v_done int := 0;
  r record;
  v_id uuid;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_sent_before IS NULL THEN RAISE EXCEPTION 'pass the deploy time: only orders sent before it are kept as they were'; END IF;

  DROP TABLE IF EXISTS _aloso;
  CREATE TEMP TABLE _aloso ON COMMIT DROP AS
  WITH sent_jobs AS (
    SELECT j.id AS job_id, j.job_number, COALESCE(j.linked_proposal_id, j.accepted_proposal_id) AS proposal_id
      FROM production_jobs j
     WHERE j.org_id = p_org
       AND EXISTS (SELECT 1 FROM supplier_orders so
                    WHERE so.org_id = p_org AND so.job_id = j.id AND COALESCE(so.kind, 'materials') = 'materials' AND so.status = 'sent'
                      AND so.last_sent_at < p_sent_before)
  ), adders AS (
    SELECT s.job_id, s.job_number, li.id AS line_id, li.name, li.quantity, li.unit::text AS unit, li.pricebook_item_id,
           ROW_NUMBER() OVER (PARTITION BY s.job_id, li.pricebook_item_id ORDER BY li.sort_order, li.id) AS rn
      FROM sent_jobs s
      JOIN proposal_line_items li ON li.proposal_id = s.proposal_id
      LEFT JOIN pricebook_items pb ON pb.id = li.pricebook_item_id AND pb.org_id = p_org
     WHERE li.is_adder = true AND COALESCE(li.quantity, 0) > 0 AND LOWER(COALESCE(li.unit::text, '')) <> 'percent'
       AND BTRIM(COALESCE(li.name, '')) <> '' AND li.name !~* '\ypricing\y'
       AND pb.is_labor IS NOT TRUE
  )
  SELECT a.job_id, a.job_number, a.name, a.quantity, a.unit,
         'addon:' || CASE WHEN a.pricebook_item_id IS NOT NULL AND a.rn = 1 THEN a.pricebook_item_id::text ELSE a.line_id::text END AS item_key
    FROM adders a
   WHERE NOT EXISTS (
     SELECT 1 FROM job_material_order_overrides o
      WHERE o.job_id = a.job_id
        AND o.item_key = 'addon:' || CASE WHEN a.pricebook_item_id IS NOT NULL AND a.rn = 1 THEN a.pricebook_item_id::text ELSE a.line_id::text END);

  SELECT COUNT(*) INTO v_unresolved
    FROM production_jobs j
   WHERE j.org_id = p_org AND j.linked_proposal_id IS NULL AND j.accepted_proposal_id IS NULL
     AND EXISTS (SELECT 1 FROM supplier_orders so
                  WHERE so.org_id = p_org AND so.job_id = j.id AND COALESCE(so.kind, 'materials') = 'materials' AND so.status = 'sent'
                    AND so.last_sent_at < p_sent_before);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('job', job_number, 'key', item_key, 'line', name, 'qty', quantity, 'unit', unit) ORDER BY job_number, item_key), '[]'::jsonb)
    INTO v_rows FROM _aloso;
  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'would_insert', jsonb_array_length(v_rows), 'sent_jobs_without_proposal_id', v_unresolved, 'rows', v_rows);
  END IF;

  FOR r IN SELECT * FROM _aloso LOOP
    INSERT INTO job_material_order_overrides (org_id, job_id, item_key, qty_text, excluded, note)
    VALUES (p_org, r.job_id, r.item_key, NULL, true, NULL)
    ON CONFLICT (job_id, item_key) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      INSERT INTO release_backups.addon_lines_off_sent_orders (run_id, override_id, org_id, job_id, item_key, prev_row, applied_row)
      VALUES (v_run, v_id, p_org, r.job_id, r.item_key, NULL, jsonb_build_object('excluded', true, 'qty_text', NULL, 'note', NULL));
      v_done := v_done + 1;
    END IF;
    v_id := NULL;
  END LOOP;
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'inserted', v_done, 'sent_jobs_without_proposal_id', v_unresolved, 'rows', v_rows);
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_addon_lines_off_sent_orders(p_org uuid, p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_deleted int := 0;
  v_kept jsonb := '[]'::jsonb;
  b record;
BEGIN
  IF p_org IS NULL AND p_run IS NULL THEN RAISE EXCEPTION 'pass the org id or a run id'; END IF;
  FOR b IN SELECT * FROM release_backups.addon_lines_off_sent_orders
            WHERE undone_at IS NULL AND (p_org IS NULL OR org_id = p_org) AND (p_run IS NULL OR run_id = p_run) LOOP
    DELETE FROM job_material_order_overrides o
     WHERE o.id = b.override_id AND o.org_id = b.org_id AND o.job_id = b.job_id AND o.item_key = b.item_key
       AND o.excluded = true AND o.qty_text IS NULL AND o.note IS NULL AND o.vendor_id IS NULL AND o.material_source IS NULL;
    IF FOUND THEN
      v_deleted := v_deleted + 1;
    ELSE
      v_kept := v_kept || jsonb_build_object('job', b.job_id, 'key', b.item_key, 'reason', 'edited since the fix (or already gone)');
    END IF;
    UPDATE release_backups.addon_lines_off_sent_orders SET undone_at = now() WHERE run_id = b.run_id AND override_id = b.override_id;
  END LOOP;
  RETURN jsonb_build_object('deleted', v_deleted, 'kept', v_kept);
END $$;

REVOKE ALL ON FUNCTION release_backups.addon_lines_off_sent_orders(uuid, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_addon_lines_off_sent_orders(uuid, uuid) FROM PUBLIC;
