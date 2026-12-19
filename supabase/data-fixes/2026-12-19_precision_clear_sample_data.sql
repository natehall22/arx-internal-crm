-- Precision Maintenance: clear the sample data before they start entering live data.
--
-- WHY (Nathan, 2026-12-19: "delete the Precision sample data"). On the 12/17 call Precision was told every record in their account was
-- sample data that would be cleared before live use. Org 9e824301-03b7-4776-98bf-1709a505acdb ONLY; every function refuses any row of
-- another company. ARX and the demo company are never read for writing.
--
-- WHAT IS REMOVED (the plan is computed, never typed by hand):
--   1. The 12/17 sample run: every live row in release_backups.precision_sample_rows (customers, leads, deals, quotes, contracts, jobs,
--      plans, visits, invoices, payments, cost lines, knocks, crews, mowing templates ...).
--   2. The 12/17 sample crew hours: every live row in release_backups.precision_sample_hours_rows (time_entries).
--   3. Test records made from Nathan's test login ("tester mgee") or with obviously fake names: "Testing Tester" (5 jobs + projects,
--      Cherry Oaks test lots, Lawn Mowing plan), "Testing Builder" (customer, lead, deal), Stephanie Rowe (sample
--      example.com customer made from a sample lead on 12/17), the blank 12/17 canvass lead + its knock. List: precision_clear_test_seeds().
--   4. Rows the app made on top of those (threads, notes, visits, history, notifications, reminders ...): found by walking every
--      foreign key from the rows above (a cascade child, or a child in release_backups.precision_sample_derived_tables()).
-- WHAT IS NEVER DELETED:
--   * users: the 6 sample people are switched off (active = false; their auth rows stay banned). No user row is deleted.
--   * contracts: sample / test contracts are VOIDED (status 'voided', row and PDF kept), never deleted.
--   * quote approvals (a permanent record; the table refuses deletes): a quote an approval points at is KEPT (pinned), and so is
--     anything that quote cannot lose. Listed as 'kept (pinned)'.
--   * a sample crew / plan template that a kept record still uses is switched off instead of deleted.
--   * core records (customers, leads, deals, quotes, jobs, projects, properties, plans, price lists/items, custom fields, partners) are
--     deleted ONLY when they are on list 1-3. A kept core row that pointed at a deleted row only has that link cleared (SET NULL),
--     backed up as 'nulled' and restored by undo.
--   * Kept (owner 2026-12-19): D.R. Horton / Golden / Pafford and their lots and job 26-0112, every price list and item (Evan's
--     calculator rates), the Bronze / Silver / Gold packages, the 6 custom fields, settings. The Testing Tester and Debbie Wharton
--     quotes + their deal + customer stay because each quote carries an undeletable quote approval (see precision_clear_test_seeds).
--   * Also removed (owner 2026-12-19): Evan's ten 11/17 leads, Wayne Baker (customer, deal, property), Debbie Wharton's job 26-0001,
--     project, property, work orders (her contract is voided), the "Precision / Tester Testing" test crew.
--
-- DEPENDS ON (already in the database): release_backups.precision_sample_rows / precision_sample_derived_tables() /
--   precision_sample_person_owner() from 2026-12-17_precision_sample_data.sql (branch data/precision-samples) and
--   release_backups.precision_sample_hours_rows from 2026-12-17_precision_sample_hours.sql (branch data/precision-sample-hours).
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to any company table):
--   1. Running the whole file (re)creates a backup table and functions in the private schema release_backups.
--   2. Preview (read-only):  SELECT * FROM release_backups.precision_clear_sample_data('preview');
--        The last line is the plan fingerprint. Apply refuses unless it is given the same fingerprint (the plan must not have moved).
--   3. Apply (one transaction, advisory lock):
--        SELECT * FROM release_backups.precision_clear_sample_data('apply', '<fingerprint from preview>');
--   4. Undo preview:         SELECT * FROM release_backups.undo_precision_clear_sample_data('preview');
--   5. Undo (one transaction, advisory lock): SELECT * FROM release_backups.undo_precision_clear_sample_data('apply');
-- Backup + undo: every touched row is stored IN FULL (jsonb) before the change, with the applied value for updated rows.
--   Undo re-inserts deleted rows (parent first, the table's own user triggers off during the insert so no side rows are made), restores
--   cleared links / voided contracts / switched-off people only where the row still equals the applied value (an edited row is kept and
--   listed), and puts the old sample ledgers back as they were (so undo_precision_samples / undo_precision_sample_hours work again).
-- After apply the old ledgers show nothing live, so undo_precision_samples('apply') and undo_precision_sample_hours('apply') answer
-- "nothing to undo": this file is the one live path. undo_precision_builder_fix parts 2-3 only edited sample rows; do not run them after
-- this apply (they would find no rows).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.precision_clear_rows (
  run_id      uuid        NOT NULL,
  seq         int         NOT NULL,
  tbl         text        NOT NULL,           -- public table name, or 'ledger:<table>' for the old sample ledgers
  pk          jsonb       NOT NULL,           -- primary key columns of the row
  org_id      uuid        NULL,
  action      text        NOT NULL CHECK (action IN ('delete', 'void', 'deactivate', 'nulled', 'ledger')),
  reason      text        NULL,
  prev        jsonb       NOT NULL,           -- the full row before
  applied     jsonb       NULL,               -- the full row after (void / deactivate / nulled / ledger)
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  undo_note   text        NULL,
  PRIMARY KEY (run_id, seq),
  UNIQUE (run_id, tbl, pk)
);

CREATE OR REPLACE FUNCTION release_backups.pc_org() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT '9e824301-03b7-4776-98bf-1709a505acdb'::uuid
$$;

-- Core records: deleted only when they are a seed (lists 1-3). Reached any other way they are kept.
CREATE OR REPLACE FUNCTION release_backups.pc_core_tables() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['orgs','users','customers','leads','opportunities','proposals','order_form_contracts','quote_approvals','production_jobs',
               'projects','properties','service_plans','service_plan_templates','sub_contractors','custom_field_definitions','pricebooks',
               'pricebook_items','referral_partners','signing_envelopes','signing_events','comp_plans','org_trades']
$$;

-- Sample setup rows that are switched off (not deleted) when a kept record still uses them.
CREATE OR REPLACE FUNCTION release_backups.pc_keepable() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['sub_contractors','service_plan_templates']
$$;

-- List 3: test records (Nathan's test login / fake names). Checked 2026-12-19 against the live data.
CREATE OR REPLACE FUNCTION release_backups.precision_clear_test_seeds()
RETURNS TABLE (tbl text, id uuid, why text) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('customers',            'bf452cb6-3e76-4129-9434-135eba1d7916'::uuid, 'test: Testing Builder'),
    ('customers',            '1f25a7c2-9ab1-4f85-b407-f604e2cf90a6'::uuid, 'sample: Stephanie Rowe (example.com, made from a sample lead 12/17)'),
    ('leads',                '4efdd24d-5554-4d5a-89d9-48389059ce55'::uuid, 'test: Testing Builder lead'),
    ('leads',                'c95d8218-7c6d-4c69-839f-aef95e0bdb8f'::uuid, 'test: blank canvass lead from the 12/17 demo (test login)'),
    ('canvass_knocks',       '36577256-2e59-4154-a2ae-1d47a77ea2cf'::uuid, 'test: 12/17 demo knock (test login)'),
    ('opportunities',        '3def8fe0-676f-44de-b1c6-7ec58a5cce30'::uuid, 'test: Testing Builder deal'),
    ('opportunities',        '1b14195b-5379-4854-a2b7-a48349c435f2'::uuid, 'sample: Stephanie Rowe deal'),
    ('order_form_contracts', '13594ad5-7373-42cf-8fb3-5d645299f56a'::uuid, 'test: Testing Tester contract (voided, kept)'),
    ('production_jobs',      'cc2ae175-51a8-4a88-a8b5-d1fe5be2d12f'::uuid, 'test: Testing Tester job 26-0002'),
    ('production_jobs',      '27e4d02f-52b5-487f-98b8-650b400b20f1'::uuid, 'test: Testing Tester job 26-0003 (Cherry Oaks lot 1)'),
    ('production_jobs',      '231ab0ab-9f98-40b3-94c6-d8408b74eaa7'::uuid, 'test: Testing Tester job 26-0004 (Cherry Oaks lot 2)'),
    ('production_jobs',      '33d162d1-79ab-4338-a470-97ed27062378'::uuid, 'test: Testing Tester job 26-0005 (Cherry Oaks lot 3)'),
    ('production_jobs',      '5c9b5043-82a4-4229-9b7f-1bd4b7ff6e24'::uuid, 'test: Testing Tester job 26-0006 (Cherry Oaks lot 4)'),
    ('projects',             'c492a444-de94-4cf4-8963-bcbeeeeb4f7b'::uuid, 'test: project of 26-0002'),
    ('projects',             '7c414051-a352-4c84-8745-d8003bfd82c4'::uuid, 'test: project of 26-0003'),
    ('projects',             '0062a572-46b2-4002-bfea-45c8cf0a471e'::uuid, 'test: project of 26-0004'),
    ('projects',             '0eb69eff-e57c-41e2-a07a-363a7a7b865d'::uuid, 'test: project of 26-0005'),
    ('projects',             'd59a3457-396b-4f23-a41c-369d468d6000'::uuid, 'test: project of 26-0006'),
    ('properties',           '50a01a0f-37ff-4b7f-89db-9fec1f70ee60'::uuid, 'test: Testing Tester property'),
    ('properties',           '4cd45de3-3e57-47d1-8188-bd3305101930'::uuid, 'test: Cherry Oaks lot 1'),
    ('properties',           '0e444d18-df0c-4757-a365-280cc73ef203'::uuid, 'test: Cherry Oaks lot 2'),
    ('properties',           '5753375d-3101-4ca3-b56b-9660f59dcd30'::uuid, 'test: Cherry Oaks lot 3'),
    ('properties',           '4abbd88c-01fb-4812-a72a-ed0a8a7536b6'::uuid, 'test: Cherry Oaks lot 4'),
    ('properties',           'a9cd497c-dfdb-4104-bfe6-d05cf44377f0'::uuid, 'test: Testing Builder property'),
    ('properties',           '9b15d546-c9c2-49d3-981a-ad3c73eb6793'::uuid, 'sample: Stephanie Rowe property'),
    ('service_plans',        '9a1c18c2-201a-4af8-bc66-6258293050ac'::uuid, 'test: Testing Tester Lawn Mowing plan (ended)'),
    ('sub_contractors',      '96cfd5ab-4cd3-475f-85ee-b0785a38c0ef'::uuid, 'test: "Precision / Tester Testing" crew (test login)'),
    -- owner decision 2026-12-19: Evan's 11/17 leads are sample too
    ('leads',                '8ce72498-fa55-40ab-8883-0221d3ab5c52'::uuid, 'owner 12/19: Evan 11/17 lead Jessica Wiggins'),
    ('leads',                '5160fc1a-5cf8-4985-924c-168916ac7561'::uuid, 'owner 12/19: Evan 11/17 lead Wayne Baker'),
    ('leads',                'ed66f632-4f12-491a-94c4-421af6ced12b'::uuid, 'owner 12/19: Evan 11/17 lead Victor Patel'),
    ('leads',                'adeffda3-ae8a-4ac1-aa8d-db19d1db2540'::uuid, 'owner 12/19: Evan 11/17 lead St.Joe Summercamp'),
    ('leads',                '181ece4f-884e-4db6-aa93-53bf88087f65'::uuid, 'owner 12/19: Evan 11/17 lead Octavio Rios'),
    ('leads',                '107aeb4e-5e50-418d-9f5c-09db10e60e45'::uuid, 'owner 12/19: Evan 11/17 lead JD Mccormick'),
    ('leads',                '8df9c059-a2c5-427f-9389-4c3215810ff5'::uuid, 'owner 12/19: Evan 11/17 lead Yolany Martinez'),
    ('leads',                '4454b00b-6687-45bc-9690-5a8c8c6d49c9'::uuid, 'owner 12/19: Evan 11/17 lead Darius Williams'),
    ('leads',                '2f620eac-982b-4144-a5e2-2f427b3835a4'::uuid, 'owner 12/19: Evan 11/17 lead Michael Leach'),
    ('leads',                'a8814fe5-b8e8-4a46-9b31-404b95e9e856'::uuid, 'owner 12/19: Evan 11/17 lead Debbie Wharton'),
    ('customers',            '6077996b-85a7-40c2-9a32-356b470ebb3b'::uuid, 'owner 12/19: Wayne Baker customer'),
    ('opportunities',        'b5c055b9-0bb3-427f-bf8f-e3bd7b01e1d3'::uuid, 'owner 12/19: Wayne Baker deal'),
    ('properties',           '5e733cfa-0a17-4ad5-84ad-929eb2e5fe6d'::uuid, 'owner 12/19: Wayne Baker property'),
    ('order_form_contracts', '50fc9d7b-1acd-44c7-be55-705d8324bff1'::uuid, 'owner 12/19: Debbie Wharton contract (voided, PDF kept)'),
    ('production_jobs',      'eec25751-0fac-4cdd-8415-51ccc46783ca'::uuid, 'owner 12/19: Debbie Wharton job 26-0001'),
    ('projects',             '427c97e3-1c25-4242-b777-4e562108e9e2'::uuid, 'owner 12/19: project of 26-0001'),
    ('properties',           'debfa9c8-e2e3-4d66-a4de-33899067d811'::uuid, 'owner 12/19: Debbie Wharton property')
    -- NOT seeded on purpose (kept so nothing dangles): the Testing Tester and Debbie Wharton quotes (121a1c4d, 3dcd9294) each carry a
    -- quote approval, which the database refuses to delete; the quote, its deal (838572a6, 0a17cbaa) and customer (5f0e0a08, 77d45261)
    -- stay. proposals.opportunity_id has no foreign key, so deleting the deal would leave the quote pointing at nothing.
$$;

CREATE OR REPLACE FUNCTION release_backups.pc_pk_cols(p_tbl text) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT array_agg(a.attname::text ORDER BY k.ord)
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
   WHERE i.indrelid = format('public.%I', p_tbl)::regclass AND i.indisprimary
$$;

-- jsonb_build_object('<pk col>', x."<pk col>", ...) for a table, or NULL when it has no primary key.
CREATE OR REPLACE FUNCTION release_backups.pc_pk_expr(p_tbl text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT 'jsonb_build_object(' || string_agg(format('%L, x.%I', c, c), ', ') || ')'
    FROM unnest(release_backups.pc_pk_cols(p_tbl)) c
$$;

CREATE OR REPLACE FUNCTION release_backups.pc_col_type(p_tbl text, p_col text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
   WHERE a.attrelid = format('public.%I', p_tbl)::regclass AND a.attname = p_col AND NOT a.attisdropped
$$;

-- WHERE clause matching rows of p_tbl by the primary keys in $1 (jsonb[]).
CREATE OR REPLACE FUNCTION release_backups.pc_pk_match(p_tbl text) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v_cols text[] := release_backups.pc_pk_cols(p_tbl);
BEGIN
  IF array_length(v_cols, 1) = 1 THEN
    RETURN format('x.%I = ANY (ARRAY(SELECT (e->>%L)::%s FROM unnest($1) e))', v_cols[1], v_cols[1], release_backups.pc_col_type(p_tbl, v_cols[1]));
  END IF;
  RETURN format('%s = ANY ($1)', release_backups.pc_pk_expr(p_tbl));
END $$;

-- Add rows of p_tbl whose p_col is in p_vals to the plan. A 'nulled' row is upgraded to 'delete'; nothing else is overwritten.
CREATE OR REPLACE FUNCTION release_backups.pc_add(p_tbl text, p_col text, p_vals text[], p_action text, p_reason text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_n bigint; v_expr text := release_backups.pc_pk_expr(p_tbl);
BEGIN
  IF v_expr IS NULL THEN
    INSERT INTO pg_temp._pc_problems VALUES (format('table %s has no primary key (needed to back up its rows)', p_tbl)) ON CONFLICT DO NOTHING;
    RETURN 0;
  END IF;
  EXECUTE format(
    'INSERT INTO pg_temp._pc (tbl, pk, action, reason, row)
     SELECT %L, %s, %L, %L, to_jsonb(x) FROM public.%I x WHERE x.%I = ANY ($1::%s[])
     ON CONFLICT (tbl, pk) DO UPDATE SET action = EXCLUDED.action, reason = EXCLUDED.reason
       WHERE (pg_temp._pc.action = ''nulled'' AND EXCLUDED.action = ''delete'') OR (pg_temp._pc.action = ''keep'' AND EXCLUDED.action = ''nulled'')',
    p_tbl, v_expr, p_action, p_reason, p_tbl, p_col, release_backups.pc_col_type(p_tbl, p_col))
  USING p_vals;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Builds the plan in temp tables _pc (rows), _pin (rows that must stay) and _pc_problems. Writes nothing else.
CREATE OR REPLACE FUNCTION release_backups.pc_build() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := release_backups.pc_org();
  v_outer int; v_inner int; v_new bigint; v_pins_before bigint; v_n bigint;
  s record; fk record; v_vals text[]; v_expr text; v_owner text; v_pcol text;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _pc (tbl text, pk jsonb, action text, reason text, row jsonb, PRIMARY KEY (tbl, pk)) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _pin (tbl text, pk jsonb, why text, PRIMARY KEY (tbl, pk)) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _pc_problems (problem text PRIMARY KEY) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _cls (pk jsonb, ref text, verdict text) ON COMMIT DROP;
  -- pin candidates: decided only once the walk has settled (the child may still turn out to be deleted itself)
  CREATE TEMP TABLE IF NOT EXISTS _pinc (ptbl text, ppk jsonb, ctbl text, cpk jsonb, why text) ON COMMIT DROP;
  TRUNCATE _pin; TRUNCATE _pc_problems;

  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = v_org AND o.name = 'Precision Maintenance' AND o.is_demo IS NOT TRUE AND o.original_brand IS NOT TRUE) THEN
    INSERT INTO _pc_problems VALUES ('company is not the real Precision Maintenance org (or is flagged demo / original brand)');
  END IF;

  FOR v_outer IN 1..10 LOOP
    TRUNCATE _pc; TRUNCATE _pinc;
    -- seeds: void and deactivate first so a walk never turns them into deletes
    FOR s IN SELECT m.tbl, m.key_col, array_agg(m.row_id::text) AS ids FROM release_backups.precision_sample_rows m
              WHERE m.undone_at IS NULL AND m.tbl IN ('order_form_contracts', 'users') GROUP BY 1, 2 LOOP
      PERFORM release_backups.pc_add(s.tbl, s.key_col, s.ids, CASE s.tbl WHEN 'users' THEN 'deactivate' ELSE 'void' END, 'sample run (12/17)');
    END LOOP;
    PERFORM release_backups.pc_add('order_form_contracts', 'id', ARRAY(SELECT t.id::text FROM release_backups.precision_clear_test_seeds() t WHERE t.tbl = 'order_form_contracts'), 'void', 'test record');
    FOR s IN SELECT m.tbl, m.key_col, array_agg(m.row_id::text) AS ids FROM release_backups.precision_sample_rows m
              WHERE m.undone_at IS NULL AND m.tbl NOT IN ('order_form_contracts', 'users', 'auth.users', 'custom_field_definitions') GROUP BY 1, 2 LOOP
      PERFORM release_backups.pc_add(s.tbl, s.key_col, s.ids, 'delete', 'sample run (12/17)');
    END LOOP;
    PERFORM release_backups.pc_add('time_entries', 'id', ARRAY(SELECT h.row_id::text FROM release_backups.precision_sample_hours_rows h WHERE h.undone_at IS NULL), 'delete', 'sample hours (12/17)');
    FOR s IN SELECT t.tbl, array_agg(t.id::text) AS ids FROM release_backups.precision_clear_test_seeds() t WHERE t.tbl <> 'order_form_contracts' GROUP BY 1 LOOP
      PERFORM release_backups.pc_add(s.tbl, 'id', s.ids, 'delete', 'test record');
    END LOOP;
    -- pinned seeds stay: keepable setup is switched off, anything else is simply kept
    UPDATE _pc p SET action = CASE WHEN p.tbl = ANY (release_backups.pc_keepable()) THEN 'deactivate' ELSE 'keep' END,
                     reason = 'kept (pinned): ' || q.why
      FROM _pin q WHERE q.tbl = p.tbl AND q.pk = p.pk AND p.action = 'delete';
    SELECT count(*) INTO v_pins_before FROM _pin;

    FOR v_inner IN 1..40 LOOP
      v_new := 0;
      FOR fk IN
        SELECT cl.relname::text AS child, a.attname::text AS col, format_type(a.atttypid, a.atttypmod) AS typ,
               pc.relname::text AS parent, pa.attname::text AS pcol, c.confdeltype::text AS del
          FROM pg_constraint c
          JOIN pg_class cl ON cl.oid = c.conrelid AND cl.relnamespace = 'public'::regnamespace
          JOIN pg_class pc ON pc.oid = c.confrelid AND pc.relnamespace = 'public'::regnamespace
          -- the one key column that is not org_id (composite (org_id, x) keys are company-scoped single links)
          CROSS JOIN LATERAL (SELECT k.i FROM generate_subscripts(c.conkey, 1) k(i)
                               JOIN pg_attribute ax ON ax.attrelid = c.conrelid AND ax.attnum = c.conkey[k.i]
                              WHERE NOT (array_length(c.conkey, 1) > 1 AND ax.attname = 'org_id')) kk
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[kk.i]
          JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[kk.i]
         WHERE c.contype = 'f' AND pc.relname IN (SELECT DISTINCT p.tbl FROM _pc p WHERE p.action = 'delete')
      LOOP
        SELECT array_agg(DISTINCT p.row->>fk.pcol) INTO v_vals FROM _pc p WHERE p.tbl = fk.parent AND p.action = 'delete' AND p.row->>fk.pcol IS NOT NULL;
        CONTINUE WHEN v_vals IS NULL;
        v_expr := release_backups.pc_pk_expr(fk.child);
        IF v_expr IS NULL THEN
          EXECUTE format('SELECT count(*) FROM public.%I x WHERE x.%I = ANY ($1::%s[])', fk.child, fk.col, fk.typ) INTO v_n USING v_vals;
          IF v_n > 0 THEN INSERT INTO _pc_problems VALUES (format('%s rows of %s (no primary key) point at rows to delete via %s', v_n, fk.child, fk.col)) ON CONFLICT DO NOTHING; END IF;
          CONTINUE;
        END IF;
        v_owner := release_backups.precision_sample_person_owner(fk.child);
        TRUNCATE _cls;
        EXECUTE format($q$
          INSERT INTO pg_temp._cls (pk, ref, verdict)
          SELECT c.pk, c.ref,
                 CASE WHEN EXISTS (SELECT 1 FROM pg_temp._pc p WHERE p.tbl = %1$L AND p.pk = c.pk AND p.action = 'delete') THEN 'skip'
                      WHEN EXISTS (SELECT 1 FROM pg_temp._pin q WHERE q.tbl = %1$L AND q.pk = c.pk)
                        OR EXISTS (SELECT 1 FROM pg_temp._pc p WHERE p.tbl = %1$L AND p.pk = c.pk AND p.action IN ('void', 'keep', 'deactivate'))
                        OR %1$L = ANY (release_backups.pc_core_tables())
                        THEN CASE WHEN %2$L IN ('n', 'd') THEN 'nulled' ELSE 'pin' END
                      WHEN %3$L = ANY (release_backups.pc_keepable()) AND %2$L <> 'c' AND %4$L IS DISTINCT FROM %5$L THEN 'pin'
                      WHEN %2$L = 'c' OR %1$L = ANY (release_backups.precision_sample_derived_tables()) THEN 'delete'
                      WHEN %2$L IN ('n', 'd') THEN 'nulled'
                      ELSE 'pin' END
            FROM (SELECT %6$s AS pk, x.%5$I::text AS ref FROM public.%1$I x WHERE x.%5$I = ANY ($1::%7$s[])) c
        $q$, fk.child, fk.del, fk.parent, v_owner, fk.col, v_expr, fk.typ) USING v_vals;

        -- deletes and cleared links
        EXECUTE format($q$
          INSERT INTO pg_temp._pc (tbl, pk, action, reason, row)
          SELECT %1$L, %2$s, k.verdict,
                 CASE k.verdict WHEN 'delete' THEN 'derived via ' ELSE 'link cleared: ' END || %1$L || '.' || %3$L || ' -> ' || %4$L, to_jsonb(x)
            FROM public.%1$I x JOIN (SELECT DISTINCT ON (pk) pk, verdict FROM pg_temp._cls WHERE verdict IN ('delete', 'nulled') ORDER BY pk, verdict) k ON k.pk = %2$s
          ON CONFLICT (tbl, pk) DO UPDATE SET action = EXCLUDED.action, reason = EXCLUDED.reason
            WHERE (pg_temp._pc.action = 'nulled' AND EXCLUDED.action = 'delete') OR (pg_temp._pc.action = 'keep' AND EXCLUDED.action = 'nulled')
        $q$, fk.child, v_expr, fk.col, fk.parent);
        GET DIAGNOSTICS v_n = ROW_COUNT; v_new := v_new + v_n;
        -- the parents that must stay
        INSERT INTO _pinc (ptbl, ppk, ctbl, cpk, why)
        SELECT p.tbl, p.pk, fk.child, k.pk, 'used by ' || fk.child || '.' || fk.col || ' (on delete ' || fk.del || ')'
          FROM _pc p JOIN _cls k ON k.verdict = 'pin' AND k.ref = p.row->>fk.pcol
         WHERE p.tbl = fk.parent AND p.action = 'delete';
      END LOOP;
      -- area_measurements: its lead / deal / property links have no foreign key; a BEFORE DELETE trigger on leads, opportunities and
      -- properties (area_measurements_parent_deleted) deletes a measurement left with no link and no customer, else clears the link.
      -- Mirror it so those rows are backed up too.
      INSERT INTO _pc (tbl, pk, action, reason, row)
      SELECT 'area_measurements', jsonb_build_object('id', x.id),
             CASE WHEN x.customer_id IS NULL
                   AND (x.lead_id IS NULL OR EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'leads' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.lead_id)))
                   AND (x.opportunity_id IS NULL OR EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'opportunities' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.opportunity_id)))
                   AND (x.property_id IS NULL OR EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'properties' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.property_id)))
                  THEN 'delete' ELSE 'nulled' END,
             'derived via area_measurements trigger', to_jsonb(x)
        FROM public.area_measurements x
       WHERE x.org_id = v_org
         AND (EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'leads' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.lead_id))
           OR EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'opportunities' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.opportunity_id))
           OR EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = 'properties' AND p.action = 'delete' AND p.pk = jsonb_build_object('id', x.property_id)))
      ON CONFLICT (tbl, pk) DO UPDATE SET action = EXCLUDED.action, reason = EXCLUDED.reason
        WHERE (_pc.action = 'nulled' AND EXCLUDED.action = 'delete') OR (_pc.action = 'keep' AND EXCLUDED.action = 'nulled');
      GET DIAGNOSTICS v_n = ROW_COUNT; v_new := v_new + v_n;
      EXIT WHEN v_new = 0;
    END LOOP;
    INSERT INTO _pin (tbl, pk, why)
    SELECT DISTINCT ON (c.ptbl, c.ppk) c.ptbl, c.ppk, c.why || ' ' || c.cpk::text FROM _pinc c
     WHERE NOT EXISTS (SELECT 1 FROM _pc p WHERE p.tbl = c.ctbl AND p.pk = c.cpk AND p.action = 'delete')
     ORDER BY c.ptbl, c.ppk, c.why
    ON CONFLICT DO NOTHING;
    EXIT WHEN (SELECT count(*) FROM _pin) = v_pins_before;
    IF v_outer = 10 THEN INSERT INTO _pc_problems VALUES ('plan did not settle after 10 rounds of pins'); END IF;
  END LOOP;

  -- every row the plan touches must belong to Precision
  INSERT INTO _pc_problems
  SELECT format('%s row(s) of %s belong to another company', count(*), p.tbl) FROM _pc p
   WHERE p.row ? 'org_id' AND (p.row->>'org_id') IS DISTINCT FROM v_org::text GROUP BY p.tbl
  ON CONFLICT DO NOTHING;
  -- a table without org_id is checked through every company-scoped parent it points at (and must have one)
  FOR s IN SELECT DISTINCT p.tbl FROM _pc p WHERE NOT (p.row ? 'org_id') LOOP
    v_n := 0;
    FOR fk IN SELECT a.attname::text AS col, pc.relname::text AS parent, pa.attname::text AS pcol
                FROM pg_constraint c
                JOIN pg_class pc ON pc.oid = c.confrelid AND pc.relnamespace = 'public'::regnamespace
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
               WHERE c.contype = 'f' AND c.conrelid = format('public.%I', s.tbl)::regclass AND array_length(c.conkey, 1) = 1
                 AND EXISTS (SELECT 1 FROM pg_attribute o WHERE o.attrelid = c.confrelid AND o.attname = 'org_id' AND NOT o.attisdropped) LOOP
      v_n := v_n + 1;
      EXECUTE format('SELECT count(*) FROM pg_temp._pc p WHERE p.tbl = %L AND p.row->>%L IS NOT NULL
                        AND NOT EXISTS (SELECT 1 FROM public.%I y WHERE y.%I::text = p.row->>%L AND y.org_id = %L)',
                     s.tbl, fk.col, fk.parent, fk.pcol, fk.col, v_org) INTO v_new;
      IF v_new > 0 THEN
        INSERT INTO _pc_problems VALUES (format('%s row(s) of %s point (via %s) at a %s row of another company', v_new, s.tbl, fk.col, fk.parent)) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
    IF v_n = 0 THEN INSERT INTO _pc_problems VALUES (format('rows of %s have no org_id and no company-scoped parent to check', s.tbl)) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
END $$;

-- plpgsql (not sql): the temp table only exists while a plan is being built.
CREATE OR REPLACE FUNCTION release_backups.pc_fingerprint() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SELECT md5(coalesce(string_agg(p.tbl || '|' || p.pk::text || '|' || p.action, ',' ORDER BY p.tbl, p.pk::text), '')) || '-' || count(*)::text
    INTO v FROM pg_temp._pc p;
  RETURN v;
END $$;

-- preview | apply
CREATE OR REPLACE FUNCTION release_backups.precision_clear_sample_data(p_mode text DEFAULT 'preview', p_fingerprint text DEFAULT NULL)
RETURNS TABLE (section text, item text, n bigint, detail text) LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := release_backups.pc_org();
  v_run uuid := gen_random_uuid();
  v_fp text; v_pass int; v_progress boolean; v_left bigint; v_err text; v_n bigint;
  rec record;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN PERFORM pg_advisory_xact_lock(hashtext('release_backups.precision_clear_sample_data')); END IF;

  PERFORM release_backups.pc_build();
  IF EXISTS (SELECT 1 FROM release_backups.precision_clear_rows r WHERE r.undone_at IS NULL) THEN
    INSERT INTO pg_temp._pc_problems VALUES ('a clear run is already live (undo it first)') ON CONFLICT DO NOTHING;
  END IF;
  v_fp := release_backups.pc_fingerprint();

  IF p_mode = 'preview' THEN
    FOR rec IN SELECT q.problem FROM pg_temp._pc_problems q ORDER BY 1 LOOP
      section := 'GUARD FAILED'; item := rec.problem; n := NULL; detail := NULL; RETURN NEXT;
    END LOOP;
    FOR rec IN SELECT p.action, p.tbl, split_part(p.reason, ':', 1) AS why, count(*) AS c FROM pg_temp._pc p GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 LOOP
      section := rec.action; item := rec.tbl; n := rec.c; detail := rec.why; RETURN NEXT;
    END LOOP;
    FOR rec IN SELECT p.tbl, p.reason, count(*) AS c FROM pg_temp._pc p WHERE p.action = 'nulled' GROUP BY 1, 2 ORDER BY 1, 2 LOOP
      section := 'nulled detail'; item := rec.tbl; n := rec.c; detail := rec.reason; RETURN NEXT;
    END LOOP;
    FOR rec IN SELECT q.tbl, q.pk, q.why FROM pg_temp._pin q ORDER BY 1, 2::text LOOP
      section := 'kept (pinned)'; item := rec.tbl || ' ' || rec.pk::text; n := NULL; detail := rec.why; RETURN NEXT;
    END LOOP;
    section := 'fingerprint'; item := v_fp; n := (SELECT count(*) FROM pg_temp._pc); detail := 'pass this to apply'; RETURN NEXT;
    RETURN;
  END IF;

  -- ===== apply: one transaction; any failure rolls back everything =====
  IF EXISTS (SELECT 1 FROM pg_temp._pc_problems) THEN
    RAISE EXCEPTION 'refused: %', (SELECT string_agg(q.problem, ' | ') FROM pg_temp._pc_problems q);
  END IF;
  IF p_fingerprint IS DISTINCT FROM v_fp THEN
    RAISE EXCEPTION 'refused: plan fingerprint is % (given %); run preview again and check what changed', v_fp, coalesce(p_fingerprint, 'none');
  END IF;

  -- 1. full backups
  INSERT INTO release_backups.precision_clear_rows (run_id, seq, tbl, pk, org_id, action, reason, prev)
  SELECT v_run, row_number() OVER (ORDER BY p.tbl, p.pk::text), p.tbl, p.pk, (p.row->>'org_id')::uuid, p.action, p.reason, p.row
    FROM pg_temp._pc p WHERE p.action <> 'keep';
  INSERT INTO release_backups.precision_clear_rows (run_id, seq, tbl, pk, org_id, action, reason, prev)
  SELECT v_run, 1000000 + row_number() OVER (ORDER BY m.run_id, m.tbl, m.row_id), 'ledger:precision_sample_rows',
         jsonb_build_object('run_id', m.run_id, 'tbl', m.tbl, 'row_id', m.row_id), m.org_id, 'ledger', 'old sample ledger', to_jsonb(m)
    FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL;
  INSERT INTO release_backups.precision_clear_rows (run_id, seq, tbl, pk, org_id, action, reason, prev)
  SELECT v_run, 2000000 + row_number() OVER (ORDER BY h.run_id, h.row_id), 'ledger:precision_sample_hours_rows',
         jsonb_build_object('run_id', h.run_id, 'row_id', h.row_id), h.org_id, 'ledger', 'old sample hours ledger', to_jsonb(h)
    FROM release_backups.precision_sample_hours_rows h WHERE h.undone_at IS NULL;

  -- 2. void contracts, switch off people / crews / templates (conditional on the value we planned from)
  UPDATE public.order_form_contracts k SET status = 'voided'
   WHERE k.org_id = v_org AND k.status <> 'voided'
     AND k.id IN (SELECT (r.pk->>'id')::uuid FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run AND r.tbl = 'order_form_contracts' AND r.action = 'void');
  UPDATE public.users u SET active = false
   WHERE u.org_id = v_org AND u.id IN (SELECT (r.pk->>'id')::uuid FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run AND r.tbl = 'users' AND r.action = 'deactivate');
  UPDATE public.sub_contractors s SET active = false
   WHERE s.org_id = v_org AND s.id IN (SELECT (r.pk->>'id')::uuid FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run AND r.tbl = 'sub_contractors' AND r.action = 'deactivate');
  UPDATE public.service_plan_templates t SET active = false
   WHERE t.org_id = v_org AND t.id IN (SELECT (r.pk->>'id')::uuid FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run AND r.tbl = 'service_plan_templates' AND r.action = 'deactivate');

  -- 3. deletes, children first (a table whose rows are still referenced waits for the next pass)
  FOR v_pass IN 1..20 LOOP
    v_progress := false;
    FOR rec IN SELECT r.tbl, array_agg(r.pk) AS pks FROM release_backups.precision_clear_rows r
                WHERE r.run_id = v_run AND r.action = 'delete' AND r.undo_note IS DISTINCT FROM 'deleted'
                GROUP BY r.tbl ORDER BY bool_or(r.reason LIKE 'derived%') DESC, r.tbl LOOP
      BEGIN
        EXECUTE format('DELETE FROM public.%I x WHERE %s AND %s', rec.tbl,
                       CASE WHEN EXISTS (SELECT 1 FROM pg_attribute o WHERE o.attrelid = format('public.%I', rec.tbl)::regclass AND o.attname = 'org_id' AND NOT o.attisdropped)
                            THEN format('x.org_id = %L', v_org) ELSE 'true' END,
                       release_backups.pc_pk_match(rec.tbl)) USING rec.pks;
        UPDATE release_backups.precision_clear_rows r SET undo_note = 'deleted' WHERE r.run_id = v_run AND r.tbl = rec.tbl AND r.pk = ANY (rec.pks);
        v_progress := true;
      EXCEPTION WHEN OTHERS THEN  -- a parent waiting on a child still in a later table (FK, set-null check or same-org trigger): retry next pass; v_left below refuses anything left
        v_err := rec.tbl || ': ' || SQLERRM;
      END;
    END LOOP;
    SELECT count(*) INTO v_left FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run AND r.action = 'delete' AND r.undo_note IS DISTINCT FROM 'deleted';
    EXIT WHEN v_left = 0 OR NOT v_progress;
  END LOOP;
  IF v_left > 0 THEN RAISE EXCEPTION 'could not delete % row(s) (last error: %); everything rolled back', v_left, v_err; END IF;
  UPDATE release_backups.precision_clear_rows r SET undo_note = NULL WHERE r.run_id = v_run;

  -- 4. every planned delete is gone; every other row still exists -> record its applied value
  FOR rec IN SELECT r.tbl, r.action, array_agg(r.pk) AS pks, count(*) AS c FROM release_backups.precision_clear_rows r
              WHERE r.run_id = v_run AND r.action <> 'ledger' GROUP BY 1, 2 LOOP
    EXECUTE format('SELECT count(*) FROM public.%I x WHERE %s', rec.tbl, release_backups.pc_pk_match(rec.tbl)) INTO v_n USING rec.pks;
    IF rec.action = 'delete' AND v_n > 0 THEN RAISE EXCEPTION '% row(s) of % still exist after delete; rolled back', v_n, rec.tbl; END IF;
    IF rec.action <> 'delete' THEN
      IF v_n <> rec.c THEN RAISE EXCEPTION '% of % kept row(s) of % are gone (an unplanned delete); rolled back', rec.c - v_n, rec.c, rec.tbl; END IF;
      EXECUTE format('UPDATE release_backups.precision_clear_rows r SET applied = to_jsonb(x) FROM public.%I x
                       WHERE r.run_id = %L AND r.tbl = %L AND r.action = %L AND r.pk = %s',
                     rec.tbl, v_run, rec.tbl, rec.action, release_backups.pc_pk_expr(rec.tbl));
    END IF;
  END LOOP;

  -- 5. the old ledgers show nothing live any more (this file is now the one undo path)
  UPDATE release_backups.precision_sample_rows m SET undone_at = now(), note = coalesce(m.note || ' | ', '') || 'cleared by precision_clear_sample_data ' || v_run
   WHERE m.undone_at IS NULL;
  UPDATE release_backups.precision_sample_hours_rows h SET undone_at = now(), undo_note = 'cleared by precision_clear_sample_data ' || v_run
   WHERE h.undone_at IS NULL;
  UPDATE release_backups.precision_clear_rows r SET applied = to_jsonb(m)
    FROM release_backups.precision_sample_rows m
   WHERE r.run_id = v_run AND r.tbl = 'ledger:precision_sample_rows' AND m.run_id = (r.pk->>'run_id')::uuid AND m.tbl = r.pk->>'tbl' AND m.row_id = (r.pk->>'row_id')::uuid;
  UPDATE release_backups.precision_clear_rows r SET applied = to_jsonb(h)
    FROM release_backups.precision_sample_hours_rows h
   WHERE r.run_id = v_run AND r.tbl = 'ledger:precision_sample_hours_rows' AND h.run_id = (r.pk->>'run_id')::uuid AND h.row_id = (r.pk->>'row_id')::uuid;

  FOR rec IN SELECT r.action, r.tbl, count(*) AS c FROM release_backups.precision_clear_rows r WHERE r.run_id = v_run GROUP BY 1, 2 ORDER BY 1, 2 LOOP
    section := 'applied ' || rec.action; item := rec.tbl; n := rec.c; detail := v_run::text; RETURN NEXT;
  END LOOP;
END $$;

-- preview | apply
CREATE OR REPLACE FUNCTION release_backups.undo_precision_clear_sample_data(p_mode text DEFAULT 'preview')
RETURNS TABLE (section text, item text, n bigint, detail text) LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := release_backups.pc_org();
  v_run uuid; v_pass int; v_progress boolean; v_left bigint; v_err text; v_cols text; v_diff jsonb; v_cur jsonb; v_k text;
  rec record; r record;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN PERFORM pg_advisory_xact_lock(hashtext('release_backups.precision_clear_sample_data')); END IF;
  SELECT DISTINCT r0.run_id INTO v_run FROM release_backups.precision_clear_rows r0 WHERE r0.undone_at IS NULL;
  IF v_run IS NULL THEN section := 'nothing to undo'; item := 'no live clear run'; n := 0; detail := NULL; RETURN NEXT; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = v_run AND r0.org_id IS DISTINCT FROM v_org AND r0.action <> 'ledger') THEN
    RAISE EXCEPTION 'refused: the run holds a row of another company';
  END IF;

  IF p_mode = 'preview' THEN
    FOR rec IN SELECT r0.action, r0.tbl, count(*) AS c FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = v_run GROUP BY 1, 2 ORDER BY 1, 2 LOOP
      section := CASE rec.action WHEN 'delete' THEN 'would re-insert' WHEN 'ledger' THEN 'would restore ledger' ELSE 'would restore (' || rec.action || ')' END;
      item := rec.tbl; n := rec.c; detail := v_run::text; RETURN NEXT;
    END LOOP;
    FOR rec IN SELECT DISTINCT r0.tbl, t.tgname FROM release_backups.precision_clear_rows r0
                 JOIN pg_trigger t ON t.tgrelid = format('public.%I', r0.tbl)::regclass AND NOT t.tgisinternal
                WHERE r0.run_id = v_run AND r0.action = 'delete' ORDER BY 1, 2 LOOP
      section := 'user trigger switched off during re-insert'; item := rec.tbl; n := NULL; detail := rec.tgname; RETURN NEXT;
    END LOOP;
    RETURN;
  END IF;

  -- 1. re-insert deleted rows, parents first (passes), with the table's own user triggers off (no side rows, original values kept)
  FOR v_pass IN 1..20 LOOP
    v_progress := false;
    FOR rec IN SELECT r0.tbl, array_agg(r0.seq) AS seqs FROM release_backups.precision_clear_rows r0
                WHERE r0.run_id = v_run AND r0.action = 'delete' AND r0.undone_at IS NULL GROUP BY 1 ORDER BY 1 LOOP
      SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) INTO v_cols FROM pg_attribute a
       WHERE a.attrelid = format('public.%I', rec.tbl)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity <> 'a';
      BEGIN
        EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', rec.tbl);
        EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM (SELECT (jsonb_populate_record(NULL::public.%1$I, r0.prev)).* FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = $1 AND r0.seq = ANY ($2)) s',
                       rec.tbl, v_cols) USING v_run, rec.seqs;
        EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', rec.tbl);
        UPDATE release_backups.precision_clear_rows r0 SET undone_at = now(), undo_note = 're-inserted' WHERE r0.run_id = v_run AND r0.seq = ANY (rec.seqs);
        v_progress := true;
      EXCEPTION WHEN foreign_key_violation THEN
        v_err := rec.tbl || ': ' || SQLERRM;   -- the subtransaction rolled back the insert and the trigger switch
      END;
    END LOOP;
    SELECT count(*) INTO v_left FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = v_run AND r0.action = 'delete' AND r0.undone_at IS NULL;
    EXIT WHEN v_left = 0 OR NOT v_progress;
  END LOOP;
  IF v_left > 0 THEN RAISE EXCEPTION 'could not re-insert % row(s) (last error: %); everything rolled back', v_left, v_err; END IF;

  -- 2. cleared links, voided contracts, switched-off rows: put back each changed column only while it still holds the applied value
  FOR r IN SELECT * FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = v_run AND r0.action IN ('nulled', 'void', 'deactivate') AND r0.undone_at IS NULL LOOP
    EXECUTE format('SELECT to_jsonb(x) FROM public.%I x WHERE %s = $1', r.tbl, release_backups.pc_pk_expr(r.tbl)) INTO v_cur USING r.pk;
    IF v_cur IS NULL THEN
      UPDATE release_backups.precision_clear_rows r0 SET undone_at = now(), undo_note = 'row no longer exists - nothing restored' WHERE r0.run_id = v_run AND r0.seq = r.seq;
      CONTINUE;
    END IF;
    v_diff := '{}'::jsonb;
    FOR v_k IN SELECT jsonb_object_keys(r.prev) LOOP
      CONTINUE WHEN v_k IN ('updated_at');
      IF (r.prev->v_k) IS DISTINCT FROM (r.applied->v_k) THEN
        IF (v_cur->v_k) IS NOT DISTINCT FROM (r.applied->v_k) THEN
          v_diff := v_diff || jsonb_build_object(v_k, r.prev->v_k);
        ELSE
          section := 'kept (edited since)'; item := r.tbl || ' ' || r.pk::text; n := NULL; detail := v_k; RETURN NEXT;
        END IF;
      END IF;
    END LOOP;
    IF v_diff <> '{}'::jsonb THEN
      SELECT string_agg(format('%I', k), ', ') INTO v_cols FROM jsonb_object_keys(v_diff) k;
      EXECUTE format('UPDATE public.%1$I x SET (%2$s) = (SELECT %2$s FROM jsonb_populate_record(x, $2) s) WHERE %3$s = $1',
                     r.tbl, v_cols, release_backups.pc_pk_expr(r.tbl)) USING r.pk, v_diff;
    END IF;
    UPDATE release_backups.precision_clear_rows r0 SET undone_at = now(), undo_note = 'restored ' || coalesce((SELECT string_agg(k, ',') FROM jsonb_object_keys(v_diff) k), 'nothing')
     WHERE r0.run_id = v_run AND r0.seq = r.seq;
  END LOOP;

  -- 3. old ledgers back as they were
  UPDATE release_backups.precision_sample_rows m SET undone_at = (r0.prev->>'undone_at')::timestamptz, note = r0.prev->>'note'
    FROM release_backups.precision_clear_rows r0
   WHERE r0.run_id = v_run AND r0.tbl = 'ledger:precision_sample_rows' AND r0.undone_at IS NULL
     AND m.run_id = (r0.pk->>'run_id')::uuid AND m.tbl = r0.pk->>'tbl' AND m.row_id = (r0.pk->>'row_id')::uuid;
  UPDATE release_backups.precision_sample_hours_rows h SET undone_at = (r0.prev->>'undone_at')::timestamptz, undo_note = r0.prev->>'undo_note'
    FROM release_backups.precision_clear_rows r0
   WHERE r0.run_id = v_run AND r0.tbl = 'ledger:precision_sample_hours_rows' AND r0.undone_at IS NULL
     AND h.run_id = (r0.pk->>'run_id')::uuid AND h.row_id = (r0.pk->>'row_id')::uuid;
  UPDATE release_backups.precision_clear_rows r0 SET undone_at = now(), undo_note = 'ledger restored' WHERE r0.run_id = v_run AND r0.action = 'ledger' AND r0.undone_at IS NULL;

  FOR rec IN SELECT r0.action, r0.tbl, r0.undo_note, count(*) AS c FROM release_backups.precision_clear_rows r0 WHERE r0.run_id = v_run GROUP BY 1, 2, 3 ORDER BY 1, 2 LOOP
    section := 'undone ' || rec.action; item := rec.tbl; n := rec.c; detail := rec.undo_note; RETURN NEXT;
  END LOOP;
END $$;
