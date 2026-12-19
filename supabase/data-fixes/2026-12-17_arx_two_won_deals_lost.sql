-- ARX: two deals wrongly marked won are lost (Nathan, 2026-12-17: "yep both are lost").
--
-- WHY: Cummings (2026-02-17) and Caskey (2026-03-05) are status 'won' with no job, and their lead still sits at 'inspection'.
-- Nathan confirmed both are lost (Cummings cancelled; Caskey never sold). The app's "Mark as lost" (lib/opportunity-lost.ts)
-- only shows on OPEN deals, so this does the same three writes for these two rows: opportunity -> lost, its lead -> lost,
-- and a status_change activity note. closed_at: the opportunity_closed_at trigger stamps now() on the status change; a second
-- update (status unchanged, so the trigger leaves it) dates the close to the deal's own created_at, so today's win-rate /
-- lost counts don't move.
--
-- HOW: running the file only (re)creates the backup table + functions in release_backups.
--   Preview: SELECT release_backups.arx_two_won_deals_lost('preview');
--   Apply:   SELECT release_backups.arx_two_won_deals_lost('apply');
--   Undo:    SELECT release_backups.undo_arx_two_won_deals_lost();
-- Undo restores only rows still holding exactly the applied values (opportunity still lost with the applied closed_at, lead still
-- lost) and deletes the activity note it added.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.arx_two_won_deals_lost (
  run_id          uuid        NOT NULL,
  opportunity_id  uuid        NOT NULL,
  prev_status     text        NOT NULL,
  prev_closed_at  timestamptz NULL,
  applied_closed_at timestamptz NOT NULL,
  lead_id         uuid        NULL,
  prev_lead_status text       NULL,
  activity_id     uuid        NULL,
  applied_at      timestamptz NOT NULL DEFAULT now(),
  undone_at       timestamptz NULL,
  PRIMARY KEY (run_id, opportunity_id)
);

CREATE OR REPLACE FUNCTION release_backups.arx_two_won_deals_lost(p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  c_ids constant uuid[] := ARRAY['a2e98961-4de2-4aa4-b93e-fdce58d3e6e2', 'c339823a-e5a1-43b9-b193-141e72d5897e']::uuid[];
  c_owner constant uuid := (SELECT id FROM users WHERE org_id = '9089d4ad-f46c-405b-9798-6751d45a7051' AND full_name = 'Nathan Hall' ORDER BY created_at LIMIT 1);
  v_run uuid := gen_random_uuid();
  v_rows jsonb;
  r record;
  v_act uuid;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;

  SELECT jsonb_agg(jsonb_build_object('opportunity', o.id, 'customer', c.name, 'status', o.status, 'closed_at', o.closed_at,
           'created_at', o.created_at, 'lead', o.lead_id, 'lead_status', l.status,
           'has_job', EXISTS (SELECT 1 FROM projects p JOIN production_jobs j ON j.project_id = p.id WHERE p.opportunity_id = o.id)))
    INTO v_rows
    FROM opportunities o JOIN customers c ON c.id = o.customer_id LEFT JOIN leads l ON l.id = o.lead_id
   WHERE o.org_id = c_org AND o.id = ANY (c_ids);

  IF p_mode = 'preview' THEN RETURN jsonb_build_object('mode', 'preview', 'rows', v_rows); END IF;

  IF EXISTS (SELECT 1 FROM release_backups.arx_two_won_deals_lost WHERE undone_at IS NULL) THEN
    RAISE EXCEPTION 'already applied (run in release_backups.arx_two_won_deals_lost); undo first';
  END IF;
  IF c_owner IS NULL THEN RAISE EXCEPTION 'Nathan Hall user not found on ARX'; END IF;
  IF (SELECT count(*) FROM opportunities o WHERE o.org_id = c_org AND o.id = ANY (c_ids) AND o.status = 'won'
        AND NOT EXISTS (SELECT 1 FROM projects p JOIN production_jobs j ON j.project_id = p.id WHERE p.opportunity_id = o.id)) <> 2 THEN
    RAISE EXCEPTION 'expected exactly 2 won ARX deals with no job; refusing (data changed since review)';
  END IF;

  FOR r IN SELECT o.id, o.status, o.closed_at, o.created_at, o.lead_id, l.status AS lead_status
             FROM opportunities o LEFT JOIN leads l ON l.id = o.lead_id AND l.org_id = c_org
            WHERE o.org_id = c_org AND o.id = ANY (c_ids) LOOP
    UPDATE opportunities SET status = 'lost' WHERE id = r.id AND org_id = c_org;          -- trigger stamps closed_at = now()
    UPDATE opportunities SET closed_at = r.created_at WHERE id = r.id AND org_id = c_org; -- status unchanged: trigger keeps this
    IF r.lead_id IS NOT NULL THEN
      UPDATE leads SET status = 'lost' WHERE id = r.lead_id AND org_id = c_org;
    END IF;
    INSERT INTO activities (org_id, opportunity_id, user_id, type, body)
    VALUES (c_org, r.id, c_owner, 'status_change', 'Opportunity marked as lost.')
    RETURNING id INTO v_act;
    INSERT INTO release_backups.arx_two_won_deals_lost (run_id, opportunity_id, prev_status, prev_closed_at, applied_closed_at, lead_id, prev_lead_status, activity_id)
    VALUES (v_run, r.id, r.status, r.closed_at, r.created_at, r.lead_id, r.lead_status, v_act);
  END LOOP;

  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'before', v_rows);
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_arx_two_won_deals_lost()
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  r record;
  v_restored int := 0;
  v_kept jsonb := '[]'::jsonb;
BEGIN
  FOR r IN SELECT * FROM release_backups.arx_two_won_deals_lost WHERE undone_at IS NULL LOOP
    IF EXISTS (SELECT 1 FROM opportunities WHERE id = r.opportunity_id AND org_id = c_org AND status = 'lost' AND closed_at = r.applied_closed_at) THEN
      UPDATE opportunities SET status = r.prev_status::opportunity_status WHERE id = r.opportunity_id AND org_id = c_org;        -- trigger stamps now()
      UPDATE opportunities SET closed_at = r.prev_closed_at WHERE id = r.opportunity_id AND org_id = c_org;  -- back to the old value
      IF r.lead_id IS NOT NULL THEN
        UPDATE leads SET status = r.prev_lead_status::lead_status WHERE id = r.lead_id AND org_id = c_org AND status = 'lost';
      END IF;
      DELETE FROM activities WHERE id = r.activity_id AND org_id = c_org;
      UPDATE release_backups.arx_two_won_deals_lost SET undone_at = now() WHERE run_id = r.run_id AND opportunity_id = r.opportunity_id;
      v_restored := v_restored + 1;
    ELSE
      v_kept := v_kept || jsonb_build_object('opportunity', r.opportunity_id, 'why', 'changed since apply; left as is');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('restored', v_restored, 'kept', v_kept);
END $$;
