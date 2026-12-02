-- Create the missing lead for deals that were made from a customer and never had one (opportunities.lead_id IS NULL).
--
-- WHY: the Customer File's "add-on opportunity" inserted a deal with lead_id NULL, so it never showed on Leads, in search by lead,
-- or in the lead reports (found on Precision: "Testing Tester", opportunity 838572a6-4537-4818-87af-f9a5310a9e19). The code now
-- creates the lead with the deal (lib/new-deal.ts insertCustomerDealWithLead); this repairs the existing rows.
--
-- WHAT IT DOES (same rule as the code, lib/new-deal.ts): per company, for each customer who has NO lead at all (no lead on any of
-- their deals, no lead linked to them) and at least one lead-less deal, inserts ONE lead for their OLDEST lead-less deal and sets
-- opportunities.lead_id to it. Customers who already have a lead are left alone (their add-on deals stay lead_id NULL on purpose: they
-- show in the Pipeline Deals view, and lost / contract routes write a deal's status onto its lead). Deals with no customer are only
-- COUNTED. The lead: name / phone / email / address from the customer; owner and created_at from the deal; source 'other'; status won /
-- lost like the deal, else 'contacted' (never 'new', so the untouched-lead reminder cannot fire); category from the customer when the
-- column exists; channel NULL; NO lat / lng (a lead with coordinates is a canvass pin); no closer. leads.customer_id is NOT written.
-- created_at is the deal's, so a lead can land in a PAST month's lead counts: the preview prints how many.
--
-- HOW THIS FILE RUNS (nothing is written to any existing table by running it as-is):
--   1. Running the whole file (re)creates a function + backup table in the private schema `release_backups` and nothing else.
--   2. Preview (read-only):  SELECT release_backups.create_leads_for_leadless_deals('<org id>', 'preview');
--   3. Apply, ONE company per run:  SELECT release_backups.create_leads_for_leadless_deals('<org id>', 'apply');
--   4. Undo, one command:  SELECT release_backups.undo_create_leads_for_leadless_deals('<org id>');   (or (NULL, '<run id>'))
-- Backup + undo: every change records the previous lead_id (NULL) AND the applied lead id. Undo only clears a deal that STILL holds
-- the applied lead. A lead that was edited since apply, or that anything besides the deal's own link points at (foreign keys,
-- notification json), is KEPT: its deal stays linked, the row is skipped and listed in the result.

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
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_total int; v_targets int; v_no_customer int; v_has_lead int; v_second int; v_past int; v_done int := 0; v_n int; v_after int;
  v_cat boolean; v_catval text; r record; v_lead uuid;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  v_cat := EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'category')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'category');

  CREATE TEMP TABLE IF NOT EXISTS _leadless_targets (opp_id uuid, customer_id uuid) ON COMMIT DROP;
  TRUNCATE _leadless_targets;
  -- the OLDEST lead-less deal of each customer who has no lead anywhere
  INSERT INTO _leadless_targets (opp_id, customer_id)
  SELECT DISTINCT ON (o.customer_id) o.id, o.customer_id
    FROM opportunities o
    JOIN customers c ON c.id = o.customer_id AND c.org_id = p_org
   WHERE o.org_id = p_org AND o.lead_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM opportunities o2 WHERE o2.org_id = p_org AND o2.customer_id = o.customer_id AND o2.lead_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.org_id = p_org AND l.customer_id = o.customer_id)
   ORDER BY o.customer_id, o.created_at, o.id;

  SELECT count(*) INTO v_total FROM opportunities WHERE org_id = p_org AND lead_id IS NULL;
  SELECT count(*) INTO v_targets FROM _leadless_targets;
  SELECT count(*) INTO v_no_customer FROM opportunities o
    WHERE o.org_id = p_org AND o.lead_id IS NULL AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = o.customer_id AND c.org_id = p_org);
  SELECT count(*) INTO v_second FROM opportunities o
    WHERE o.org_id = p_org AND o.lead_id IS NULL AND o.customer_id IN (SELECT customer_id FROM _leadless_targets)
      AND o.id NOT IN (SELECT opp_id FROM _leadless_targets);
  v_has_lead := v_total - v_no_customer - v_targets - v_second;
  SELECT count(*) INTO v_past FROM _leadless_targets t JOIN opportunities o ON o.id = t.opp_id
    WHERE o.created_at < date_trunc('month', now());

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'wrote_nothing', true, 'org', p_org,
      'leadless_deals', v_total, 'leads_to_create', v_targets,
      'left_alone_customer_already_has_a_lead', v_has_lead, 'left_alone_later_deals_of_new_leads_customers', v_second, 'skipped_no_customer', v_no_customer,
      'leads_dated_in_past_months', v_past,
      'sample', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM (
          SELECT o.id AS opportunity_id, o.status::text AS status, o.created_at, c.name AS customer, o.owner_user_id
            FROM _leadless_targets t JOIN opportunities o ON o.id = t.opp_id JOIN customers c ON c.id = t.customer_id
           ORDER BY o.created_at DESC LIMIT 20) s));
  END IF;

  -- ---- apply: one function = one transaction; any failure rolls all of it back ----
  FOR r IN
    SELECT o.id AS opp_id, o.customer_id, o.status::text AS opp_status, o.created_at, o.owner_user_id, o.address_text AS opp_addr,
           c.name, c.phone, c.email, c.address_text AS cust_addr
      FROM _leadless_targets t JOIN opportunities o ON o.id = t.opp_id AND o.org_id = p_org JOIN customers c ON c.id = t.customer_id
     ORDER BY o.created_at
     FOR UPDATE OF o
  LOOP
    -- re-check under the row lock: a lead may have been linked since the target list was built
    CONTINUE WHEN (SELECT lead_id FROM opportunities WHERE id = r.opp_id) IS NOT NULL;
    INSERT INTO leads (org_id, owner_user_id, homeowner_name, phone, email, address_text, source, channel, status, created_at)
    VALUES (p_org, r.owner_user_id, r.name, r.phone, r.email, coalesce(r.opp_addr, r.cust_addr), 'other', NULL,
            CASE r.opp_status WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'contacted' END::lead_status, r.created_at)
    RETURNING id INTO v_lead;
    IF v_cat THEN
      EXECUTE 'SELECT category FROM customers WHERE id = $1 AND org_id = $2' INTO v_catval USING r.customer_id, p_org;
      IF v_catval IS NOT NULL THEN EXECUTE 'UPDATE leads SET category = $1 WHERE id = $2 AND org_id = $3' USING v_catval, v_lead, p_org; END IF;
    END IF;
    INSERT INTO release_backups.leadless_deal_leads (run_id, opportunity_id, org_id, prev_lead_id, applied_lead_id)
    VALUES (v_run, r.opp_id, p_org, NULL, v_lead);
    UPDATE opportunities SET lead_id = v_lead WHERE id = r.opp_id AND org_id = p_org AND lead_id IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'create leads: deal % was not linked; rolled back', r.opp_id; END IF;
    v_done := v_done + 1;
  END LOOP;

  SELECT count(*) INTO v_after FROM leads l
    JOIN release_backups.leadless_deal_leads b ON b.applied_lead_id = l.id AND b.run_id = v_run WHERE public.lead_in_pipeline(l);
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org, 'leads_created', v_done, 'now_in_pipeline', v_after,
                            'skipped_no_customer', v_no_customer,
                            'undo', format('SELECT release_backups.undo_create_leads_for_leadless_deals(%L);', p_org));
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_create_leads_for_leadless_deals(p_org uuid DEFAULT NULL, p_run uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record; fk record; v_unlinked int := 0; v_deleted int := 0; v_n bigint; v_ref boolean; v_edited boolean; v_n2 int;
  v_kept jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS NULL AND p_run IS NULL THEN RAISE EXCEPTION 'pass one org id or one run id — never all companies'; END IF;
  FOR r IN
    SELECT * FROM release_backups.leadless_deal_leads b
     WHERE b.undone_at IS NULL AND (p_org IS NULL OR b.org_id = p_org) AND (p_run IS NULL OR b.run_id = p_run)
  LOOP
    -- 1. decide keep-vs-delete FIRST. Kept = edited since apply, or anything other than this deal's own link points at the lead.
    v_ref := false;
    SELECT (l.updated_at > r.applied_at) INTO v_edited FROM leads l WHERE l.id = r.applied_lead_id AND l.org_id = r.org_id;
    IF coalesce(v_edited, false) THEN v_ref := true; END IF;
    IF NOT v_ref AND EXISTS (SELECT 1 FROM notifications WHERE data->>'lead_id' = r.applied_lead_id::text) THEN v_ref := true; END IF;
    IF NOT v_ref THEN
      FOR fk IN
        SELECT c.conrelid::regclass AS tbl, a.attname AS col, (c.conrelid = 'public.opportunities'::regclass) AS is_opps
          FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
         WHERE c.contype = 'f' AND c.confrelid = 'public.leads'::regclass AND array_length(c.conkey, 1) = 1
      LOOP
        IF fk.is_opps THEN
          EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1 AND id <> $2', fk.tbl, fk.col) INTO v_n USING r.applied_lead_id, r.opportunity_id;
        ELSE
          EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.tbl, fk.col) INTO v_n USING r.applied_lead_id;
        END IF;
        IF v_n > 0 THEN v_ref := true; EXIT; END IF;
      END LOOP;
    END IF;
    -- 2. kept: leave the deal linked, change nothing, report it (a later undo run looks at it again)
    IF v_ref THEN
      v_kept := v_kept || jsonb_build_object('opportunity_id', r.opportunity_id, 'lead_id', r.applied_lead_id, 'edited_since_apply', coalesce(v_edited, false));
      CONTINUE;
    END IF;
    -- 3. delete path: unlink the deal (only if it STILL holds the applied lead), then delete the lead
    UPDATE opportunities SET lead_id = r.prev_lead_id WHERE id = r.opportunity_id AND org_id = r.org_id AND lead_id = r.applied_lead_id;
    GET DIAGNOSTICS v_n2 = ROW_COUNT;
    v_unlinked := v_unlinked + v_n2;
    IF EXISTS (SELECT 1 FROM opportunities WHERE id = r.opportunity_id AND lead_id = r.applied_lead_id) THEN
      CONTINUE; -- not unlinked: never delete a lead a deal still holds
    END IF;
    DELETE FROM leads WHERE id = r.applied_lead_id AND org_id = r.org_id;
    v_deleted := v_deleted + 1;
    UPDATE release_backups.leadless_deal_leads SET undone_at = now() WHERE run_id = r.run_id AND opportunity_id = r.opportunity_id;
  END LOOP;
  RETURN jsonb_build_object('deals_unlinked', v_unlinked, 'leads_deleted', v_deleted, 'kept_still_linked', v_kept, 'kept_count', jsonb_array_length(v_kept));
END;
$$;

REVOKE ALL ON FUNCTION release_backups.create_leads_for_leadless_deals(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_create_leads_for_leadless_deals(uuid, uuid) FROM PUBLIC;
