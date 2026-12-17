-- ===================================================================================================================
-- Expanders: the ONE writer of the sample rows. The recipe (precision_sample_recipe()) is a list of calls made by
-- scripts/precision-samples/build.ts; each call below turns into the rows the app itself would have written.
-- Ids are name-based: ps_id('<kind>:<key>') = md5 of a fixed prefix + the key, so preview, dry run, apply and undo all agree.
-- ===================================================================================================================
CREATE OR REPLACE FUNCTION release_backups.ps_id(p_key text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT md5('precision-sample-2026-12-17:' || p_key)::uuid
$$;
-- 'k:<key>' -> a sample id; anything else is a real uuid (or null).
CREATE OR REPLACE FUNCTION release_backups.ps_ref(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p IS NULL OR p = '' THEN NULL WHEN p LIKE 'k:%' THEN release_backups.ps_id(substr(p, 3)) ELSE p::uuid END
$$;
-- Company-local wall clock -> instant (DST-safe: Postgres resolves the offset for that date in that zone).
CREATE OR REPLACE FUNCTION release_backups.ps_at(p_ymd text, p_hm text DEFAULT '09:00') RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_ymd IS NULL THEN NULL ELSE ((p_ymd || ' ' || p_hm)::timestamp AT TIME ZONE (SELECT o.timezone FROM public.orgs o WHERE o.id = release_backups.precision_sample_org())) END
$$;
CREATE OR REPLACE FUNCTION release_backups.ps_note() RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'Sample data (demo) - removed before real data starts'::text $$;

-- Insert one row (columns = the object's keys; org_id added for company tables) and record it in the manifest.
CREATE OR REPLACE FUNCTION release_backups.ps_ins(p_run uuid, p_tbl text, p_obj jsonb, p_key text DEFAULT 'id') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_rel text; v_cols text; v_id uuid; v_seq int; v_obj jsonb := jsonb_strip_nulls(p_obj);
BEGIN
  IF p_tbl NOT IN ('auth.users', 'job_invoice_items', 'invoice_payments') AND NOT (v_obj ? 'org_id') THEN
    v_obj := v_obj || jsonb_build_object('org_id', release_backups.precision_sample_org());
  END IF;
  v_rel := CASE WHEN p_tbl = 'auth.users' THEN 'auth.users' ELSE format('public.%I', p_tbl) END;
  SELECT string_agg(format('%I', k), ', ') INTO v_cols FROM jsonb_object_keys(v_obj) k;
  EXECUTE format('INSERT INTO %s (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1) RETURNING %I', v_rel, v_cols, v_cols, v_rel, p_key) INTO v_id USING v_obj;
  v_seq := coalesce(nullif(current_setting('release_backups.ps_seq', true), ''), '0')::int + 1;
  PERFORM set_config('release_backups.ps_seq', v_seq::text, true);
  INSERT INTO release_backups.precision_sample_rows (run_id, seq, tbl, key_col, row_id, kind, org_id) VALUES (p_run, v_seq, p_tbl, p_key, v_id, 'inserted', release_backups.precision_sample_org());
  RETURN v_id;
END $$;

-- Replays the recipe. Returns one row per table with the count inserted.
CREATE OR REPLACE FUNCTION release_backups.precision_sample_insert(p_run uuid)
RETURNS TABLE (tbl text, n bigint) LANGUAGE plpgsql AS $$
DECLARE
  R jsonb := release_backups.precision_sample_recipe();
  LD jsonb := R->'lines';        -- line dictionary [name, desc, unit, price, item, optKey, optName]
  DANA uuid := release_backups.ps_id('user:dana');
  c jsonb; a jsonb; x jsonb; l jsonb; d jsonb;
  k text; v_id uuid; v_cust record; v_prop record; v_lead uuid; v_opp uuid; v_prop_id uuid; v_proposal uuid; v_project uuid; v_job uuid; v_inv uuid; v_pay uuid;
  v_total numeric; v_sum bigint; v_paid bigint; v_i int; v_status text; v_signed timestamptz; v_scope text; v_addr text; v_lat float8; v_lng float8; v_plan record; v_price numeric;
  v_c uuid; v_pj uuid; v_name text; v_desc text; v_unit text; v_item uuid; v_lt numeric; v_qty numeric; v_up numeric; v_days int; v_trades text[];
BEGIN
  PERFORM set_config('release_backups.ps_seq', '0', true);
  FOR c IN SELECT * FROM jsonb_array_elements(R->'calls') LOOP
    a := c->1;
    CASE c->>0
    WHEN 'user' THEN
      v_id := release_backups.ps_id('user:' || (a->>'k'));
      PERFORM release_backups.ps_ins(p_run, 'auth.users', jsonb_build_object(
        -- Token / change columns are '' (never NULL) like every existing auth row: NULL there breaks auth.admin.listUsers for the
        -- whole project. encrypted_password '' = no password (nothing can match it).
        'instance_id', '00000000-0000-0000-0000-000000000000', 'id', v_id, 'aud', 'authenticated', 'role', 'authenticated', 'email', a->>'email',
        'encrypted_password', '', 'confirmation_token', '', 'recovery_token', '', 'email_change_token_new', '', 'email_change', '',
        'email_change_token_current', '', 'phone_change', '', 'phone_change_token', '', 'reauthentication_token', '', 'email_change_confirm_status', 0,
        'banned_until', '2999-01-01T00:00:00Z', 'raw_app_meta_data', jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'sample', true),
        'raw_user_meta_data', jsonb_build_object('full_name', a->>'name', 'sample', true), 'is_sso_user', false, 'is_anonymous', false,
        'created_at', release_backups.ps_at('2026-01-05', '08:00'), 'updated_at', release_backups.ps_at('2026-01-05', '08:00')));
      PERFORM release_backups.ps_ins(p_run, 'users', jsonb_build_object('id', v_id, 'role', a->>'role', 'full_name', a->>'name', 'phone', a->>'phone',
        'active', true, 'is_test_account', false, 'show_in_reports', true, 'dashboard_view', a->>'dash', 'ui_prefs', jsonb_build_object('sample', true),
        'created_at', release_backups.ps_at('2026-01-05', '08:00')));
    WHEN 'crew' THEN
      PERFORM release_backups.ps_ins(p_run, 'sub_contractors', jsonb_build_object('id', release_backups.ps_id('crew:' || (a->>'k')), 'company_name', a->>'name', 'contact_name', a->>'contact',
        'phone', a->>'phone', 'services', a->'services', 'active', true, 'tracks_time', true, 'internal_notes', release_backups.ps_note(), 'created_at', release_backups.ps_at('2026-01-05', '08:00')));
    WHEN 'crewm' THEN
      PERFORM release_backups.ps_ins(p_run, 'crew_members', jsonb_build_object('id', release_backups.ps_id('cm:' || (a->>'crew') || ':' || (a->>'user')), 'sub_id', release_backups.ps_id('crew:' || (a->>'crew')),
        'user_id', release_backups.ps_id('user:' || (a->>'user')), 'is_lead', (a->>'lead')::boolean, 'created_by', DANA, 'created_at', release_backups.ps_at('2026-01-05', '08:00')));
    WHEN 'cfdef' THEN
      PERFORM release_backups.ps_ins(p_run, 'custom_field_definitions', jsonb_build_object('id', release_backups.ps_id('cf:' || (a->>'k')), 'entity', 'property', 'label', a->>'label',
        'field_type', a->>'type', 'options', '[]'::jsonb, 'required', false, 'visible_to_field', true, 'sort', (a->>'sort')::int, 'active', true,
        'created_by', DANA, 'updated_by', DANA, 'created_at', release_backups.ps_at('2026-01-05', '08:00')));
    WHEN 'tpl' THEN
      PERFORM release_backups.ps_ins(p_run, 'service_plan_templates', jsonb_build_object('id', release_backups.ps_id('tpl:' || (a->>'k')), 'name', a->>'name', 'trade', 'lawn_care',
        'description', a->>'desc', 'seasons', a->'seasons', 'billing_basis', 'per_visit', 'taxable', false, 'pricing', '{"tiers":[],"fields":[],"allowCustom":true}'::jsonb,
        'steps', '[]'::jsonb, 'active', true, 'version', 1, 'created_by', DANA, 'updated_by', DANA, 'service_lines', a->'lines', 'included_services', '[]'::jsonb,
        'created_at', release_backups.ps_at('2026-01-05', '08:00')));
    WHEN 'cust' THEN
      v_id := release_backups.ps_id('cust:' || (a->>'k'));
      PERFORM release_backups.ps_ins(p_run, 'customers', jsonb_build_object('id', v_id, 'name', a->>'name', 'phone', a->>'phone', 'email', a->>'email', 'address_text', a->>'addr',
        'category', a->>'cat', 'custom_fields', '{"sample":true}'::jsonb, 'messages_off_at', (a->>'created')::timestamptz, 'sync_status', 'skipped', 'created_at', (a->>'created')::timestamptz));
      SELECT coalesce(jsonb_object_agg(release_backups.ps_id('cf:' || f.key)::text, f.value), '{}'::jsonb) INTO x FROM jsonb_each(coalesce(a->'fields', '{}'::jsonb)) f;
      PERFORM release_backups.ps_ins(p_run, 'properties', jsonb_build_object('id', release_backups.ps_id('prop:' || (a->>'k')), 'customer_id', v_id, 'address_text', a->>'addr',
        'address_line1', a->>'street', 'city', a->>'city', 'state', 'FL', 'zip', a->>'zip', 'lat', a->'lat', 'lng', a->'lng', 'source', 'manual', 'active', true,
        'custom_fields', '{"sample":true}'::jsonb || x, 'created_by', DANA, 'created_at', (a->>'created')::timestamptz));
    WHEN 'lotprop' THEN
      PERFORM release_backups.ps_ins(p_run, 'properties', jsonb_build_object('id', release_backups.ps_id('lot:' || (a->>'dev') || ':' || (a->>'lot')), 'customer_id', release_backups.ps_ref(a->>'b'),
        'address_text', (a->>'street') || ', Crawfordville, FL 32327', 'address_line1', a->>'street', 'city', 'Crawfordville', 'state', 'FL', 'zip', '32327', 'lot', a->>'lot',
        'community', a->>'dev', 'source', 'manual', 'active', true, 'custom_fields', '{"sample":true}'::jsonb, 'created_by', DANA, 'created_at', (a->>'created')::timestamptz));
    WHEN 'deal' THEN
      -- lead -> opportunity -> proposal (+ lines). Contact details are read from the customer row (sample, or a real builder).
      k := a->>'k';
      SELECT cu.id, cu.name, cu.email, cu.phone, cu.address_text, cu.category INTO v_cust FROM public.customers cu WHERE cu.id = release_backups.ps_ref(a->>'cu');
      v_prop_id := release_backups.ps_ref(a->>'p');
      SELECT pr.address_text, pr.lat, pr.lng INTO v_prop FROM public.properties pr WHERE pr.id = v_prop_id;
      v_lead := release_backups.ps_id('lead:' || k); v_opp := release_backups.ps_id('opp:' || k);
      v_total := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(coalesce(a->'L', '[]'::jsonb)) LOOP
        IF l->>5 IS NULL THEN v_total := v_total + round((l->>1)::numeric * coalesce((l->>2)::numeric, (LD->(l->>0)::int->>3)::numeric), 2); END IF;
      END LOOP;
      PERFORM release_backups.ps_ins(p_run, 'leads', jsonb_build_object('id', v_lead,
        'status', CASE WHEN a->>'q' IS NULL THEN 'contacted' WHEN a->>'q' = 'accepted' THEN 'won' WHEN a->>'q' = 'declined' THEN 'lost' ELSE 'estimate_sent' END,
        'source', a->>'src', 'channel', CASE WHEN a->>'src' = 'web' THEN 'inbound' END, 'homeowner_name', v_cust.name, 'phone', v_cust.phone, 'email', v_cust.email,
        'address_text', v_prop.address_text, 'lat', v_prop.lat, 'lng', v_prop.lng, 'service_requested', a->>'svc', 'owner_user_id', release_backups.ps_ref(a->>'rep'),
        'customer_id', v_cust.id, 'category', v_cust.category, 'raw_payload', '{"sample":true}'::jsonb, 'created_at', (a->>'la')::timestamptz));
      PERFORM release_backups.ps_ins(p_run, 'opportunities', jsonb_build_object('id', v_opp, 'customer_id', v_cust.id, 'lead_id', v_lead, 'owner_user_id', release_backups.ps_ref(a->>'rep'),
        'setter_user_id', release_backups.ps_ref(a->>'rep'), 'status', CASE a->>'q' WHEN 'accepted' THEN 'won' WHEN 'declined' THEN 'lost' ELSE 'open' END, 'project_type', 'other',
        'address_text', v_prop.address_text, 'lat', v_prop.lat, 'lng', v_prop.lng, 'notes', a->>'notes', 'job_source', 'retail', 'estimated_value', nullif(v_total, 0),
        'is_self_generated', true, 'self_generated_source', 'manual', 'property_id', v_prop_id, 'created_at', (a->>'la')::timestamptz));
      IF a->>'q' IS NOT NULL THEN
        v_proposal := release_backups.ps_id('proposal:' || k);
        SELECT string_agg(LD->(e->>0)::int->>0, ', ') INTO v_scope FROM jsonb_array_elements(a->'L') e;
        PERFORM release_backups.ps_ins(p_run, 'proposals', jsonb_build_object('id', v_proposal, 'opportunity_id', v_opp, 'title', 'Quote', 'status', a->>'q', 'proposal_number', a->>'num',
          'subtotal', v_total, 'total', v_total, 'taxable_subtotal', 0, 'tax_rate', 0, 'tax_amount', 0, 'tax_lines', '[]'::jsonb, 'tax_exempt', false, 'discount_amount', 0, 'discount_percent', 0,
          'financed_contract_total', v_total, 'customer_name', v_cust.name, 'customer_email', v_cust.email, 'customer_phone', v_cust.phone, 'customer_address', v_prop.address_text,
          'scope_of_work', coalesce(a->>'scope', v_scope), 'pricebook_id', '82fc5f59-019d-42c1-b268-b5e4a6861232', 'accent_color', '#4f46e5', 'created_by', release_backups.ps_ref(a->>'rep'),
          'created_at', (a->>'la')::timestamptz, 'sent_at', a->>'sa', 'pdf_generated_at', a->>'sa', 'viewed_at', coalesce(a->>'va', CASE WHEN a->>'q' IN ('accepted', 'declined') THEN a->>'sa' END),
          'accepted_at', CASE WHEN a->>'q' = 'accepted' THEN a->>'da' END, 'declined_at', CASE WHEN a->>'q' = 'declined' THEN a->>'da' END,
          'declined_reason', CASE WHEN a->>'q' = 'declined' THEN coalesce(a->>'dr', 'Went with another company') END));
        v_i := 0;
        FOR l IN SELECT * FROM jsonb_array_elements(a->'L') LOOP
          d := LD->(l->>0)::int;
          v_up := coalesce((l->>2)::numeric, (d->>3)::numeric);
          PERFORM release_backups.ps_ins(p_run, 'proposal_line_items', jsonb_build_object('id', release_backups.ps_id('pli:' || k || ':' || v_i), 'proposal_id', v_proposal,
            'pricebook_item_id', d->>4, 'category', 'addons', 'name', d->>0, 'description', coalesce(l->>3, d->>1, ''), 'unit', d->>2, 'quantity', (l->>1)::numeric, 'unit_price', v_up,
            'line_total', CASE WHEN l->>5 IS NULL THEN round((l->>1)::numeric * v_up, 2) ELSE 0 END, 'is_adder', true, 'show_on_pdf', false, 'show_to_customer', false, 'sort_order', v_i, 'taxable', true,
            'price_option_key', d->>5, 'price_option_name', d->>6, 'price_option_price', CASE WHEN d->>5 IS NOT NULL THEN v_up END, 'measured_sqft', l->'4',
            'service_plan_template_id', release_backups.ps_ref(l->>5), 'plan_start_date', l->>6, 'plan_weekday', l->'7', 'created_at', (a->>'la')::timestamptz));
          v_i := v_i + 1;
        END LOOP;
      END IF;
    WHEN 'sell' THEN
      -- signed agreement -> project -> job (sale amount = commission base = signed total; no sales tax at this company) -> crews
      k := a->>'k';
      v_opp := release_backups.ps_id('opp:' || k); v_proposal := release_backups.ps_id('proposal:' || k); v_lead := release_backups.ps_id('lead:' || k);
      SELECT o.customer_id, o.property_id, o.address_text, o.lat, o.lng INTO v_cust FROM public.opportunities o WHERE o.id = v_opp;
      SELECT p.total, p.customer_name, p.customer_email, p.customer_phone, p.scope_of_work INTO v_plan FROM public.proposals p WHERE p.id = v_proposal;
      v_signed := (a->>'signed')::timestamptz;
      v_project := release_backups.ps_id('project:' || k); v_job := release_backups.ps_id('job:' || k);
      PERFORM release_backups.ps_ins(p_run, 'order_form_contracts', jsonb_build_object('id', release_backups.ps_id('contract:' || k), 'opportunity_id', v_opp, 'proposal_id', v_proposal,
        'status', 'completed', 'agreement_type', 'installation', 'customer_name', v_plan.customer_name, 'customer_email', v_plan.customer_email, 'customer_phone', v_plan.customer_phone,
        'project_address', v_cust.address_text, 'project_cost', v_plan.total, 'deposit_amount', 0, 'payment_method', 'other', 'scope_other', left(v_plan.scope_of_work, 1000), 'notes', release_backups.ps_note(),
        'customer_print_name', v_plan.customer_name, 'customer_signature_data', 'typed:' || v_plan.customer_name, 'customer_signed_at', v_signed, 'signing_finalized_at', v_signed,
        'created_by', release_backups.ps_ref(a->>'rep'), 'created_at', v_signed));
      PERFORM release_backups.ps_ins(p_run, 'projects', jsonb_build_object('id', v_project, 'customer_id', v_cust.customer_id, 'lead_id', v_lead, 'owner_user_id', release_backups.ps_ref(a->>'rep'),
        'status', CASE WHEN a->>'st' IN ('complete', 'collected') THEN 'complete' ELSE 'in_progress' END, 'project_type', 'mixed', 'address_text', v_cust.address_text,
        'scope_of_work', v_plan.scope_of_work, 'opportunity_id', v_opp, 'notes', 'Contract signed on ' || (a->>'sd'), 'contract_uploaded_at', v_signed, 'created_at', v_signed));
      SELECT array_agg(DISTINCT w->>0) INTO v_trades FROM jsonb_array_elements(a->'W') w;
      PERFORM release_backups.ps_ins(p_run, 'production_jobs', jsonb_build_object('id', v_job, 'project_id', v_project, 'customer_id', v_cust.customer_id, 'property_id', v_cust.property_id,
        'status', a->>'st', 'job_type', CASE WHEN array_length(v_trades, 1) = 1 THEN v_trades[1] ELSE 'mixed' END, 'priority', 'normal', 'address_text', v_cust.address_text, 'lat', v_cust.lat, 'lng', v_cust.lng,
        'sale_amount', v_plan.total, 'commission_comp_base', v_plan.total, 'sale_date', a->>'sd', 'salesperson_id', release_backups.ps_ref(a->>'rep'), 'owner_user_id', DANA,
        'accepted_proposal_id', v_proposal, 'scheduled_date', a->>'sch', 'started_at', release_backups.ps_at(a->>'stt', '07:30'), 'completed_at', release_backups.ps_at(a->>'cmp', '15:30'),
        'permit_required', false, 'permit_status', 'not_needed', 'materials_status', 'not_ordered', 'job_source', 'retail', 'created_by', release_backups.ps_ref(a->>'rep'), 'created_at', v_signed,
        'internal_notes', a->>'notes', 'custom_fields', '{"sample":true}'::jsonb, 'payroll_settled_externally_at', release_backups.ps_at('2026-12-17', '08:00'), 'settled_externally_reason', 'Sample data',
        'customer_po', a->>'po', 'category', coalesce(a->>'cat', (SELECT cu.category FROM public.customers cu WHERE cu.id = v_cust.customer_id)),
        'deposit_required_percent', 0, 'allow_close_with_balance', false, 'portal_show_crew_photos', false));
      v_i := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(a->'W') LOOP
        PERFORM release_backups.ps_ins(p_run, 'work_orders', jsonb_build_object('id', release_backups.ps_id('wo:job:' || k || ':' || v_i), 'project_id', v_project, 'job_id', v_job,
          'customer_id', v_cust.customer_id, 'property_id', v_cust.property_id, 'work_order_type', 'install', 'status', l->>3, 'priority', 'normal',
          'assigned_sub_id', release_backups.ps_ref(l->>6), 'address', v_cust.address_text, 'title', l->>1, 'description', l->>2, 'scheduled_date', l->>4,
          'scheduled_time_start', CASE WHEN l->>4 IS NOT NULL THEN coalesce(l->>7, '08:00') END, 'install_days', coalesce((l->>5)::numeric, 1), 'trade', l->>0, 'trade_source', 'manual',
          'completed_at', CASE WHEN l->>3 = 'completed' THEN release_backups.ps_at(l->>4, '15:00') END, 'created_by', DANA, 'created_at', v_signed, 'billable_to_customer', false,
          'materials', '[]'::jsonb));
        v_i := v_i + 1;
      END LOOP;
    WHEN 'lotjob' THEN
      -- a builder lot: plain project + job keyed to its lot (no sale, no money), one crew row per step (the makeLotJobs shape)
      k := a->>'k';
      v_project := release_backups.ps_id('project:lot:' || k); v_job := release_backups.ps_id('job:lot:' || k);
      v_prop_id := release_backups.ps_ref(a->>'p');
      SELECT pr.address_text, pr.customer_id INTO v_prop FROM public.properties pr WHERE pr.id = v_prop_id;
      PERFORM release_backups.ps_ins(p_run, 'projects', jsonb_build_object('id', v_project, 'customer_id', v_prop.customer_id, 'owner_user_id', 'f2fb1f64-655f-4d7e-8e9e-838c0b6c9027',
        'status', CASE WHEN a->>'st' IN ('complete', 'collected') THEN 'complete' ELSE 'in_progress' END, 'project_type', 'mixed', 'address_text', v_prop.address_text, 'created_at', (a->>'created')::timestamptz));
      SELECT array_agg(DISTINCT w->>0) INTO v_trades FROM jsonb_array_elements(a->'W') w;
      PERFORM release_backups.ps_ins(p_run, 'production_jobs', jsonb_build_object('id', v_job, 'project_id', v_project, 'customer_id', v_prop.customer_id, 'property_id', v_prop_id, 'lot_property_id', v_prop_id,
        'status', a->>'st', 'job_type', CASE WHEN array_length(v_trades, 1) = 1 THEN v_trades[1] ELSE 'mixed' END, 'priority', 'normal', 'address_text', v_prop.address_text,
        'scheduled_date', a->>'sch', 'started_at', release_backups.ps_at(a->>'stt', '07:30'), 'completed_at', release_backups.ps_at(a->>'cmp', '15:30'),
        'permit_required', false, 'permit_status', 'not_needed', 'materials_status', 'not_ordered', 'job_source', 'retail', 'owner_user_id', DANA,
        'created_by', 'f2fb1f64-655f-4d7e-8e9e-838c0b6c9027', 'created_at', (a->>'created')::timestamptz, 'internal_notes', a->>'notes', 'custom_fields', '{"sample":true}'::jsonb,
        'payroll_settled_externally_at', release_backups.ps_at('2026-12-17', '08:00'), 'settled_externally_reason', 'Sample data', 'customer_po', a->>'po', 'category', 'new_build',
        'deposit_required_percent', 0, 'allow_close_with_balance', false, 'portal_show_crew_photos', false));
      v_i := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(a->'W') LOOP
        PERFORM release_backups.ps_ins(p_run, 'work_orders', jsonb_build_object('id', release_backups.ps_id('wo:lot:' || k || ':' || v_i), 'project_id', v_project, 'job_id', v_job,
          'customer_id', v_prop.customer_id, 'property_id', v_prop_id, 'work_order_type', 'install', 'status', l->>3, 'priority', 'normal',
          'assigned_sub_id', release_backups.ps_ref(l->>6), 'address', v_prop.address_text, 'title', l->>1, 'description', l->>2, 'scheduled_date', l->>4,
          'scheduled_time_start', CASE WHEN l->>4 IS NOT NULL THEN '08:00' END, 'install_days', 1, 'trade', l->>0, 'trade_source', 'manual',
          'completed_at', CASE WHEN l->>3 = 'completed' THEN release_backups.ps_at(l->>4, '15:00') END, 'created_by', DANA, 'created_at', (a->>'created')::timestamptz,
          'billable_to_customer', false, 'materials', '[]'::jsonb));
        v_i := v_i + 1;
      END LOOP;
    WHEN 'cost' THEN
      v_job := release_backups.ps_id(a->>'j');
      v_i := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(a->'I') LOOP
        PERFORM release_backups.ps_ins(p_run, 'job_cost_lines', jsonb_build_object('id', release_backups.ps_id('cost:' || (a->>'j') || ':' || v_i), 'job_id', v_job, 'description', l->>0,
          'amount', round((l->>2)::numeric, 2), 'cost_type', l->>1, 'incurred_on', a->>'day', 'status', 'active', 'source', 'manual', 'approved', true, 'approved_by', DANA,
          'approved_at', release_backups.ps_at(a->>'day', '17:00'), 'created_by', DANA, 'created_at', release_backups.ps_at(a->>'day', '17:00')));
        v_i := v_i + 1;
      END LOOP;
    WHEN 'jinv' THEN
      -- one job invoice; lines are the sold lines ('deal') or given; payments applied to it. Status follows the money.
      v_job := release_backups.ps_id(a->>'j'); v_inv := release_backups.ps_id('inv:' || (a->>'j'));
      IF a->>'from' IS NOT NULL THEN
        SELECT jsonb_agg(jsonb_build_array(CASE WHEN coalesce(li.description, '') <> '' THEN li.name || ' - ' || li.description ELSE li.name END, li.quantity, li.unit_price) ORDER BY li.sort_order)
          INTO x FROM public.proposal_line_items li WHERE li.proposal_id = release_backups.ps_id('proposal:' || (a->>'from')) AND li.service_plan_template_id IS NULL;
      ELSE x := a->'L'; END IF;
      SELECT coalesce(sum(round((e->>1)::numeric * round((e->>2)::numeric * 100))), 0)::bigint INTO v_sum FROM jsonb_array_elements(x) e;
      SELECT coalesce(sum(round((p->>1)::numeric * 100)), 0)::bigint INTO v_paid FROM jsonb_array_elements(coalesce(a->'P', '[]'::jsonb)) p;
      PERFORM release_backups.ps_ins(p_run, 'job_invoices', jsonb_build_object('id', v_inv, 'job_id', v_job, 'status', CASE WHEN v_paid = 0 THEN 'sent' WHEN v_paid >= v_sum THEN 'paid' ELSE 'partially_paid' END,
        'invoice_kind', 'standard', 'issued_at', a->>'iss', 'due_at', a->>'due', 'sent_at', release_backups.ps_at(a->>'iss', '16:00'), 'subtotal_cents', v_sum, 'total_cents', v_sum,
        'taxable_subtotal_cents', 0, 'tax_cents', 0, 'tax_lines', '[]'::jsonb, 'customer_po', a->>'po', 'sync_status', 'skipped', 'internal_note', release_backups.ps_note(),
        'created_by', DANA, 'created_at', release_backups.ps_at(a->>'iss', '15:00')));
      v_i := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(x) LOOP
        PERFORM release_backups.ps_ins(p_run, 'job_invoice_items', jsonb_build_object('id', release_backups.ps_id('invi:' || (a->>'j') || ':' || v_i), 'invoice_id', v_inv, 'description', l->>0,
          'qty', (l->>1)::numeric, 'unit_price_cents', round((l->>2)::numeric * 100)::int, 'line_total_cents', round((l->>1)::numeric * round((l->>2)::numeric * 100))::int, 'sort_order', v_i, 'taxable', false,
          'created_at', release_backups.ps_at(a->>'iss', '15:00')));
        v_i := v_i + 1;
      END LOOP;
      v_i := 0;
      FOR l IN SELECT * FROM jsonb_array_elements(coalesce(a->'P', '[]'::jsonb)) LOOP
        v_pay := release_backups.ps_id('pay:' || (a->>'j') || ':' || v_i);
        PERFORM release_backups.ps_ins(p_run, 'job_payments', jsonb_build_object('id', v_pay, 'job_id', v_job, 'paid_at', l->>0, 'amount_cents', round((l->>1)::numeric * 100)::int,
          'payment_type', 'payment', 'method', l->>2, 'payer', coalesce(l->>3, 'homeowner'), 'funding_status', 'cleared', 'idempotency_key', 'sample:' || v_pay, 'note', release_backups.ps_note(),
          'sync_status', 'skipped', 'created_by', DANA, 'created_at', release_backups.ps_at(l->>0, '12:00')));
        PERFORM release_backups.ps_ins(p_run, 'invoice_payments', jsonb_build_object('id', release_backups.ps_id('ip:' || (a->>'j') || ':' || v_i), 'invoice_id', v_inv, 'job_payment_id', v_pay,
          'applied_cents', round((l->>1)::numeric * 100)::int, 'created_by', DANA, 'created_at', release_backups.ps_at(l->>0, '12:00')));
        v_i := v_i + 1;
      END LOOP;
    WHEN 'note' THEN
      v_job := release_backups.ps_ref(a->>'job');
      v_c := NULL; v_pj := NULL;
      IF v_job IS NOT NULL THEN SELECT j.customer_id, j.project_id INTO v_c, v_pj FROM public.production_jobs j WHERE j.id = v_job; END IF;
      PERFORM release_backups.ps_ins(p_run, 'activities', jsonb_build_object('id', release_backups.ps_id('note:' || (a->>'k')), 'user_id', release_backups.ps_ref(a->>'user'),
        'type', coalesce(a->>'type', 'note'), 'body', a->>'body', 'production_job_id', v_job, 'customer_id', coalesce(release_backups.ps_ref(a->>'cust'), v_c),
        'lead_id', release_backups.ps_ref(a->>'lead'), 'opportunity_id', release_backups.ps_ref(a->>'opp'), 'project_id', v_pj,
        'audience', 'team', 'origin', 'human', 'contact_outcome', a->>'outcome', 'created_at', (a->>'at')::timestamptz));
    WHEN 'planopp' THEN
      SELECT cu.address_text INTO v_addr FROM public.customers cu WHERE cu.id = release_backups.ps_id('cust:' || (a->>'k'));
      SELECT pr.lat, pr.lng INTO v_prop FROM public.properties pr WHERE pr.id = release_backups.ps_id('prop:' || (a->>'k'));
      PERFORM release_backups.ps_ins(p_run, 'opportunities', jsonb_build_object('id', release_backups.ps_id('opp:plan:' || (a->>'k')), 'customer_id', release_backups.ps_id('cust:' || (a->>'k')),
        'owner_user_id', release_backups.ps_ref(a->>'rep'), 'setter_user_id', release_backups.ps_ref(a->>'rep'), 'status', 'won', 'project_type', 'other', 'address_text', v_addr,
        'lat', v_prop.lat, 'lng', v_prop.lng, 'notes', a->>'notes', 'job_source', 'retail', 'is_self_generated', true, 'self_generated_source', 'manual',
        'property_id', release_backups.ps_id('prop:' || (a->>'k')), 'created_at', (a->>'created')::timestamptz));
    WHEN 'plan' THEN
      PERFORM release_backups.ps_ins(p_run, 'service_plans', jsonb_build_object('id', release_backups.ps_id('plan:' || (a->>'k')), 'customer_id', release_backups.ps_ref(a->>'cu'),
        'property_id', release_backups.ps_ref(a->>'p'), 'template_id', release_backups.ps_ref(a->>'tpl'), 'template_version', 1, 'trade', 'lawn_care', 'name', a->>'name', 'description', a->>'desc',
        'price', (a->>'price')::numeric, 'billing_basis', a->>'basis', 'taxable', false,
        'pricing', CASE WHEN a->'inc' IS NOT NULL THEN jsonb_build_object('tiers', jsonb_build_array(jsonb_build_object('key', 'monthly', 'label', 'Monthly', 'price', (a->>'price')::numeric, 'conditions', '[]'::jsonb, 'billingBasis', 'per_month')), 'fields', '[]'::jsonb, 'allowCustom', true)
                        ELSE '{"tiers":[],"fields":[],"allowCustom":true}'::jsonb END,
        'pricing_inputs', '{}'::jsonb, 'tier_key', CASE WHEN a->'inc' IS NOT NULL THEN 'monthly' END, 'steps', '[]'::jsonb, 'status', 'active', 'start_date', a->>'start', 'seasons', a->'seasons',
        'preferred_weekday', (a->>'wd')::int, 'default_sub_id', release_backups.ps_id('crew:mow'), 'created_by', DANA, 'updated_by', DANA, 'created_at', (a->>'created')::timestamptz,
        'service_lines', coalesce(a->'lines', '[]'::jsonb), 'one_off', false, 'sold_by_user_id', release_backups.ps_ref(a->>'sold'), 'included_services', coalesce(a->'inc', '[]'::jsonb), 'term_end_date', a->>'term'));
    WHEN 'visits' THEN
      -- D: [[planned day, status c|s|k, scheduled day if rolled, done time, stop]]
      SELECT sp.id, sp.customer_id, sp.property_id, sp.name, sp.price, sp.billing_basis, pr.address_text, (pr.customer_id = sp.customer_id AND pr.lot IS NULL) AS own
        INTO v_plan FROM public.service_plans sp JOIN public.properties pr ON pr.id = sp.property_id WHERE sp.id = release_backups.ps_id('plan:' || (a->>'p'));
      FOR l IN SELECT * FROM jsonb_array_elements(a->'D') LOOP
        v_id := release_backups.ps_id('visit:' || (a->>'p') || ':' || (l->>0));
        v_status := CASE l->>1 WHEN 'c' THEN 'completed' WHEN 'k' THEN 'skipped' ELSE 'scheduled' END;
        PERFORM release_backups.ps_ins(p_run, 'work_orders', jsonb_build_object('id', v_id, 'work_order_type', 'service_visit', 'visit_step', 'service', 'status', v_status, 'priority', 'normal',
          'service_plan_id', v_plan.id, 'service_planned_date', l->>0, 'scheduled_date', coalesce(l->>2, l->>0), 'customer_id', v_plan.customer_id, 'property_id', v_plan.property_id,
          'trade', 'lawn_care', 'assigned_sub_id', release_backups.ps_id('crew:mow'), 'title', v_plan.name, 'address', v_plan.address_text, 'created_by', DANA,
          'created_at', release_backups.ps_at(((l->>0)::date - 30)::text, '06:00'),
          'completed_at', CASE WHEN v_status = 'completed' THEN release_backups.ps_at(coalesce(l->>2, l->>0), l->>3) END,
          'completed_by', CASE WHEN v_status = 'completed' THEN release_backups.ps_id('user:carlos') END,
          'skip_reason', CASE WHEN v_status = 'skipped' THEN 'rain' END, 'skipped_at', CASE WHEN v_status = 'skipped' THEN release_backups.ps_at(l->>0, '07:00') END,
          'stop_order', (l->>4)::int, 'billable_to_customer', false, 'materials', '[]'::jsonb));
        PERFORM release_backups.ps_ins(p_run, 'service_visit_charges', jsonb_build_object('work_order_id', v_id, 'price', CASE WHEN v_plan.billing_basis = 'per_visit' THEN v_plan.price END, 'taxable', false), 'work_order_id');
      END LOOP;
    WHEN 'move' THEN
      PERFORM release_backups.ps_ins(p_run, 'work_order_moves', jsonb_build_object('id', release_backups.ps_id('move:' || (a->>'wo')), 'work_order_id', release_backups.ps_id(a->>'wo'),
        'from_date', a->>'from', 'to_date', a->>'to', 'reason', a->>'reason', 'kind', 'roll', 'moved_by', DANA, 'moved_at', (a->>'at')::timestamptz));
    WHEN 'pinv' THEN
      -- a plan's month on the existing service-invoice shape: per visit = each done visit at its price; per month = one month line + done visits at $0
      SELECT sp.id, sp.customer_id, sp.property_id, sp.name, sp.price, sp.billing_basis, cu.category INTO v_plan
        FROM public.service_plans sp JOIN public.customers cu ON cu.id = sp.customer_id WHERE sp.id = release_backups.ps_id('plan:' || (a->>'p'));
      v_inv := release_backups.ps_id('pinv:' || (a->>'p') || ':' || (a->>'m'));
      SELECT jsonb_agg(jsonb_build_array(w.id, w.service_planned_date) ORDER BY w.service_planned_date) INTO x FROM public.work_orders w
       WHERE w.service_plan_id = v_plan.id AND w.status = 'completed' AND date_trunc('month', w.service_planned_date) = (a->>'m')::date;
      x := coalesce(x, '[]'::jsonb);
      v_price := round(v_plan.price * 100);
      v_sum := CASE WHEN v_plan.billing_basis = 'per_visit' THEN v_price * jsonb_array_length(x) ELSE v_price END;
      PERFORM release_backups.ps_ins(p_run, 'job_invoices', jsonb_build_object('id', v_inv, 'customer_id', v_plan.customer_id, 'property_id', v_plan.property_id,
        'status', CASE WHEN a->>'pay' IS NOT NULL THEN 'paid' ELSE 'sent' END, 'invoice_kind', 'service', 'issued_at', a->>'iss', 'due_at', ((a->>'iss')::date + 15)::text,
        'sent_at', release_backups.ps_at(a->>'iss', '16:00'), 'subtotal_cents', v_sum, 'total_cents', v_sum, 'taxable_subtotal_cents', 0, 'tax_cents', 0, 'tax_lines', '[]'::jsonb,
        'sync_status', 'skipped', 'internal_note', release_backups.ps_note(), 'created_by', DANA, 'created_at', release_backups.ps_at(a->>'iss', '15:00')));
      v_i := 0;
      IF v_plan.billing_basis = 'per_month' THEN
        PERFORM release_backups.ps_ins(p_run, 'job_invoice_items', jsonb_build_object('id', release_backups.ps_id('pinvi:' || (a->>'p') || ':' || (a->>'m') || ':m'), 'invoice_id', v_inv,
          'description', v_plan.name || ' - ' || to_char((a->>'m')::date, 'Mon YYYY'), 'qty', 1, 'unit_price_cents', v_price, 'line_total_cents', v_price, 'sort_order', 0, 'taxable', false,
          'service_plan_id', v_plan.id, 'billing_month', a->>'m', 'created_at', release_backups.ps_at(a->>'iss', '15:00')));
        v_i := 1;
      END IF;
      FOR l IN SELECT * FROM jsonb_array_elements(x) LOOP
        PERFORM release_backups.ps_ins(p_run, 'job_invoice_items', jsonb_build_object('id', release_backups.ps_id('pinvi:' || (a->>'p') || ':' || (l->>1)), 'invoice_id', v_inv,
          'description', v_plan.name || ' - ' || to_char((l->>1)::date, 'Mon DD') || CASE WHEN v_plan.billing_basis = 'per_month' THEN ' (included)' ELSE '' END,
          'qty', 1, 'unit_price_cents', CASE WHEN v_plan.billing_basis = 'per_visit' THEN v_price ELSE 0 END, 'line_total_cents', CASE WHEN v_plan.billing_basis = 'per_visit' THEN v_price ELSE 0 END,
          'sort_order', v_i, 'taxable', false, 'work_order_id', l->>0, 'service_date', l->>1, 'service_plan_id', v_plan.id, 'created_at', release_backups.ps_at(a->>'iss', '15:00')));
        v_i := v_i + 1;
      END LOOP;
      IF a->>'pay' IS NOT NULL THEN
        v_pay := release_backups.ps_id('ppay:' || (a->>'p') || ':' || (a->>'m'));
        PERFORM release_backups.ps_ins(p_run, 'job_payments', jsonb_build_object('id', v_pay, 'customer_id', v_plan.customer_id, 'paid_at', a->>'pay', 'amount_cents', v_sum, 'payment_type', 'payment',
          'method', a->>'method', 'payer', CASE WHEN v_plan.category = 'new_build' THEN 'builder' ELSE 'homeowner' END, 'funding_status', 'cleared', 'idempotency_key', 'sample:' || v_pay,
          'note', release_backups.ps_note(), 'sync_status', 'skipped', 'created_by', DANA, 'created_at', release_backups.ps_at(a->>'pay', '12:00')));
        PERFORM release_backups.ps_ins(p_run, 'invoice_payments', jsonb_build_object('id', release_backups.ps_id('pip:' || (a->>'p') || ':' || (a->>'m')), 'invoice_id', v_inv, 'job_payment_id', v_pay,
          'applied_cents', v_sum, 'created_by', DANA, 'created_at', release_backups.ps_at(a->>'pay', '12:00')));
      END IF;
    WHEN 'rawlead' THEN
      PERFORM release_backups.ps_ins(p_run, 'leads', jsonb_build_object('id', release_backups.ps_id('rawlead:' || (a->>'k')), 'status', coalesce(a->>'status', 'new'), 'source', a->>'src',
        'channel', CASE WHEN a->>'src' = 'web' THEN 'inbound' END, 'homeowner_name', a->>'name', 'phone', a->>'phone', 'email', a->>'email', 'address_text', a->>'addr', 'lat', a->'lat', 'lng', a->'lng',
        'service_requested', a->>'svc', 'owner_user_id', release_backups.ps_ref(a->>'rep'), 'canvass_disposition', a->>'disp', 'category', 'residential', 'notes', a->>'notes',
        'raw_payload', '{"sample":true}'::jsonb, 'created_at', (a->>'at')::timestamptz));
    WHEN 'knock' THEN
      PERFORM release_backups.ps_ins(p_run, 'canvass_knocks', jsonb_build_object('id', release_backups.ps_id('knock:' || (a->>'k')), 'lead_id', release_backups.ps_id('rawlead:' || (a->>'lead')),
        'user_id', release_backups.ps_ref(a->>'user'), 'disposition', a->>'disp', 'source', 'door_to_door', 'created_at', (a->>'at')::timestamptz, 'received_at', (a->>'at')::timestamptz));
    ELSE
      RAISE EXCEPTION 'unknown recipe call %', c->>0;
    END CASE;
  END LOOP;
  RETURN QUERY SELECT m.tbl, count(*)::bigint FROM release_backups.precision_sample_rows m WHERE m.run_id = p_run GROUP BY m.tbl ORDER BY min(m.seq);
END $$;
