-- Precision Maintenance: load their calculator's rates into the CRM price lists, builder customers and quote settings.
--
-- WHY (Nathan, 2026-12-16): Precision quotes in the proposal builder instead of their own calculator. Their rates were hard-coded in
-- the calculator's dashboard.js (their data export had 3 draft quotes and NO saved price books), so this file is the one place they
-- are written down. Source: the calculator's dashboard.js and its study (REPORT.md section 2).
--
-- WHAT IT DOES (org 9e824301-03b7-4776-98bf-1709a505acdb only; the function refuses any other company):
--   Price lists (the existing per-customer price list: pricebooks + customers.pricebook_id; no new store):
--     Every list names its sod "Sod installation" (like the Default list's existing item), so a quote priced on one list moves to
--     another by item name (Scratch pad → Save as quote for a builder).
--     "D.R. Horton"   -> customer D.R. Horton (861521ef-...): Express plant package $375 (cost $101.20), sod $210/pallet (cost $125,
--                        475 sq ft, NO small-lot fee), Wesley Park site rates (pad 650, slab 400, rough 500, culvert 350, final 500,
--                        ditch 50, fill dirt 208/load cost 180), kit "One of each phase + culvert & ditch" $2,450, plants, pine straw, trees.
--     "New builders"  -> NEW customers Golden and Pafford (category new_build; made only when no customer of that name exists):
--                        New builder plant package $469 (cost $132.61), builder sod $225/pallet (cost $125, 475 sq ft, $135 logistics
--                        surcharge for 1-9 pallets), the same standard site rates and kit, plants, pine straw, trees.
--     "Default Pricebook" (company default: homeowners / no builder): plants at 3.6813x cost and the 2.5x package add-on rows, pine
--                        straw $10 (cost $4), trees $350, a "Travel fee" $150; the EXISTING "Sod installation" keeps its price ($220)
--                        and gets cost $125, 475 sq ft per pallet and the Sod section.
--   Plant markup (their rule: sell = cost x 3350/910, or cost x 2.5 when the quote has a package) is written as two rows per plant,
--   priced from that rule: 3-gallon $33.50 / package add-on $22.75 (cost $9.10); 1-gallon $12.41 / package add-on $8.43 (cost $3.37).
--   Quote settings (orgs.settings.quoteMargin, only if the company has none yet): margin bar on, quick pricing on, goal 30%,
--   overhead $0, sod waste box 0%, travel fee at 70+ driving miles from the office (owner decision 2026-12-16) using the Travel fee item.
--   Sales tax (Nathan, 2026-12-16): none on Precision quotes for now, so every NEW item is is_taxable = false (the travel line and
--   the small-lot charge follow their item). Descriptions are customer-visible: no costs or cost notes in them.
--   NOT touched: the "Builder" and "test DELETE" lists, Testing Builder, Testing Tester, and every existing item except Default's sod.
--   Items that already exist on a list with the same name are SKIPPED (never duplicated); the preview says which.
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to any company table):
--   1. Running the whole file (re)creates functions + a backup table in the private schema `release_backups`.
--   2. Preview (read-only):  SELECT release_backups.precision_calculator_rates('9e824301-03b7-4776-98bf-1709a505acdb', 'preview');
--   3. Apply (one transaction): SELECT release_backups.precision_calculator_rates('9e824301-03b7-4776-98bf-1709a505acdb', 'apply');
--   4. Undo:                 SELECT release_backups.undo_precision_calculator_rates('9e824301-03b7-4776-98bf-1709a505acdb');
-- Backup + undo: every write records the previous AND the applied value. Undo reverts or removes a row ONLY while it still equals the
-- applied value (an edited item / customer / setting is kept and listed); an unedited created item / list / customer is DELETED only when nothing references it (quote lines, lot work, kits, settings, any
-- foreign key); otherwise it is retired (items: active = false, lists: retired_at) or kept, and listed in the result.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.precision_calc_rates (
  run_id      uuid        NOT NULL,
  seq         int         NOT NULL,
  org_id      uuid        NOT NULL,
  kind        text        NOT NULL CHECK (kind IN ('pricebook', 'item', 'item_update', 'customer', 'customer_pricebook', 'settings')),
  row_id      uuid        NULL,
  prev        jsonb       NULL,
  applied     jsonb       NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  undo_note   text        NULL,
  PRIMARY KEY (run_id, seq)
);

-- The rates, one row per price-list item. list_key: horton | builders | default. kit = names of the parts on the same list (qty 1 each).
CREATE OR REPLACE FUNCTION release_backups.precision_calc_rate_rows()
RETURNS TABLE (list_key text, name text, unit text, price numeric, cost numeric, section text, coverage numeric, small_order jsonb, description text, kit text[])
LANGUAGE sql IMMUTABLE AS $$
  WITH plants(list_key) AS (VALUES ('horton'), ('builders'), ('default')),
  site(list_key) AS (VALUES ('horton'), ('builders'))
  SELECT p.list_key, v.name, v.unit, v.price, v.cost, 'Plants', NULL::numeric, NULL::jsonb, v.description, NULL::text[]
    FROM plants p CROSS JOIN (VALUES
      ('3-gallon plants', 'each', 33.50, 9.10, NULL::text),
      ('3-gallon plants · package add-on', 'each', 22.75, 9.10, 'Extra 3-gallon plants on a quote that has a plant package.'),
      ('1-gallon plants', 'each', 12.41, 3.37, NULL),
      ('1-gallon plants · package add-on', 'each', 8.43, 3.37, 'Extra 1-gallon plants on a quote that has a plant package.'),
      ('Pine straw (bale)', 'each', 10.00, 4.00, NULL),
      ('Tree', 'each', 350.00, NULL, NULL)
    ) AS v(name, unit, price, cost, description)
  UNION ALL
  SELECT 'horton', 'D.R. Horton · Express plant package', 'package', 375.00, 101.20, 'Plants', NULL, NULL,
         '5 standard 3-gallon plants, 10 one-gallon plants, 1 included 3-gallon plant and 3 bales of pine straw, installed.', NULL
  UNION ALL
  SELECT 'builders', 'New builder plant package', 'package', 469.00, 132.61, 'Plants', NULL, NULL,
         '8 three-gallon plants, 13 one-gallon plants and 4 bales of pine straw, installed.', NULL
  UNION ALL
  SELECT 'horton', 'Sod installation', 'pallet', 210.00, 125.00, 'Sod', 475, NULL, 'About 475 sq ft per pallet, installed.', NULL
  UNION ALL
  SELECT 'builders', 'Sod installation', 'pallet', 225.00, 125.00, 'Sod', 475,
         '{"belowQty": 10, "price": 135, "label": "Logistics surcharge · 1–9 pallets"}'::jsonb, 'About 475 sq ft per pallet, installed.', NULL
  UNION ALL
  SELECT s.list_key, v.name, v.unit, v.price, v.cost, 'Site work', NULL, NULL, v.description, NULL
    FROM site s CROSS JOIN (VALUES
      ('Pad (includes lot scrape)', 'lot', 650.00, NULL::numeric, NULL::text),
      ('Slab grade', 'lot', 400.00, NULL, NULL),
      ('Rough grade', 'lot', 500.00, NULL, NULL),
      ('Culvert install', 'lot', 350.00, NULL, NULL),
      ('Final grade', 'lot', 500.00, NULL, NULL),
      ('Ditch grading', 'lot', 50.00, NULL, NULL),
      ('Fill dirt', 'load', 208.00, 180.00, 'Per load.')
    ) AS v(name, unit, price, cost, description)
  UNION ALL
  SELECT s.list_key, 'One of each phase + culvert & ditch', 'package', 2450.00, NULL, 'Site work', NULL, NULL,
         'Pad, slab grade, rough grade, culvert install, final grade and ditch grading.',
         ARRAY['Pad (includes lot scrape)', 'Slab grade', 'Rough grade', 'Culvert install', 'Final grade', 'Ditch grading']
    FROM site s
  UNION ALL
  SELECT 'default', 'Travel fee', 'job', 150.00, NULL, 'Travel', NULL, NULL, NULL, NULL
$$;

-- True when anything points at this price-list item: a quote line, lot work, another item's kit, the company's settings, or any FK.
CREATE OR REPLACE FUNCTION release_backups.precision_calc_item_in_use(p_org uuid, p_item uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE fk record; v_n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM proposal_line_items WHERE pricebook_item_id = p_item) THEN RETURN true; END IF;
  IF to_regclass('public.lot_work_lines') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM lot_work_lines WHERE item_id = $1' INTO v_n USING p_item;
    IF v_n > 0 THEN RETURN true; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pricebook_items WHERE org_id = p_org AND id <> p_item AND components @> jsonb_build_array(jsonb_build_object('itemId', p_item::text))) THEN RETURN true; END IF;
  IF EXISTS (SELECT 1 FROM orgs WHERE id = p_org AND (settings->'quoteMargin'->>'tripItemId' = p_item::text OR settings->'hourlyBilling'->>'tripChargeItemId' = p_item::text)) THEN RETURN true; END IF;
  FOR fk IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confrelid = 'public.pricebook_items'::regclass AND array_length(c.conkey, 1) = 1
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.tbl, fk.col) INTO v_n USING p_item;
    IF v_n > 0 THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$$;

-- True when any single-column FK row points at this row of `p_table` (customers / pricebooks).
CREATE OR REPLACE FUNCTION release_backups.precision_calc_row_in_use(p_table regclass, p_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE fk record; v_n bigint;
BEGIN
  FOR fk IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confrelid = p_table AND array_length(c.conkey, 1) = 1
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.tbl, fk.col) INTO v_n USING p_id;
    IF v_n > 0 THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.precision_calculator_rates(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org      constant uuid := '9e824301-03b7-4776-98bf-1709a505acdb';
  c_horton   constant uuid := '861521ef-2005-46fc-89c0-5e41c6fafe56';
  c_def_sod  constant uuid := '036c839f-eb0c-44ca-aa73-eab21461cc5c';
  v_run uuid := gen_random_uuid();
  v_seq int := 0;
  v_default uuid; v_horton_list uuid; v_builders_list uuid; v_list uuid; v_id uuid; v_cust uuid;
  r record; v_prev jsonb; v_applied jsonb; v_settings jsonb; v_travel uuid; v_parts jsonb; v_n int;
  v_preview jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb; v_customers jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS DISTINCT FROM c_org THEN RAISE EXCEPTION 'this file is for Precision Maintenance (%) only', c_org; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF NOT EXISTS (SELECT 1 FROM orgs WHERE id = p_org AND settings->'profile'->>'id' = 'lawn_landscape') THEN RAISE EXCEPTION 'company is not on the lawn_landscape profile; stopped'; END IF;
  IF p_mode = 'apply' AND EXISTS (SELECT 1 FROM release_backups.precision_calc_rates WHERE org_id = p_org AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'already applied (run the undo first)';
  END IF;

  SELECT id INTO v_default FROM pricebooks WHERE org_id = p_org AND is_default AND retired_at IS NULL ORDER BY created_at LIMIT 1;
  IF v_default IS NULL THEN RAISE EXCEPTION 'no default price list'; END IF;
  SELECT id INTO v_horton_list FROM pricebooks WHERE org_id = p_org AND lower(name) = 'd.r. horton' AND retired_at IS NULL ORDER BY created_at LIMIT 1;
  SELECT id INTO v_builders_list FROM pricebooks WHERE org_id = p_org AND lower(name) = 'new builders' AND retired_at IS NULL ORDER BY created_at LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM customers WHERE id = c_horton AND org_id = p_org) THEN RAISE EXCEPTION 'D.R. Horton customer % not found', c_horton; END IF;

  -- ---------------- preview: every price row per builder, and what would be skipped ----------------
  IF p_mode = 'preview' THEN
    FOR r IN SELECT * FROM release_backups.precision_calc_rate_rows() ORDER BY list_key, section, name LOOP
      v_list := CASE r.list_key WHEN 'horton' THEN v_horton_list WHEN 'builders' THEN v_builders_list ELSE v_default END;
      IF v_list IS NOT NULL AND EXISTS (SELECT 1 FROM pricebook_items WHERE org_id = p_org AND pricebook_id = v_list AND lower(name) = lower(r.name)) THEN
        v_skipped := v_skipped || jsonb_build_object('list', r.list_key, 'item', r.name, 'why', 'an item of that name is already on the list');
      ELSE
        v_preview := v_preview || jsonb_build_object(
          'list', CASE r.list_key WHEN 'horton' THEN 'D.R. Horton' WHEN 'builders' THEN 'New builders (Golden, Pafford)' ELSE 'Default Pricebook (homeowners / no builder)' END,
          'section', r.section, 'item', r.name, 'unit', r.unit, 'price', r.price, 'cost', r.cost, 'sq_ft_per_unit', r.coverage,
          'small_order', r.small_order, 'kit_of', r.kit);
      END IF;
    END LOOP;
    RETURN jsonb_build_object('mode', 'preview', 'wrote_nothing', true, 'org', p_org,
      'existing_lists_kept', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'items', (SELECT count(*) FROM pricebook_items i WHERE i.pricebook_id = b.id), 'default', is_default) ORDER BY name), '[]'::jsonb)
                                FROM pricebooks b WHERE org_id = p_org AND retired_at IS NULL),
      'note', 'New list "New builders" sits beside the existing "Builder" list, which is left as is (its 10 items keep their prices).',
      'lists', jsonb_build_object('D.R. Horton', CASE WHEN v_horton_list IS NULL THEN 'will be created' ELSE 'exists: ' || v_horton_list END,
                                  'New builders', CASE WHEN v_builders_list IS NULL THEN 'will be created' ELSE 'exists: ' || v_builders_list END,
                                  'Default Pricebook', v_default),
      'items_to_add', jsonb_array_length(v_preview), 'items', v_preview, 'skipped', v_skipped,
      'default_sod_update', (SELECT jsonb_build_object('item', name, 'price_kept', unit_price, 'cost_now', cost_price, 'cost_after', 125,
                                                         'sq_ft_now', coverage_sqft, 'sq_ft_after', 475, 'section_now', adder_category, 'section_after', 'Sod')
                               FROM pricebook_items WHERE id = c_def_sod AND org_id = p_org),
      'customers', jsonb_build_array(
        jsonb_build_object('name', 'D.R. Horton', 'action', 'price list -> D.R. Horton (only if it has none)', 'price_list_now', (SELECT pricebook_id FROM customers WHERE id = c_horton)),
        jsonb_build_object('name', 'Golden', 'action', CASE WHEN EXISTS (SELECT 1 FROM customers WHERE org_id = p_org AND lower(trim(name)) = 'golden') THEN 'exists: price list -> New builders (only if it has none)' ELSE 'create (new_build) with price list New builders' END),
        jsonb_build_object('name', 'Pafford', 'action', CASE WHEN EXISTS (SELECT 1 FROM customers WHERE org_id = p_org AND lower(trim(name)) = 'pafford') THEN 'exists: price list -> New builders (only if it has none)' ELSE 'create (new_build) with price list New builders' END)),
      'settings', CASE WHEN (SELECT coalesce(settings, '{}'::jsonb) ? 'quoteMargin' FROM orgs WHERE id = p_org) THEN 'quoteMargin already set: left alone'
                       ELSE 'quoteMargin: margin bar on, quick pricing on, goal 30%, overhead $0, sod waste 0%, travel fee at 70+ driving miles (Travel fee item)' END);
  END IF;

  -- ---------------- apply (one function = one transaction) ----------------
  IF v_horton_list IS NULL THEN
    INSERT INTO pricebooks (org_id, name, is_default) VALUES (p_org, 'D.R. Horton', false) RETURNING id INTO v_horton_list;
    v_seq := v_seq + 1; INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, applied) VALUES (v_run, v_seq, p_org, 'pricebook', v_horton_list, jsonb_build_object('name', 'D.R. Horton'));
  END IF;
  IF v_builders_list IS NULL THEN
    INSERT INTO pricebooks (org_id, name, is_default) VALUES (p_org, 'New builders', false) RETURNING id INTO v_builders_list;
    v_seq := v_seq + 1; INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, applied) VALUES (v_run, v_seq, p_org, 'pricebook', v_builders_list, jsonb_build_object('name', 'New builders'));
  END IF;

  -- items (kits after their parts, so the parts can be found by name on the same list)
  FOR r IN SELECT * FROM release_backups.precision_calc_rate_rows() ORDER BY (kit IS NOT NULL), list_key, section, name LOOP
    v_list := CASE r.list_key WHEN 'horton' THEN v_horton_list WHEN 'builders' THEN v_builders_list ELSE v_default END;
    IF EXISTS (SELECT 1 FROM pricebook_items WHERE org_id = p_org AND pricebook_id = v_list AND lower(name) = lower(r.name)) THEN CONTINUE; END IF;
    v_parts := NULL;
    IF r.kit IS NOT NULL THEN
      SELECT jsonb_agg(jsonb_build_object('itemId', i.id::text, 'qty', 1)) INTO v_parts
        FROM unnest(r.kit) k(n) JOIN pricebook_items i ON i.org_id = p_org AND i.pricebook_id = v_list AND lower(i.name) = lower(k.n);
      IF coalesce(jsonb_array_length(v_parts), 0) <> array_length(r.kit, 1) THEN RAISE EXCEPTION 'kit % on %: a part is missing or doubled; rolled back', r.name, r.list_key; END IF;
    END IF;
    INSERT INTO pricebook_items (org_id, pricebook_id, category, item_type, name, unit, unit_price, cost_price, material_cost, is_adder, adder_category,
                                 visibility, show_to_customer, is_taxable, description, coverage_sqft, small_order, components)
    VALUES (p_org, v_list, 'addons', 'addon', r.name, r.unit::unit, r.price, r.cost, r.cost, true, r.section,
            'all', true, false, r.description, r.coverage, r.small_order, v_parts)
    RETURNING id INTO v_id;
    IF r.name = 'Travel fee' THEN v_travel := v_id; END IF;
    v_seq := v_seq + 1;
    INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, applied)
    VALUES (v_run, v_seq, p_org, 'item', v_id, jsonb_build_object('list', r.list_key, 'pricebook_id', v_list, 'name', r.name, 'unit_price', r.price, 'cost_price', r.cost,
                                                                   'active', true, 'is_taxable', false, 'coverage_sqft', r.coverage, 'small_order', r.small_order, 'components', v_parts));
  END LOOP;
  IF v_travel IS NULL THEN SELECT id INTO v_travel FROM pricebook_items WHERE org_id = p_org AND pricebook_id = v_default AND lower(name) = 'travel fee' AND active LIMIT 1; END IF;

  -- the default list's existing sod: cost, coverage, section (price kept)
  SELECT jsonb_build_object('cost_price', cost_price, 'material_cost', material_cost, 'coverage_sqft', coverage_sqft, 'adder_category', adder_category)
    INTO v_prev FROM pricebook_items WHERE id = c_def_sod AND org_id = p_org FOR UPDATE;
  IF v_prev IS NOT NULL THEN
    v_applied := jsonb_build_object('cost_price', 125, 'material_cost', 125, 'coverage_sqft', 475, 'adder_category', 'Sod');
    UPDATE pricebook_items SET cost_price = 125, material_cost = 125, coverage_sqft = 475, adder_category = 'Sod', updated_at = now() WHERE id = c_def_sod AND org_id = p_org;
    v_seq := v_seq + 1;
    INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, prev, applied) VALUES (v_run, v_seq, p_org, 'item_update', c_def_sod, v_prev, v_applied);
  END IF;

  -- customers: Horton -> its list; Golden / Pafford made if missing (createCustomerOnly's insert: name + category) -> New builders
  FOR r IN SELECT * FROM (VALUES ('D.R. Horton', 'horton'), ('Golden', 'builders'), ('Pafford', 'builders')) AS t(cname, list_key) LOOP
    v_list := CASE r.list_key WHEN 'horton' THEN v_horton_list ELSE v_builders_list END;
    v_cust := NULL;
    IF r.cname = 'D.R. Horton' THEN v_cust := c_horton;
    ELSE
      SELECT id INTO v_cust FROM customers WHERE org_id = p_org AND lower(trim(name)) = lower(r.cname) ORDER BY created_at LIMIT 1;
      IF v_cust IS NULL THEN
        INSERT INTO customers (org_id, name, category, pricebook_id) VALUES (p_org, r.cname, 'new_build', v_list) RETURNING id INTO v_cust;
        v_seq := v_seq + 1;
        INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, applied) VALUES (v_run, v_seq, p_org, 'customer', v_cust, jsonb_build_object('name', r.cname, 'category', 'new_build', 'pricebook_id', v_list, 'email', NULL, 'phone', NULL, 'address_text', NULL));
        v_customers := v_customers || jsonb_build_object('name', r.cname, 'created', true, 'id', v_cust);
        CONTINUE;
      END IF;
    END IF;
    -- an existing customer gets the list only when it has none (a list someone already chose is never replaced)
    UPDATE customers SET pricebook_id = v_list, updated_at = now() WHERE id = v_cust AND org_id = p_org AND pricebook_id IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN
      v_seq := v_seq + 1;
      INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, prev, applied) VALUES (v_run, v_seq, p_org, 'customer_pricebook', v_cust, jsonb_build_object('pricebook_id', NULL), jsonb_build_object('pricebook_id', v_list));
    END IF;
    v_customers := v_customers || jsonb_build_object('name', r.cname, 'created', false, 'id', v_cust, 'price_list_set', v_n = 1);
  END LOOP;

  -- quote settings, only when the company has none
  SELECT settings INTO v_settings FROM orgs WHERE id = p_org FOR UPDATE;
  IF NOT (coalesce(v_settings, '{}'::jsonb) ? 'quoteMargin') THEN
    v_applied := jsonb_build_object('panel', true, 'quickPricing', true, 'targetPercent', 30, 'overheadCents', 0, 'sodWastePercent', 0)
                 || CASE WHEN v_travel IS NOT NULL THEN jsonb_build_object('tripMinMiles', 70, 'tripItemId', v_travel::text) ELSE '{}'::jsonb END;
    UPDATE orgs SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{quoteMargin}', v_applied, true) WHERE id = p_org;
    v_seq := v_seq + 1;
    INSERT INTO release_backups.precision_calc_rates (run_id, seq, org_id, kind, row_id, prev, applied) VALUES (v_run, v_seq, p_org, 'settings', p_org, NULL, v_applied);
  END IF;

  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org,
    'items_added', (SELECT count(*) FROM release_backups.precision_calc_rates WHERE run_id = v_run AND kind = 'item'),
    'lists', jsonb_build_object('D.R. Horton', v_horton_list, 'New builders', v_builders_list), 'customers', v_customers,
    'undo', format('SELECT release_backups.undo_precision_calculator_rates(%L);', p_org));
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_precision_calculator_rates(p_org uuid, p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r record; v_n int; v_kept jsonb := '[]'::jsonb; v_done int := 0; v_cur jsonb;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'pass the org id'; END IF;
  -- newest first: settings, customers, the sod update, items (kits before parts), lists last
  FOR r IN
    SELECT * FROM release_backups.precision_calc_rates
     WHERE org_id = p_org AND undone_at IS NULL AND (p_run IS NULL OR run_id = p_run)
     ORDER BY applied_at DESC, seq DESC
  LOOP
    IF r.kind = 'settings' THEN
      SELECT settings->'quoteMargin' INTO v_cur FROM orgs WHERE id = p_org FOR UPDATE;
      IF v_cur IS NOT DISTINCT FROM r.applied THEN
        UPDATE orgs SET settings = settings - 'quoteMargin' WHERE id = p_org;
      ELSE
        v_kept := v_kept || jsonb_build_object('kind', 'settings', 'why', 'changed since apply: left as is');
      END IF;
    ELSIF r.kind = 'customer_pricebook' THEN
      UPDATE customers SET pricebook_id = NULL, updated_at = now() WHERE id = r.row_id AND org_id = p_org AND pricebook_id = (r.applied->>'pricebook_id')::uuid;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_kept := v_kept || jsonb_build_object('kind', 'customer price list', 'customer', r.row_id, 'why', 'changed since apply'); END IF;
    ELSIF r.kind = 'customer' THEN
      -- Only while the row still equals what apply wrote; an edited customer is kept as is and listed.
      IF NOT EXISTS (SELECT 1 FROM customers WHERE id = r.row_id AND org_id = p_org AND name = r.applied->>'name' AND category IS NOT DISTINCT FROM r.applied->>'category'
                       AND pricebook_id IS NOT DISTINCT FROM (r.applied->>'pricebook_id')::uuid AND email IS NULL AND phone IS NULL AND address_text IS NULL) THEN
        v_kept := v_kept || jsonb_build_object('kind', 'customer', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'changed since apply: kept as is');
      ELSIF release_backups.precision_calc_row_in_use('public.customers'::regclass, r.row_id) THEN
        UPDATE customers SET pricebook_id = NULL, updated_at = now() WHERE id = r.row_id AND org_id = p_org AND pricebook_id = (r.applied->>'pricebook_id')::uuid;
        v_kept := v_kept || jsonb_build_object('kind', 'customer', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'has deals, lots or other records: kept (price list cleared)');
      ELSE
        DELETE FROM customers WHERE id = r.row_id AND org_id = p_org;
      END IF;
    ELSIF r.kind = 'item_update' THEN
      UPDATE pricebook_items
         SET cost_price = (r.prev->>'cost_price')::numeric, material_cost = (r.prev->>'material_cost')::numeric,
             coverage_sqft = (r.prev->>'coverage_sqft')::numeric, adder_category = r.prev->>'adder_category', updated_at = now()
       WHERE id = r.row_id AND org_id = p_org
         AND cost_price IS NOT DISTINCT FROM (r.applied->>'cost_price')::numeric AND material_cost IS NOT DISTINCT FROM (r.applied->>'material_cost')::numeric
         AND coverage_sqft IS NOT DISTINCT FROM (r.applied->>'coverage_sqft')::numeric AND adder_category IS NOT DISTINCT FROM r.applied->>'adder_category';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_kept := v_kept || jsonb_build_object('kind', 'sod item', 'id', r.row_id, 'why', 'changed since apply'); END IF;
    ELSIF r.kind = 'item' THEN
      -- Only while the item still equals what apply wrote (price, cost, list, tax, coverage, small-order rule, kit, on/off); an edited item is kept and listed.
      IF NOT EXISTS (SELECT 1 FROM pricebook_items WHERE id = r.row_id AND org_id = p_org
                       AND name = r.applied->>'name' AND pricebook_id = (r.applied->>'pricebook_id')::uuid
                       AND unit_price = (r.applied->>'unit_price')::numeric AND cost_price IS NOT DISTINCT FROM (r.applied->>'cost_price')::numeric
                       AND active = true AND is_taxable = false AND coverage_sqft IS NOT DISTINCT FROM (r.applied->>'coverage_sqft')::numeric
                       AND small_order IS NOT DISTINCT FROM nullif(r.applied->'small_order', 'null'::jsonb) AND components IS NOT DISTINCT FROM nullif(r.applied->'components', 'null'::jsonb)) THEN
        v_kept := v_kept || jsonb_build_object('kind', 'item', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'changed since apply: kept as is');
      ELSIF release_backups.precision_calc_item_in_use(p_org, r.row_id) THEN
        UPDATE pricebook_items SET active = false, updated_at = now() WHERE id = r.row_id AND org_id = p_org;
        v_kept := v_kept || jsonb_build_object('kind', 'item', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'used on a quote / lot / kit: turned off, not deleted');
      ELSE
        DELETE FROM pricebook_items WHERE id = r.row_id AND org_id = p_org;
      END IF;
    ELSIF r.kind = 'pricebook' THEN
      IF EXISTS (SELECT 1 FROM pricebook_items WHERE pricebook_id = r.row_id) OR release_backups.precision_calc_row_in_use('public.pricebooks'::regclass, r.row_id) THEN
        UPDATE pricebooks SET retired_at = coalesce(retired_at, now()) WHERE id = r.row_id AND org_id = p_org;
        v_kept := v_kept || jsonb_build_object('kind', 'price list', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'still used: retired, not deleted');
      ELSE
        DELETE FROM pricebooks WHERE id = r.row_id AND org_id = p_org;
      END IF;
    END IF;
    UPDATE release_backups.precision_calc_rates SET undone_at = now() WHERE run_id = r.run_id AND seq = r.seq;
    v_done := v_done + 1;
  END LOOP;
  RETURN jsonb_build_object('undone', v_done, 'kept', v_kept, 'kept_count', jsonb_array_length(v_kept));
END;
$$;

REVOKE ALL ON FUNCTION release_backups.precision_calc_rate_rows() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_calc_item_in_use(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_calc_row_in_use(regclass, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_calculator_rates(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_precision_calculator_rates(uuid, uuid) FROM PUBLIC;
