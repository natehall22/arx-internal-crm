-- Create the missing lead for deals that were made from a customer and never had one (opportunities.lead_id IS NULL).
--
-- WHY: the Customer File's "add-on opportunity" inserted a deal with lead_id NULL, so it never showed on Leads, in search by lead,
-- or in the lead reports (found on Precision: "Testing Tester", opportunity 838572a6-4537-4818-87af-f9a5310a9e19). The code now
-- creates the lead with the deal (lib/new-deal.ts insertCustomerDealWithLead); this repairs the existing rows.
--
-- WHAT IT DOES, per company, per lead-less deal that HAS a customer: inserts one lead (name / phone / email / address from the
-- customer; lat / lng, owner and created_at from the deal; source 'other'; status won / lost like the deal, else 'contacted' —
-- never 'new', so the untouched-lead reminder cannot fire) and sets opportunities.lead_id to it. Deals with no customer are only
-- COUNTED (nothing to build a lead from). leads.customer_id is NOT written (canvass reads it as "existing customer").
--
-- HOW THIS FILE RUNS (nothing is written to any existing table by running it as-is):
--   1. Running the whole file (re)creates a function + backup table in the private schema `release_backups` and nothing else.
--   2. Preview (read-only):  SELECT release_backups.create_leads_for_leadless_deals('<org id>', 'preview');
--   3. Apply, ONE company per run:  SELECT release_backups.create_leads_for_leadless_deals('<org id>', 'apply');
--   4. Undo, one command:  SELECT release_backups.undo_create_leads_for_leadless_deals('<org id>');   (or (NULL, '<run id>'))
-- Backup + undo: every change records the previous lead_id (NULL) AND the applied lead id. Undo only clears a deal that STILL holds
-- the applied lead, and only deletes the created lead when no foreign key anywhere points at it, so work done since is never lost.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.leadless_deal_leads (
  run_id          uuid        NOT NULL,
  opportunity_id  uuid        NOT NULL,
  org_id          uuid        NOT NULL,
  prev_lead_id    uuid        NULL,
  applied_lead_id uuid        NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now(),
  undone_at       timestamptz NULL,
  PRIMARY KEY (run_id, opportunity_id)
);

CREATE OR REPLACE FUNCTION release_backups.create_leads_for_leadless_deals(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_total int; v_with_customer int; v_no_customer int; v_done int := 0; v_oppwon int; v_in_pipeline_after int;
  r record; v_lead uuid;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;

  SELECT count(*) INTO v_total FROM opportunities WHERE org_id = p_org AND lead_id IS NULL;
  SELECT count(*) INTO v_with_customer FROM opportunities o
    WHERE o.org_id = p_org AND o.lead_id IS NULL AND EXISTS (SELECT 1 FROM customers c WHERE c.id = o.customer_id AND c.org_id = p_org);
  v_no_customer := v_total - v_with_customer;
  SELECT count(*) INTO v_oppwon FROM opportunities WHERE org_id = p_org AND lead_id IS NULL AND status::text = 'won';

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'wrote_nothing', true, 'org', p_org,
      'leadless_deals', v_total, 'leads_to_create', v_with_customer, 'skipped_no_customer', v_no_customer, 'of_which_won', v_oppwon,
      'sample', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM (
          SELECT o.id AS opportunity_id, o.status::text AS status, o.created_at, c.name AS customer, o.owner_user_id
            FROM opportunities o JOIN customers c ON c.id = o.customer_id AND c.org_id = p_org
           WHERE o.org_id = p_org AND o.lead_id IS NULL ORDER BY o.created_at DESC LIMIT 20) s));
  END IF;

  -- ---- apply: one function = one transaction; any failure rolls all of it back ----
  FOR r IN
    SELECT o.id AS opp_id, o.status::text AS opp_status, o.created_at, o.owner_user_id, o.address_text AS opp_addr, o.lat, o.lng,
           c.name, c.phone, c.email, c.address_text AS cust_addr
      FROM opportunities o JOIN customers c ON c.id = o.customer_id AND c.org_id = p_org
     WHERE o.org_id = p_org AND o.lead_id IS NULL
     ORDER BY o.created_at
     FOR UPDATE OF o
  LOOP
    INSERT INTO leads (org_id, owner_user_id, homeowner_name, phone, email, address_text, lat, lng, source, status, created_at)
    VALUES (p_org, r.owner_user_id, r.name, r.phone, r.email, coalesce(r.opp_addr, r.cust_addr), r.lat, r.lng, 'other',
            CASE r.opp_status WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'contacted' END::lead_status, r.created_at)
    RETURNING id INTO v_lead;
    INSERT INTO release_backups.leadless_deal_leads (run_id, opportunity_id, org_id, prev_lead_id, applied_lead_id)
    VALUES (v_run, r.opp_id, p_org, NULL, v_lead);
    UPDATE opportunities SET lead_id = v_lead WHERE id = r.opp_id AND org_id = p_org AND lead_id IS NULL;
    v_done := v_done + 1;
  END LOOP;

  IF v_done <> v_with_customer THEN
    RAISE EXCEPTION 'create leads: made %/% leads; rolled back', v_done, v_with_customer;
  END IF;
  SELECT count(*) INTO v_in_pipeline_after FROM leads l
    JOIN release_backups.leadless_deal_leads b ON b.applied_lead_id = l.id AND b.run_id = v_run WHERE public.lead_in_pipeline(l);
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org, 'leads_created', v_done, 'now_in_pipeline', v_in_pipeline_after,
                            'skipped_no_customer', v_no_customer,
                            'undo', format('SELECT release_backups.undo_create_leads_for_leadless_deals(%L);', p_org));
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_create_leads_for_leadless_deals(p_org uuid DEFAULT NULL, p_run uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE r record; fk record; v_unlinked int := 0; v_deleted int := 0; v_kept int := 0; v_ref boolean; v_n bigint;
BEGIN
  IF p_org IS NULL AND p_run IS NULL THEN RAISE EXCEPTION 'pass one org id or one run id — never all companies'; END IF;
  FOR r IN
    SELECT * FROM release_backups.leadless_deal_leads b
     WHERE b.undone_at IS NULL AND (p_org IS NULL OR b.org_id = p_org) AND (p_run IS NULL OR b.run_id = p_run)
  LOOP
    -- only a deal that STILL holds the applied lead goes back
    UPDATE opportunities SET lead_id = r.prev_lead_id WHERE id = r.opportunity_id AND org_id = r.org_id AND lead_id = r.applied_lead_id;
    IF FOUND THEN v_unlinked := v_unlinked + 1; END IF;
    -- delete the created lead only when no foreign key anywhere still points at it
    v_ref := false;
    FOR fk IN
      SELECT c.conrelid::regclass AS tbl, a.attname AS col
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f' AND c.confrelid = 'public.leads'::regclass AND array_length(c.conkey, 1) = 1
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.tbl, fk.col) INTO v_n USING r.applied_lead_id;
      IF v_n > 0 THEN v_ref := true; EXIT; END IF;
    END LOOP;
    IF v_ref THEN v_kept := v_kept + 1;
    ELSE DELETE FROM leads WHERE id = r.applied_lead_id AND org_id = r.org_id; v_deleted := v_deleted + 1; END IF;
    UPDATE release_backups.leadless_deal_leads SET undone_at = now() WHERE run_id = r.run_id AND opportunity_id = r.opportunity_id;
  END LOOP;
  RETURN jsonb_build_object('deals_unlinked', v_unlinked, 'leads_deleted', v_deleted, 'leads_kept_in_use', v_kept);
END;
$$;

REVOKE ALL ON FUNCTION release_backups.create_leads_for_leadless_deals(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_create_leads_for_leadless_deals(uuid, uuid) FROM PUBLIC;
