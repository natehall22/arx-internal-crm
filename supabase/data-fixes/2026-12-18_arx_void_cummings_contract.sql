-- ARX: void the Cummings installation agreement (Nathan, 2026-12-18: "Okay this cancelled out").
--
-- WHY: Cummings (deal a2e98961, marked lost 2026-12-17 by 2026-12-17_arx_two_won_deals_lost.sql) cancelled. Its installation
-- agreement b30e08c9 ($11,722.48, signed 2026-03-07) is still status 'completed', so every sales / Sisu / coaching / comp reader
-- (they all filter status = 'completed') keeps counting it. Owner-approved ONE-TIME exception to "a completed contract never
-- leaves completed": set it to 'voided' — the same end state the sign pipeline gives a superseded agreement. The PDF, the
-- signatures and every other column are kept. No commissions exist on the deal (checked: 0 rows).
--
-- HOW: running the file only (re)creates the backup table + functions in release_backups.
--   Preview: SELECT release_backups.arx_void_cummings_contract('preview');
--   Apply:   SELECT release_backups.arx_void_cummings_contract('apply');
--   Undo:    SELECT release_backups.undo_arx_void_cummings_contract();
-- Undo restores 'completed' only while the row is still 'voided', and deletes the note it added.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.arx_void_cummings_contract (
  run_id         uuid        NOT NULL PRIMARY KEY,
  contract_id    uuid        NOT NULL,
  prev_status    text        NOT NULL,
  prev_updated_at timestamptz NULL,
  activity_id    uuid        NULL,
  applied_at     timestamptz NOT NULL DEFAULT now(),
  undone_at      timestamptz NULL
);

CREATE OR REPLACE FUNCTION release_backups.arx_void_cummings_contract(p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  c_id  constant uuid := 'b30e08c9-9348-42d5-8ab9-9430f6c69fc1';
  c_opp constant uuid := 'a2e98961-4de2-4aa4-b93e-fdce58d3e6e2';
  v_owner uuid := (SELECT id FROM users WHERE org_id = '9089d4ad-f46c-405b-9798-6751d45a7051' AND full_name = 'Nathan Hall' ORDER BY created_at LIMIT 1);
  v_run uuid := gen_random_uuid();
  r record;
  v_act uuid;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  SELECT c.id, c.status::text AS status, c.updated_at, c.project_cost, c.customer_name, c.opportunity_id, c.pdf_storage_path,
         (SELECT o.status::text FROM opportunities o WHERE o.id = c.opportunity_id AND o.org_id = c_org) AS deal_status
    INTO r FROM order_form_contracts c WHERE c.id = c_id AND c.org_id = c_org;
  IF p_mode = 'preview' THEN RETURN to_jsonb(r); END IF;

  IF EXISTS (SELECT 1 FROM release_backups.arx_void_cummings_contract WHERE undone_at IS NULL) THEN RAISE EXCEPTION 'already applied; undo first'; END IF;
  IF r.id IS NULL OR r.status <> 'completed' OR r.opportunity_id IS DISTINCT FROM c_opp OR r.deal_status <> 'lost' THEN
    RAISE EXCEPTION 'refusing: expected the completed Cummings agreement on the lost deal (got %)', to_jsonb(r);
  END IF;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'Nathan Hall user not found on ARX'; END IF;

  UPDATE order_form_contracts SET status = 'voided' WHERE id = c_id AND org_id = c_org AND status = 'completed';
  INSERT INTO activities (org_id, opportunity_id, user_id, type, body)
  VALUES (c_org, c_opp, v_owner, 'status_change', 'Installation agreement voided: the customer cancelled. PDF kept.')
  RETURNING id INTO v_act;
  INSERT INTO release_backups.arx_void_cummings_contract (run_id, contract_id, prev_status, prev_updated_at, activity_id)
  VALUES (v_run, c_id, r.status, r.updated_at, v_act);
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'before', to_jsonb(r));
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_arx_void_cummings_contract()
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  b record;
  v_n int := 0;
BEGIN
  SELECT * INTO b FROM release_backups.arx_void_cummings_contract WHERE undone_at IS NULL LIMIT 1;
  IF b.run_id IS NULL THEN RETURN jsonb_build_object('restored', 0, 'why', 'nothing to undo'); END IF;
  UPDATE order_form_contracts SET status = b.prev_status::contract_signing_status
   WHERE id = b.contract_id AND org_id = c_org AND status = 'voided';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RETURN jsonb_build_object('restored', 0, 'why', 'contract is no longer voided; left as is'); END IF;
  DELETE FROM activities WHERE id = b.activity_id AND org_id = c_org;
  UPDATE release_backups.arx_void_cummings_contract SET undone_at = now() WHERE run_id = b.run_id;
  RETURN jsonb_build_object('restored', v_n, 'run_id', b.run_id);
END $$;
