-- Take bad "truth" measurements out of the Instant Estimate accuracy checks (instant_estimate_checks).
--
-- WHY: the lidar eval (scripts/lidar-roof-eval.ts --db) found 8 checks whose truth is a PARTIAL manual measure of the house (a 1-facet
-- porch / one wing), not the roof, so the estimate looks 70-700% "wrong" when it is right. Verified read-only 2026-12-02 against the same
-- deal's other measurements and the carrier fixtures. They also feed instant_estimate_calibration (the per-source price factor), so
-- they pull the lidar factor down.
--
-- HOW "UNTRUSTED" IS REPRESENTED (no new column, no view change): the calibration view only counts truth_source IN
-- ('carrier_report','manual','in_house_manual','lidar_reviewed'). So an untrusted check keeps its row and gets
-- truth_source = 'untrusted:<old value>' (e.g. 'untrusted:in_house_manual'), which the view ignores. The eval (dbCases) skips
-- 'untrusted:%'. Known limit: rpt_instant_estimate_accuracy (the Reports page) has no trust filter and still lists these rows.
--
-- WHAT IT CHANGES (8 rows, matched by id, all in the one company 9089d4ad-f46c-405b-9798-6751d45a7051):
--   untrust  8baf1809  1101 Mt Olivet Rd   truth 4.98 sq (1 facet; the deal's other measure is 4.90) vs a 37.6 sq roof
--   untrust  de388ad1  422 Union St S      truth 8.3 sq (5 facets, 3/12; other measure 8.89) vs 34.3 sq - truth partial, or the estimate merged a neighbour: check on the map
--   untrust  803c2f69  5811 Gettysburg     truth 10.4 sq (3 facets) vs 25.5 sq - looks partial, only one measure exists
--   untrust  8d2135e8  521 Florence Ave    truth 6.22 sq (in_house_reviewed); the carrier fixture for the same house says 12.65 sq
--   untrust  386aab46  8313 Denbur Dr      truth 14.83 sq (1 facet); the carrier fixture for the same house says 27.53 sq
--   untrust  c214bd0d  99 N Scalybark      truth 18.9 sq on a deal with NO job; the same address has a second deal WITH a job (6257b6ed) whose
--                                          truth is 25.5 sq. The two conflict, so the job-less one is untrusted and the job-backed one is kept.
--                                          (NOT relabelled to 31.63: that measure belongs to a different house, 808 Rogers Lake.)
--   relabel  30a9a576  624 Seldon Dr       truth 6.76 -> 17.91 sq (the deal's 9-facet, hand-drawn measure 5d0c3bc6; classifies in_house_manual)
--   relabel  098253cc  1210 Holland St     truth 8.25 -> 14.63 sq (the deal's 11-facet, hand-drawn measure bd304a6b; classifies in_house_manual)
-- A relabel also rewrites notes ("measurement <id>") so the check points at the measure it now grades against.
--
-- NOT CHANGED, and why: the nightly accuracy cron picks truth with pickTruthRow (best source, then NEWEST). When a new estimate version
-- runs, it can re-create a check from the same bad measure for these deals. Fixing that is a code change (prefer most facets / largest
-- total, like the eval now does) - this data fix does not stop it. 808 Rogers Lake has 3 measures (18.9 / 31.63 / 36.37 sq); the check
-- uses the newest, 36.37 - left alone, owner to confirm.
--
-- HOW THIS FILE RUNS (nothing is written to any existing table by running it as-is):
--   1. Running the whole file (re)creates functions + a backup table in the private schema `release_backups` and nothing else.
--   2. Preview (read-only; also prints the calibration factor before / after):
--        SELECT release_backups.untrust_bad_roof_truths('9089d4ad-f46c-405b-9798-6751d45a7051', 'preview');
--   3. Apply:  SELECT release_backups.untrust_bad_roof_truths('9089d4ad-f46c-405b-9798-6751d45a7051', 'apply');
--   4. Undo:   SELECT release_backups.undo_untrust_bad_roof_truths('9089d4ad-f46c-405b-9798-6751d45a7051');   (or (NULL, '<run id>'))
-- A row is only changed if it STILL holds the expected previous values (truth_source, truth_base_squares, notes); anything else is
-- skipped and listed. Undo only reverts a row that STILL equals the applied values; a row edited since is kept and listed.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.roof_truth_fixes (
  run_id                     uuid          NOT NULL,
  check_id                   uuid          NOT NULL,
  org_id                     uuid          NOT NULL,
  prev_truth_source          text          NULL,
  prev_truth_base_squares    numeric       NULL,
  prev_notes                 text          NULL,
  applied_truth_source       text          NULL,
  applied_truth_base_squares numeric       NULL,
  applied_notes              text          NULL,
  applied_at                 timestamptz   NOT NULL DEFAULT now(),
  undone_at                  timestamptz   NULL,
  PRIMARY KEY (run_id, check_id)
);

-- The fixed list. action: 'untrust' | 'relabel'. exp_* = what the row must hold right now; new_measure_id/new_squares only for relabel.
CREATE OR REPLACE FUNCTION release_backups.roof_truth_fix_list()
RETURNS TABLE (check_id uuid, label text, action text, exp_truth_source text, exp_truth_squares numeric, new_measure_id uuid, new_squares numeric)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    ('8baf1809-9f99-4b9c-b5ef-196e5141511f'::uuid, '1101 Mt Olivet Rd',    'untrust', 'in_house_manual',   4.98::numeric,  NULL::uuid, NULL::numeric),
    ('de388ad1-4fd0-4f7c-bf04-5ad1ee5b0e7b'::uuid, '422 Union St S',       'untrust', 'in_house_manual',   8.3::numeric,   NULL, NULL),
    ('803c2f69-deb6-4674-ad48-b84e424df5d3'::uuid, '5811 Gettysburg Dr NW','untrust', 'in_house_manual',   10.4::numeric,  NULL, NULL),
    ('8d2135e8-40db-41d1-a9be-ca031f7a0abe'::uuid, '521 Florence Ave',     'untrust', 'in_house_reviewed', 6.22::numeric,  NULL, NULL),
    ('386aab46-eed5-43cf-b2ac-bca9872d45bc'::uuid, '8313 Denbur Dr',       'untrust', 'in_house_manual',   14.83::numeric, NULL, NULL),
    ('c214bd0d-79fa-479e-a56e-2a4b9321dd26'::uuid, '99 N Scalybark Trail (job-less deal)', 'untrust', 'in_house_manual', 18.9::numeric, NULL, NULL),
    ('30a9a576-1ccf-432d-b171-acff112ddc89'::uuid, '624 Seldon Dr',        'relabel', 'in_house_manual',   6.76::numeric,  '5d0c3bc6-553a-468b-8525-3f08ca571bda'::uuid, 17.91::numeric),
    ('098253cc-31da-4965-92d2-b8d1a725f0c5'::uuid, '1210 Holland St',      'relabel', 'in_house_manual',   8.25::numeric,  'bd304a6b-cb9e-4a3c-8b7c-08b75266d392'::uuid, 14.63::numeric)
  ) AS t(check_id, label, action, exp_truth_source, exp_truth_squares, new_measure_id, new_squares);
$$;

CREATE OR REPLACE FUNCTION release_backups.untrust_bad_roof_truths(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_rows jsonb; v_cal jsonb; v_done int := 0; v_skipped jsonb := '[]'::jsonb; r record; v_n int;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;

  -- per fix row: is it still in the expected state, and for a relabel does the new measure exist, belong to the same deal and hold that total?
  CREATE TEMP TABLE _rtf ON COMMIT DROP AS
  SELECT f.check_id, f.label, f.action, f.new_measure_id, f.new_squares,
         c.truth_source AS cur_src, c.truth_base_squares AS cur_sq, c.notes AS cur_notes,
         CASE f.action WHEN 'untrust' THEN 'untrusted:' || f.exp_truth_source ELSE f.exp_truth_source END AS new_src,
         CASE f.action WHEN 'relabel' THEN f.new_squares ELSE c.truth_base_squares END AS new_sq,
         CASE f.action WHEN 'relabel' THEN 'measurement ' || f.new_measure_id::text ELSE c.notes END AS new_notes,
         (c.id IS NOT NULL AND c.org_id = p_org AND c.truth_source = f.exp_truth_source AND c.truth_base_squares = f.exp_truth_squares
            AND (f.action <> 'relabel' OR EXISTS (
                  SELECT 1 FROM roof_measurements m
                   WHERE m.id = f.new_measure_id AND m.org_id = p_org AND m.opportunity_id = c.opportunity_id
                     AND m.status = 'completed' AND m.total_squares = f.new_squares))) AS eligible
    FROM release_backups.roof_truth_fix_list() f
    LEFT JOIN instant_estimate_checks c ON c.id = f.check_id AND c.org_id = p_org;

  -- calibration factor per measure source, as the view computes it (newest check per deal, trusted sources, 365 days), now vs after the fix
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'measure_source'), '[]'::jsonb) INTO v_cal FROM (
    WITH c2 AS (
      SELECT c.*, CASE WHEN t.eligible THEN t.new_src ELSE c.truth_source END AS ts2,
             CASE WHEN t.eligible THEN t.new_sq ELSE c.truth_base_squares END AS t2
        FROM instant_estimate_checks c LEFT JOIN _rtf t ON t.check_id = c.id
       WHERE c.org_id = p_org
    ), lat AS (
      SELECT DISTINCT ON (COALESCE(opportunity_id, production_job_id, id)) measure_source, truth_base_squares AS t, t2, ts2,
             est_base_squares / NULLIF(COALESCE(NULLIF(calibration_factor, 0), 1), 0) AS raw
        FROM c2
       WHERE created_at >= now() - interval '365 days'
         AND truth_source IN ('carrier_report', 'manual', 'in_house_manual', 'lidar_reviewed')
         AND NOT (truth_source = 'lidar_reviewed' AND measure_source = 'lidar')
         AND truth_base_squares > 0 AND est_base_squares > 0 AND measure_source IS NOT NULL AND measure_source NOT LIKE 'error:%'
       ORDER BY COALESCE(opportunity_id, production_job_id, id), created_at DESC
    )
    SELECT jsonb_build_object('measure_source', l.measure_source,
             'n_now', count(*), 'median_ratio_now', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY l.t / l.raw))::numeric, 4),
             'n_after', count(*) FILTER (WHERE l.ts2 IN ('carrier_report', 'manual', 'in_house_manual', 'lidar_reviewed')),
             'median_ratio_after', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY l.t2 / l.raw) FILTER (WHERE l.ts2 IN ('carrier_report', 'manual', 'in_house_manual', 'lidar_reviewed')))::numeric, 4)) AS x
      FROM lat l WHERE l.raw > 0 GROUP BY l.measure_source
  ) q;

  SELECT coalesce(jsonb_agg(jsonb_build_object('check_id', check_id, 'label', label, 'action', action, 'eligible', eligible,
           'now', jsonb_build_object('truth_source', cur_src, 'truth_base_squares', cur_sq),
           'after', jsonb_build_object('truth_source', new_src, 'truth_base_squares', new_sq)) ORDER BY label), '[]'::jsonb)
    INTO v_rows FROM _rtf;

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'wrote_nothing', true, 'org', p_org,
      'rows', v_rows, 'will_change', (SELECT count(*) FROM _rtf WHERE eligible), 'will_skip', (SELECT count(*) FROM _rtf WHERE NOT eligible),
      'calibration', v_cal, 'note', 'median_ratio = the lidar price factor before clamping (applied clamped to 0.85-1.15 and only when n >= 8)');
  END IF;

  -- ---- apply: one function = one transaction; any failure rolls all of it back ----
  FOR r IN SELECT * FROM _rtf ORDER BY label LOOP
    IF NOT r.eligible THEN
      v_skipped := v_skipped || jsonb_build_object('check_id', r.check_id, 'label', r.label, 'now', jsonb_build_object('truth_source', r.cur_src, 'truth_base_squares', r.cur_sq));
      CONTINUE;
    END IF;
    INSERT INTO release_backups.roof_truth_fixes (run_id, check_id, org_id, prev_truth_source, prev_truth_base_squares, prev_notes,
                                                  applied_truth_source, applied_truth_base_squares, applied_notes)
    VALUES (v_run, r.check_id, p_org, r.cur_src, r.cur_sq, r.cur_notes, r.new_src, r.new_sq, r.new_notes);
    UPDATE instant_estimate_checks SET truth_source = r.new_src, truth_base_squares = r.new_sq, notes = r.new_notes, updated_at = now()
     WHERE id = r.check_id AND org_id = p_org AND truth_source = r.cur_src AND truth_base_squares = r.cur_sq
       AND notes IS NOT DISTINCT FROM r.cur_notes;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'roof truth fix: check % changed under us; rolled back', r.check_id; END IF;
    v_done := v_done + 1;
  END LOOP;

  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org, 'rows_changed', v_done, 'skipped', v_skipped,
    'calibration_expected', v_cal, 'undo', format('SELECT release_backups.undo_untrust_bad_roof_truths(%L);', p_org));
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_untrust_bad_roof_truths(p_org uuid DEFAULT NULL, p_run uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record; v_n int; v_reverted int := 0; v_kept jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS NULL AND p_run IS NULL THEN RAISE EXCEPTION 'pass one org id or one run id — never all companies'; END IF;
  FOR r IN
    SELECT * FROM release_backups.roof_truth_fixes b
     WHERE b.undone_at IS NULL AND (p_org IS NULL OR b.org_id = p_org) AND (p_run IS NULL OR b.run_id = p_run)
     ORDER BY b.applied_at DESC
  LOOP
    -- only a row that STILL equals what apply wrote is put back
    UPDATE instant_estimate_checks
       SET truth_source = r.prev_truth_source, truth_base_squares = r.prev_truth_base_squares, notes = r.prev_notes, updated_at = now()
     WHERE id = r.check_id AND org_id = r.org_id
       AND truth_source IS NOT DISTINCT FROM r.applied_truth_source
       AND truth_base_squares IS NOT DISTINCT FROM r.applied_truth_base_squares
       AND notes IS NOT DISTINCT FROM r.applied_notes;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN
      v_reverted := v_reverted + 1;
      UPDATE release_backups.roof_truth_fixes SET undone_at = now() WHERE run_id = r.run_id AND check_id = r.check_id;
    ELSE
      v_kept := v_kept || jsonb_build_object('check_id', r.check_id, 'reason', 'row changed since apply (or gone); left as it is');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('rows_reverted', v_reverted, 'kept', v_kept, 'kept_count', jsonb_array_length(v_kept));
END;
$$;

REVOKE ALL ON FUNCTION release_backups.roof_truth_fix_list() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.untrust_bad_roof_truths(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_untrust_bad_roof_truths(uuid, uuid) FROM PUBLIC;
