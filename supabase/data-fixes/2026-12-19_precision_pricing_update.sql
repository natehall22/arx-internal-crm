-- Precision Maintenance: match the CRM price lists to Evan's current calculator (Nathan's decisions, 2026-12-19).
--
-- WHY: the 12/16 load (2026-12-16_precision_calculator_rates.sql) put the Wesley Park site rates on the plain "D.R. Horton" list,
-- but in Evan's tool those rates are a preset for the Wesley Park community only; his D.R. Horton book has the Express plant
-- package ($375) and sod ($210) and NO site rates (the quote's own prices). The "Builder" and "Default Pricebook" lists also still
-- carry older sample prices that are not in Evan's tool.
--
-- WHAT IT DOES (org 9e824301-03b7-4776-98bf-1709a505acdb only; the function refuses any other company):
--   1. NEW list "D.R. Horton · Wesley Park": the Wesley Park site rates (pad 650, slab 400, rough 500, culvert 350, final 500,
--      ditch 50, fill dirt 208/load cost 180), the kit "One of each phase + culvert & ditch" $2,450 (parts on the same list), and the
--      D.R. Horton plant/sod rows (Express package 375 / cost 101.20, sod 210 / cost 125 / 475 sq ft, plants, add-ons, pine straw,
--      tree) so a Wesley Park quote still prices plants. A quote picks this list with the quote's own price-list choice
--      (proposals.pricebook_id): there is NO development- or lot-level price list in the schema (properties.community is text only),
--      so nothing is "attached" to the Wesley Park lots.
--      The same 8 site rows on the plain "D.R. Horton" list are retired (active = false), unless p_retire_horton_site = false.
--      CAUTION: lot work (lib/lot-work-db.ts → loadCustomerCatalog) prices from the CUSTOMER's list, so after the retire the 7
--      Wesley Park lot jobs (customer D.R. Horton) can no longer add site work from the price list on the lot card.
--   2. Retires (active = false, never deleted) the older sample prices on "Builder" (already a retired list) and "Default Pricebook";
--      Default's $220 sod is retired and Evan's standard sod is added at $210 / cost $125 / 475 sq ft per pallet.
--      A row is retired only while it still has the expected name AND price (an edited row is skipped and listed).
--   3. Adds Evan's services to Default as $0 rows in section "Site & landscape services" (unit: job). The CRM has NO
--      "price entered on the quote" mode (price_type is fixed/percentage only; unit_price is NOT NULL), so these follow the $0
--      pattern and the rep must type the price on each quote line (the builder only blocks $0 on RECURRING lines).
--   New items: is_taxable = false (Nathan 2026-12-16: no sales tax on Precision quotes), visible to customers, no cost notes.
--   NOT touched: Golden, Pafford, New builders, test DELETE, customers, quotes, company settings. Crew rates (site operator $34/hr,
--   site employee $22/hr) have no home: nothing in the CRM turns labor_hours_per_unit into a cost (no company $/hr setting).
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to any company table):
--   1. Running the whole file (re)creates functions + a backup table in the private schema `release_backups`.
--   2. Preview (read-only):  SELECT release_backups.precision_pricing_dec19('9e824301-03b7-4776-98bf-1709a505acdb', 'preview');
--   3. Apply (one transaction): SELECT release_backups.precision_pricing_dec19('9e824301-03b7-4776-98bf-1709a505acdb', 'apply');
--      Keep D.R. Horton's site rows on:  ... precision_pricing_dec19('9e824301-03b7-4776-98bf-1709a505acdb', 'apply', false);
--   4. Undo:                 SELECT release_backups.undo_precision_pricing_dec19('9e824301-03b7-4776-98bf-1709a505acdb');
-- Backup + undo: every write stores the full row before (prev) and after (applied). Undo turns a retired row back on only while it
-- is still off; removes a created item only while it still equals what apply wrote (edited = kept and listed) and nothing points at
-- it (else it is turned off); removes the created list only when it is empty and unreferenced (else it is retired).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.precision_pricing_dec19 (
  run_id      uuid        NOT NULL,
  seq         int         NOT NULL,
  org_id      uuid        NOT NULL,
  kind        text        NOT NULL CHECK (kind IN ('pricebook', 'item', 'item_retire')),
  row_id      uuid        NOT NULL,
  prev        jsonb       NULL,
  applied     jsonb       NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  undo_note   text        NULL,
  PRIMARY KEY (run_id, seq)
);

-- Rows to retire: list key, exact name, the price it must still have. horton = only when p_retire_horton_site.
CREATE OR REPLACE FUNCTION release_backups.precision_pricing_dec19_retire_rows()
RETURNS TABLE (list_key text, name text, price numeric)
LANGUAGE sql IMMUTABLE AS $$
  SELECT 'default', v.name, v.price FROM (VALUES
    ('Small plant package', 425.00), ('Standard plant package', 550.00), ('Sod installation', 220.00), ('Standard yard mowing', 45.00),
    ('Soft wash', 225.00), ('Exterior cleaning', 75.00), ('Tractor service · Final grade', 300.00), ('Tractor service · Grading fill', 50.00),
    ('Tractor service · Haul outs', 50.00), ('Tractor service · Rough grade', 250.00),
    ('Backflow test (annual)', 0.00), ('Hedge trimming', 0.00), ('Irrigation system inspection', 0.00), ('Move-out interior cleaning', 0.00),
    ('Mulch install', 0.00), ('Palm trimming', 0.00), ('Sprinkler head replacement', 0.00), ('Sprinkler repair (per zone)', 0.00)
  ) AS v(name, price)
  UNION ALL
  SELECT 'builder', v.name, v.price FROM (VALUES
    ('Small plant package', 425.00), ('Standard plant package', 550.00), ('Sod installation', 245.00), ('Standard yard mowing', 45.00),
    ('Soft wash', 225.00), ('Exterior cleaning', 75.00), ('Tractor service · Final grade', 300.00), ('Tractor service · Grading fill', 50.00),
    ('Tractor service · Haul outs', 50.00), ('Tractor service · Rough grade', 250.00)
  ) AS v(name, price)
  UNION ALL
  SELECT 'horton', v.name, v.price FROM (VALUES
    ('Pad (includes lot scrape)', 650.00), ('Slab grade', 400.00), ('Rough grade', 500.00), ('Culvert install', 350.00),
    ('Final grade', 500.00), ('Ditch grading', 50.00), ('Fill dirt', 208.00), ('One of each phase + culvert & ditch', 2450.00)
  ) AS v(name, price)
$$;

-- Rows to add. list_key: wesley | default. kit = names of the parts on the same list (qty 1 each).
CREATE OR REPLACE FUNCTION release_backups.precision_pricing_dec19_new_rows()
RETURNS TABLE (list_key text, name text, unit text, price numeric, cost numeric, section text, coverage numeric, description text, kit text[])
LANGUAGE sql IMMUTABLE AS $$
  SELECT 'wesley', v.name, v.unit, v.price, v.cost, 'Plants', NULL::numeric, v.description, NULL::text[]
    FROM (VALUES
      ('D.R. Horton · Express plant package', 'package', 375.00, 101.20,
       '5 standard 3-gallon plants, 10 one-gallon plants, 1 included 3-gallon plant and 3 bales of pine straw, installed.'),
      ('3-gallon plants', 'each', 33.50, 9.10, NULL::text),
      ('3-gallon plants · package add-on', 'each', 22.75, 9.10, 'Extra 3-gallon plants on a quote that has a plant package.'),
      ('1-gallon plants', 'each', 12.41, 3.37, NULL),
      ('1-gallon plants · package add-on', 'each', 8.43, 3.37, 'Extra 1-gallon plants on a quote that has a plant package.'),
      ('Pine straw (bale)', 'each', 10.00, 4.00, NULL),
      ('Tree', 'each', 350.00, NULL, NULL)
    ) AS v(name, unit, price, cost, description)
  UNION ALL
  SELECT 'wesley', 'Sod installation', 'pallet', 210.00, 125.00, 'Sod', 475, 'About 475 sq ft per pallet, installed.', NULL
  UNION ALL
  SELECT 'wesley', v.name, v.unit, v.price, v.cost, 'Site work', NULL, v.description, NULL
    FROM (VALUES
      ('Pad (includes lot scrape)', 'lot', 650.00, NULL::numeric, NULL::text),
      ('Slab grade', 'lot', 400.00, NULL, NULL),
      ('Rough grade', 'lot', 500.00, NULL, NULL),
      ('Culvert install', 'lot', 350.00, NULL, NULL),
      ('Final grade', 'lot', 500.00, NULL, NULL),
      ('Ditch grading', 'lot', 50.00, NULL, NULL),
      ('Fill dirt', 'load', 208.00, 180.00, 'Per load.')
    ) AS v(name, unit, price, cost, description)
  UNION ALL
  SELECT 'wesley', 'One of each phase + culvert & ditch', 'package', 2450.00, NULL, 'Site work', NULL,
         'Pad, slab grade, rough grade, culvert install, final grade and ditch grading.',
         ARRAY['Pad (includes lot scrape)', 'Slab grade', 'Rough grade', 'Culvert install', 'Final grade', 'Ditch grading']
  UNION ALL
  SELECT 'default', 'Sod installation', 'pallet', 210.00, 125.00, 'Sod', 475, 'About 475 sq ft per pallet, installed.', NULL
  UNION ALL
  SELECT 'default', v.name, 'job', 0.00, NULL, 'Site & landscape services', NULL, NULL, NULL
    FROM (VALUES ('Irrigation installation'), ('Drainage & French drains'), ('Seed & straw'), ('Mulch & rock'), ('Land clearing'),
                 ('Retaining wall'), ('Gravel driveway'), ('Erosion control'), ('Fence installation')) AS v(name)
$$;

CREATE OR REPLACE FUNCTION release_backups.precision_pricing_dec19(p_org uuid, p_mode text DEFAULT 'preview', p_retire_horton_site boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org      constant uuid := '9e824301-03b7-4776-98bf-1709a505acdb';
  c_default  constant uuid := '82fc5f59-019d-42c1-b268-b5e4a6861232';
  c_builder  constant uuid := '4d3dbd84-9835-483b-836c-6c459fcfd9df';
  c_horton   constant uuid := 'dd07f0d2-c95f-46a1-a5a9-c65ca127f311';
  c_wp_name  constant text := 'D.R. Horton · Wesley Park';
  v_run uuid := gen_random_uuid();
  v_seq int := 0;
  v_wesley uuid; v_list uuid; v_id uuid; r record; v_row jsonb; v_parts jsonb;
  v_retire jsonb := '[]'::jsonb; v_retire_skip jsonb := '[]'::jsonb; v_add jsonb := '[]'::jsonb; v_add_skip jsonb := '[]'::jsonb;
  v_refs jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS DISTINCT FROM c_org THEN RAISE EXCEPTION 'this file is for Precision Maintenance (%) only', c_org; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN PERFORM pg_advisory_xact_lock(hashtext('release_backups.precision_pricing_dec19')); END IF;
  IF NOT EXISTS (SELECT 1 FROM orgs WHERE id = p_org AND settings->'profile'->>'id' = 'lawn_landscape') THEN RAISE EXCEPTION 'company is not on the lawn_landscape profile; stopped'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pricebooks WHERE id = c_default AND org_id = p_org AND is_default AND name = 'Default Pricebook') THEN RAISE EXCEPTION 'Default Pricebook not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pricebooks WHERE id = c_builder AND org_id = p_org AND name = 'Builder') THEN RAISE EXCEPTION 'Builder list not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pricebooks WHERE id = c_horton AND org_id = p_org AND name = 'D.R. Horton' AND retired_at IS NULL) THEN RAISE EXCEPTION 'D.R. Horton list not found'; END IF;
  IF p_mode = 'apply' AND EXISTS (SELECT 1 FROM release_backups.precision_pricing_dec19 WHERE org_id = p_org AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'already applied (run the undo first)';
  END IF;
  SELECT id INTO v_wesley FROM pricebooks WHERE org_id = p_org AND name = c_wp_name AND retired_at IS NULL ORDER BY created_at LIMIT 1;

  -- ---------------- 1. retire (before adding, so Default's new sod does not meet the old one) ----------------
  FOR r IN SELECT * FROM release_backups.precision_pricing_dec19_retire_rows() ORDER BY list_key, name LOOP
    IF r.list_key = 'horton' AND NOT p_retire_horton_site THEN CONTINUE; END IF;
    v_list := CASE r.list_key WHEN 'default' THEN c_default WHEN 'builder' THEN c_builder ELSE c_horton END;
    v_id := NULL;
    SELECT id, to_jsonb(i) INTO v_id, v_row FROM pricebook_items i
     WHERE org_id = p_org AND pricebook_id = v_list AND name = r.name AND unit_price = r.price AND active
     ORDER BY created_at LIMIT 1 FOR UPDATE;
    IF v_id IS NULL THEN
      v_retire_skip := v_retire_skip || jsonb_build_object('list', r.list_key, 'item', r.name, 'expected_price', r.price,
        'why', 'no active row with that name and price (already off, renamed or repriced): left as is');
      CONTINUE;
    END IF;
    -- anything that would keep pointing at it: another active item's kit (outside this retire set) or a company setting
    IF EXISTS (SELECT 1 FROM orgs WHERE id = p_org AND (settings->'quoteMargin'->>'tripItemId' = v_id::text OR settings->'hourlyBilling'->>'tripChargeItemId' = v_id::text)) THEN
      v_refs := v_refs || jsonb_build_object('item', r.name, 'list', r.list_key, 'ref', 'company setting');
    END IF;
    IF EXISTS (SELECT 1 FROM pricebook_items k WHERE k.org_id = p_org AND k.active AND k.id <> v_id
                 AND k.components @> jsonb_build_array(jsonb_build_object('itemId', v_id::text))
                 AND NOT (k.pricebook_id = c_horton AND k.name = 'One of each phase + culvert & ditch' AND p_retire_horton_site)) THEN
      v_refs := v_refs || jsonb_build_object('item', r.name, 'list', r.list_key, 'ref', 'part of an active kit');
    END IF;
    v_retire := v_retire || jsonb_build_object('list', r.list_key, 'item', r.name, 'price', r.price, 'id', v_id,
      'quote_lines', (SELECT count(*) FROM proposal_line_items WHERE pricebook_item_id = v_id),
      'lot_lines', (SELECT count(*) FROM lot_work_lines WHERE item_id = v_id));
    IF p_mode = 'apply' THEN
      UPDATE pricebook_items SET active = false, updated_at = now() WHERE id = v_id AND org_id = p_org;
      v_seq := v_seq + 1;
      INSERT INTO release_backups.precision_pricing_dec19 (run_id, seq, org_id, kind, row_id, prev, applied)
      VALUES (v_run, v_seq, p_org, 'item_retire', v_id, v_row, (SELECT to_jsonb(i) FROM pricebook_items i WHERE id = v_id));
    END IF;
  END LOOP;
  IF p_mode = 'apply' AND jsonb_array_length(v_refs) > 0 THEN RAISE EXCEPTION 'a retired item is still referenced (%); rolled back', v_refs; END IF;

  -- ---------------- 2. the Wesley Park list ----------------
  IF p_mode = 'apply' AND v_wesley IS NULL THEN
    INSERT INTO pricebooks (org_id, name, is_default) VALUES (p_org, c_wp_name, false) RETURNING id INTO v_wesley;
    v_seq := v_seq + 1;
    INSERT INTO release_backups.precision_pricing_dec19 (run_id, seq, org_id, kind, row_id, applied)
    VALUES (v_run, v_seq, p_org, 'pricebook', v_wesley, (SELECT to_jsonb(b) FROM pricebooks b WHERE id = v_wesley));
  END IF;

  -- ---------------- 3. new items (kits after their parts) ----------------
  FOR r IN SELECT * FROM release_backups.precision_pricing_dec19_new_rows() ORDER BY (kit IS NOT NULL), list_key, section, name LOOP
    v_list := CASE r.list_key WHEN 'wesley' THEN v_wesley ELSE c_default END;
    IF v_list IS NOT NULL AND EXISTS (SELECT 1 FROM pricebook_items WHERE org_id = p_org AND pricebook_id = v_list AND lower(name) = lower(r.name) AND active
                                        AND NOT (p_mode = 'preview' AND r.list_key = 'default' AND name = 'Sod installation' AND unit_price = 220.00)) THEN
      v_add_skip := v_add_skip || jsonb_build_object('list', r.list_key, 'item', r.name, 'why', 'an active item of that name is already on the list');
      CONTINUE;
    END IF;
    v_add := v_add || jsonb_build_object('list', CASE r.list_key WHEN 'wesley' THEN c_wp_name ELSE 'Default Pricebook' END,
      'section', r.section, 'item', r.name, 'unit', r.unit, 'price', r.price, 'cost', r.cost, 'sq_ft_per_unit', r.coverage, 'kit_of', r.kit);
    IF p_mode = 'preview' THEN CONTINUE; END IF;
    v_parts := NULL;
    IF r.kit IS NOT NULL THEN
      SELECT jsonb_agg(jsonb_build_object('itemId', i.id::text, 'qty', 1)) INTO v_parts
        FROM unnest(r.kit) k(n) JOIN pricebook_items i ON i.org_id = p_org AND i.pricebook_id = v_list AND i.active AND lower(i.name) = lower(k.n);
      IF coalesce(jsonb_array_length(v_parts), 0) <> array_length(r.kit, 1) THEN RAISE EXCEPTION 'kit % on %: a part is missing or doubled; rolled back', r.name, r.list_key; END IF;
    END IF;
    INSERT INTO pricebook_items (org_id, pricebook_id, category, item_type, name, unit, unit_price, cost_price, material_cost, is_adder, adder_category,
                                 visibility, show_to_customer, is_taxable, description, coverage_sqft, components)
    VALUES (p_org, v_list, 'addons', 'addon', r.name, r.unit::unit, r.price, r.cost, r.cost, true, r.section,
            'all', true, false, r.description, r.coverage, v_parts)
    RETURNING id INTO v_id;
    v_seq := v_seq + 1;
    INSERT INTO release_backups.precision_pricing_dec19 (run_id, seq, org_id, kind, row_id, applied)
    VALUES (v_run, v_seq, p_org, 'item', v_id, (SELECT to_jsonb(i) FROM pricebook_items i WHERE id = v_id));
  END LOOP;

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'wrote_nothing', true, 'org', p_org, 'retire_horton_site', p_retire_horton_site,
      'wesley_park_list', CASE WHEN v_wesley IS NULL THEN 'will be created: ' || c_wp_name ELSE 'exists: ' || v_wesley END,
      'retire_count', jsonb_array_length(v_retire), 'retire', v_retire, 'retire_skipped', v_retire_skip, 'still_referenced', v_refs,
      'add_count', jsonb_array_length(v_add), 'add', v_add, 'add_skipped', v_add_skip,
      'customers_on_builder_list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name)), '[]'::jsonb) FROM customers WHERE org_id = p_org AND pricebook_id = c_builder),
      'wesley_park_lot_jobs_priced_from_horton_list', (SELECT count(DISTINCT j.id) FROM properties p JOIN production_jobs j ON j.property_id = p.id AND j.org_id = p.org_id
                                                       WHERE p.org_id = p_org AND p.community = 'Wesley Park'),
      'note', 'No development/lot-level price list exists; Wesley Park quotes choose the list on the quote. Lot work uses the customer (D.R. Horton) list.');
  END IF;

  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org, 'wesley_park_list', v_wesley,
    'retired', jsonb_array_length(v_retire), 'added', jsonb_array_length(v_add), 'retire_skipped', v_retire_skip, 'add_skipped', v_add_skip,
    'undo', format('SELECT release_backups.undo_precision_pricing_dec19(%L);', p_org));
END;
$$;

-- True when anything points at this price-list item: a quote line, lot work, another item's kit, the company's settings, or any FK.
CREATE OR REPLACE FUNCTION release_backups.precision_pricing_dec19_item_in_use(p_org uuid, p_item uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE fk record; v_n bigint;
BEGIN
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
  -- columns without an FK
  IF EXISTS (SELECT 1 FROM proposal_line_items WHERE pricebook_item_id = p_item) THEN RETURN true; END IF;
  IF EXISTS (SELECT 1 FROM lot_work_lines WHERE item_id = p_item) THEN RETURN true; END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_precision_pricing_dec19(p_org uuid, p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r record; v_n int; v_kept jsonb := '[]'::jsonb; v_done int := 0; fk record; v_used boolean;
BEGIN
  IF p_org IS DISTINCT FROM '9e824301-03b7-4776-98bf-1709a505acdb'::uuid THEN RAISE EXCEPTION 'this file is for Precision Maintenance only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('release_backups.precision_pricing_dec19'));
  -- newest first: kits before parts, items before the list, adds before retires
  FOR r IN
    SELECT * FROM release_backups.precision_pricing_dec19
     WHERE org_id = p_org AND undone_at IS NULL AND (p_run IS NULL OR run_id = p_run)
     ORDER BY applied_at DESC, seq DESC
  LOOP
    IF r.kind = 'item' THEN
      IF NOT EXISTS (SELECT 1 FROM pricebook_items i WHERE id = r.row_id AND org_id = p_org AND (to_jsonb(i) - 'updated_at') = (r.applied - 'updated_at')) THEN
        v_kept := v_kept || jsonb_build_object('kind', 'item', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'changed since apply: kept as is');
      ELSIF release_backups.precision_pricing_dec19_item_in_use(p_org, r.row_id) THEN
        UPDATE pricebook_items SET active = false, updated_at = now() WHERE id = r.row_id AND org_id = p_org;
        v_kept := v_kept || jsonb_build_object('kind', 'item', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'used on a quote / lot / kit: turned off, not deleted');
      ELSE
        DELETE FROM pricebook_items WHERE id = r.row_id AND org_id = p_org;
      END IF;
    ELSIF r.kind = 'item_retire' THEN
      UPDATE pricebook_items SET active = true, updated_at = now() WHERE id = r.row_id AND org_id = p_org AND active = false;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_kept := v_kept || jsonb_build_object('kind', 'retired item', 'id', r.row_id, 'name', r.prev->>'name', 'why', 'already back on or gone: left as is'); END IF;
    ELSIF r.kind = 'pricebook' THEN
      v_used := EXISTS (SELECT 1 FROM pricebook_items WHERE pricebook_id = r.row_id);
      IF NOT v_used THEN
        FOR fk IN
          SELECT c.conrelid::regclass AS tbl, a.attname AS col
            FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
           WHERE c.contype = 'f' AND c.confrelid = 'public.pricebooks'::regclass AND array_length(c.conkey, 1) = 1
        LOOP
          EXECUTE format('SELECT count(*) > 0 FROM %s WHERE %I = $1', fk.tbl, fk.col) INTO v_used USING r.row_id;
          EXIT WHEN v_used;
        END LOOP;
        v_used := v_used OR EXISTS (SELECT 1 FROM customers WHERE pricebook_id = r.row_id) OR EXISTS (SELECT 1 FROM proposals WHERE pricebook_id = r.row_id);
      END IF;
      IF v_used THEN
        UPDATE pricebooks SET retired_at = coalesce(retired_at, now()) WHERE id = r.row_id AND org_id = p_org;
        v_kept := v_kept || jsonb_build_object('kind', 'price list', 'id', r.row_id, 'name', r.applied->>'name', 'why', 'still used: retired, not deleted');
      ELSE
        DELETE FROM pricebooks WHERE id = r.row_id AND org_id = p_org;
      END IF;
    END IF;
    UPDATE release_backups.precision_pricing_dec19 SET undone_at = now() WHERE run_id = r.run_id AND seq = r.seq;
    v_done := v_done + 1;
  END LOOP;
  RETURN jsonb_build_object('undone', v_done, 'kept', v_kept, 'kept_count', jsonb_array_length(v_kept));
END;
$$;

REVOKE ALL ON FUNCTION release_backups.precision_pricing_dec19_retire_rows() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_pricing_dec19_new_rows() FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_pricing_dec19(uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.precision_pricing_dec19_item_in_use(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_precision_pricing_dec19(uuid, uuid) FROM PUBLIC;
