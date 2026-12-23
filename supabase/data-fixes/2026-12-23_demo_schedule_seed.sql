-- Demo company: schedule board test data (crews, customers, builder lots, 25 jobs with one crew trade each).
--
-- WHY (Nathan, 2026-12-23): exercise the drag-and-drop Schedule (Week, Day, Month, the Not assigned tray, crews, holidays,
-- Best-crew hints, Send schedule), and later the Map view and Dashboard charts, on realistic lawn / cleaning / site-work data with
-- short AND very long names (layout bugs). Approved for the DEMO company only.
--
-- WHAT IT DOES (org c57e5e60-a9c7-43c2-96e5-c8dc277a7387 "Precision Maintenance (Demo)" only; the function refuses any other id,
-- and refuses unless that org is flagged orgs.is_demo and is NOT the original company):
--   5 crews (sub_contractors, NO crew_members and NO user link, so no person gets a push / bell / crew-lead alert for them),
--   one of them with no email (the "Send schedule" can't-reach list); 17 customers (3 builders, 14 homeowners, obviously fake names,
--   (850) 555-01xx phones, @demo.example.com emails = the demo mail drop); 25 properties (Tallahassee / Crawfordville / Panacea area,
--   lat/lng for the Map; builder lots carry community + lot = the board's "development · Lot N"); 25 projects; 25 production_jobs;
--   25 install work orders (one trade each, trade_source 'auto' so ensureJobTrades adds nothing).
--   Weeks of Mon 2026-12-21, 12-28 and 2027-01-04:
--     done x2 (Mon 12/21), in progress 2-day (Tue-Wed 12/22-23), Hernandez over capacity Wed 12/23 (1 + 1 + ½ day),
--     Christmas Fri 12/25 (holiday prompt), Sat 12/26 (weekend), 2-day installs x3 + one 1½-day, "Needs crew" (a day, no crew) x3,
--     Not assigned tray (no day) x5 incl. one waiting 10 days, long builder / lot / customer / crew names.
--   Derived job fields follow deriveJobSchedule (lib/job-trades.ts): scheduled_date = earliest crewed day (or the crewless day),
--   install_days = calendar span (1 or 2), assigned_sub_id = that crew. No salesperson (keeps the seed out of pay / commission).
--
-- NO OUTWARD SIDE EFFECTS: rows are written directly, not through the app writers, so notifyScheduleChange, the calendar batch,
-- crew-lead alerts and Send schedule never run. Table triggers on these tables only fill numbers / properties (checked
-- 2026-12-23: job + WO numbering, property fill, partner-owner role = 'no_partner' for a project with no opportunity, referrals =
-- no match). The demo org has no Google / Outlook tokens and no install scheduling account, demo mail goes to the log only
-- (lib/demo-org.ts), and the auto-roll switch is not set (off). Later board moves by a person go through the normal writers; those
-- are demo-safe for the same reasons (demo = calendar sendUpdates 'none', mail logged, new crews have no members to push).
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to any company table):
--   1. Running the whole file (re)creates the functions + the ledger table in the private schema `release_backups`.
--   2. Preview (writes everything inside a sub-transaction, counts it, then rolls it back):
--        SELECT * FROM release_backups.demo_schedule_seed('c57e5e60-a9c7-43c2-96e5-c8dc277a7387', 'preview');
--   3. Apply (one transaction):
--        SELECT * FROM release_backups.demo_schedule_seed('c57e5e60-a9c7-43c2-96e5-c8dc277a7387', 'apply');
--   4. Undo preview / apply:
--        SELECT * FROM release_backups.undo_demo_schedule_seed('c57e5e60-a9c7-43c2-96e5-c8dc277a7387', 'preview');
--        SELECT * FROM release_backups.undo_demo_schedule_seed('c57e5e60-a9c7-43c2-96e5-c8dc277a7387', 'apply');
-- UNDO deletes exactly the rows this seed inserted (ids in release_backups.demo_schedule_seed_rows), whatever the board did to
-- them since. Rows the APP wrote later that point at them: history / log rows (move log, job changes, job notes, WO status
-- history, auto partner role) are backed up into the ledger and deleted with them; ANY other row that references a seeded row
-- (e.g. an older demo job moved onto a seeded crew, an invoice, time entries) makes undo REFUSE and list it, so nothing outside
-- the seed is deleted or nulled. Not reverted: the demo org's work-order number counter (numbers are never reused).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;

CREATE TABLE IF NOT EXISTS release_backups.demo_schedule_seed_rows (
  run_id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tbl text NOT NULL,
  id text,
  action text NOT NULL CHECK (action IN ('insert', 'dependent_delete')),
  row_data jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);
REVOKE ALL ON release_backups.demo_schedule_seed_rows FROM PUBLIC;

-- The writer. Called only by demo_schedule_seed (preview rolls it back). Returns per-table insert counts.
CREATE OR REPLACE FUNCTION release_backups._demo_schedule_seed_write(p_org uuid, p_run uuid)
RETURNS TABLE(tbl text, n bigint)
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $fn$
DECLARE
  v_base date := date '2026-12-21';  -- Monday of the current week; fixed so Christmas (Fri 12/25) is in the data
  v_owner uuid;
  v_bad bigint;
BEGIN
  SELECT u.id INTO v_owner FROM public.users u WHERE u.org_id = p_org AND u.role IN ('owner', 'admin') AND u.active ORDER BY u.created_at LIMIT 1;
  IF v_owner IS NULL THEN RAISE EXCEPTION 'refused: no active owner/admin in the demo company'; END IF;

  DROP TABLE IF EXISTS _ds_crew, _ds_cust, _ds_job;
  CREATE TEMP TABLE _ds_crew (k text PRIMARY KEY, id uuid DEFAULT gen_random_uuid(), name text, contact text, phone text, email text, services text[]) ON COMMIT DROP;
  CREATE TEMP TABLE _ds_cust (k text PRIMARY KEY, id uuid DEFAULT gen_random_uuid(), name text, phone text, email text) ON COMMIT DROP;
  CREATE TEMP TABLE _ds_job (
    k text PRIMARY KEY, cust text, trade text, job_status text, wo_status text, day_off int, days numeric, crew text,
    amount numeric, sale_ago int, addr text, city text, zip text, lat numeric, lng numeric, community text, lot text,
    prop_id uuid DEFAULT gen_random_uuid(), proj_id uuid DEFAULT gen_random_uuid(), job_id uuid DEFAULT gen_random_uuid(), wo_id uuid DEFAULT gen_random_uuid()
  ) ON COMMIT DROP;

  INSERT INTO _ds_crew (k, name, contact, phone, email, services) VALUES
    ('hern',   'Hernandez Lawn Crew',                                                    'Rafael Hernandez (demo)', '(850) 555-0131', 'hernandez.crew@demo.example.com', ARRAY['Lawn care', 'Clean-up']),
    ('site',   'Site Crew A — Tractor / Land Work (Grading, Pads, Culverts & Final Dress)', 'Wade Tractorson (demo)',  '(850) 555-0132', 'site.crew.a@demo.example.com',    ARRAY['Tractor / land work']),
    ('wash',   'Soft Wash Team',                                                         'Shay Rinsewell (demo)',   '(850) 555-0133', 'softwash@demo.example.com',       ARRAY['Soft wash / pressure washing']),
    ('inter',  'Interior Cleaning Crew 2',                                               'Pat Dustmore (demo)',     '(850) 555-0134', 'interior2@demo.example.com',      ARRAY['Clean-up']),
    ('bigbend','Big Bend Landscaping Subcontractors LLC (no email)',                     'Lou Mulchley (demo)',     '(850) 555-0135', NULL,                              ARRAY['Landscaping']);

  INSERT INTO _ds_cust (k, name, phone, email) VALUES
    ('b1', 'Sandhill Creek Homes (Demo Builder)',                                         '(850) 555-0140', 'purchasing@sandhill.demo.example.com'),
    ('b2', 'Coastal Pines Building Group of North Florida, LLC — Residential Division (Demo)', '(850) 555-0141', 'lots@coastalpines.demo.example.com'),
    ('b3', 'Magnolia Bay Custom Homes (Demo Builder)',                                    '(850) 555-0142', 'office@magnoliabay.demo.example.com'),
    ('h1', 'Avery Sampleton',      '(850) 555-0150', 'avery.sampleton@demo.example.com'),
    ('h2', 'Jordan Testwell',      '(850) 555-0151', 'jordan.testwell@demo.example.com'),
    ('h3', 'Morgan Placeholder',   '(850) 555-0152', 'morgan.placeholder@demo.example.com'),
    ('h4', 'Casey Fakename',       '(850) 555-0153', 'casey.fakename@demo.example.com'),
    ('h5', 'Bartholomew Alexander Featherstonehaugh-Montgomery III (Demo)', '(850) 555-0154', 'b.featherstonehaugh@demo.example.com'),
    ('h6', 'Quinn Notreal',        '(850) 555-0155', 'quinn.notreal@demo.example.com'),
    ('h7', 'Rowan Mockley',        '(850) 555-0156', 'rowan.mockley@demo.example.com'),
    ('h8', 'Sloane Dummerson',     '(850) 555-0157', 'sloane.dummerson@demo.example.com'),
    ('h9', 'Harper Sandbox',       '(850) 555-0158', 'harper.sandbox@demo.example.com'),
    ('h10','Reese Exampleton',     '(850) 555-0159', 'reese.exampleton@demo.example.com'),
    ('h11','Blake Pretendo',       '(850) 555-0160', 'blake.pretendo@demo.example.com'),
    ('h12','Ellis Stubbington',    '(850) 555-0161', 'ellis.stubbington@demo.example.com'),
    ('h13','Finley Fauxmore',      '(850) 555-0162', 'finley.fauxmore@demo.example.com'),
    ('h14','Gray Testamente',      '(850) 555-0163', 'gray.testamente@demo.example.com');

  -- day_off = days after Mon 2026-12-21 (NULL = Not assigned tray). crew NULL with a day = "Needs crew".
  INSERT INTO _ds_job (k, cust, trade, job_status, wo_status, day_off, days, crew, amount, sale_ago, addr, city, zip, lat, lng, community, lot) VALUES
    ('j01','h1', 'lawn_care',                  'complete',    'completed',   0,  1,   'hern',    185, 20, '2210 Shadeville Rd',               'Crawfordville','32327', 30.1902, -84.3561, NULL, NULL),
    ('j02','h2', 'soft_wash_pressure_washing', 'complete',    'completed',   0,  1,   'wash',    640, 18, '88 Surf Rd',                       'Panacea',      '32346', 30.0389, -84.3902, NULL, NULL),
    ('j03','b3', 'tractor_land_work',          'in_progress', 'in_progress', 1,  2,   'site',   4800, 25, '15 Bloxham Cutoff Rd',             'Crawfordville','32327', 30.2051, -84.3307, 'Bloxham Cutoff Estates', '12'),
    ('j04','b1', 'clean_up',                   'scheduled',   'scheduled',   2,  1,   'hern',    950, 12, '147 Legacy Oaks Blvd',             'Crawfordville','32327', 30.2210, -84.3605, 'Legacy Oaks Preserve at Wakulla Springs Phase II', '147'),
    ('j05','h3', 'lawn_care',                  'scheduled',   'scheduled',   2,  1,   'hern',    220, 10, '3301 Crawfordville Hwy',           'Crawfordville','32327', 30.1688, -84.3770, NULL, NULL),
    ('j06','h4', 'clean_up',                   'scheduled',   'scheduled',   2,  0.5, 'hern',    310,  9, '412 Arran Rd',                     'Crawfordville','32327', 30.1525, -84.4011, NULL, NULL),
    ('j07','h5', 'clean_up',                   'scheduled',   'scheduled',   3,  0.5, 'inter',   275,  8, '1840 Thomasville Rd',              'Tallahassee',  '32303', 30.4705, -84.2650, NULL, NULL),
    ('j08','h6', 'soft_wash_pressure_washing', 'scheduled',   'scheduled',   4,  1,   'wash',    720, 14, '6120 Mahan Dr',                    'Tallahassee',  '32308', 30.4685, -84.2052, NULL, NULL),
    ('j09','h7', 'landscaping',                'scheduled',   'scheduled',   5,  1,   'bigbend',2600, 15, '2875 Centerville Rd',              'Tallahassee',  '32308', 30.4914, -84.2380, NULL, NULL),
    ('j10','h8', 'tractor_land_work',          'sold',        'pending',     3,  1,   NULL,     1800, 11, '940 Woodville Hwy',                'Woodville',    '32305', 30.3170, -84.2468, NULL, NULL),
    ('j11','b1', 'tractor_land_work',          'scheduled',   'scheduled',   7,  2,   'site',   5200, 20, '148 Legacy Oaks Blvd',             'Crawfordville','32327', 30.2213, -84.3609, 'Legacy Oaks Preserve at Wakulla Springs Phase II', '148'),
    ('j12','b2', 'landscaping',                'scheduled',   'scheduled',   7,  1.5, 'bigbend',3900, 16, '22 Wakulla Station Ct Unit B-204', 'Crawfordville','32327', 30.2440, -84.3355, 'Wakulla Station Townhomes — Building B (Phase 3 Final Release)', '204'),
    ('j13','h9', 'soft_wash_pressure_washing', 'scheduled',   'scheduled',   8,  1,   'wash',    560, 10, '505 Bayshore Dr',                  'Panacea',      '32346', 30.0301, -84.3790, NULL, NULL),
    ('j14','h10','lawn_care',                  'scheduled',   'scheduled',   9,  1,   'hern',    195,  7, '77 Live Oak Ln',                   'Medart',       '32327', 30.1270, -84.3940, NULL, NULL),
    ('j15','h1', 'landscaping',                'sold',        'pending',     9,  1,   NULL,     1450,  6, '2212 Shadeville Rd',               'Crawfordville','32327', 30.1905, -84.3558, NULL, NULL),
    ('j16','h11','clean_up',                   'scheduled',   'scheduled',  10,  1,   'inter',   480,  9, '3550 Capital Circle NE',           'Tallahassee',  '32308', 30.4802, -84.2289, NULL, NULL),
    ('j17','b1', 'tractor_land_work',          'scheduled',   'scheduled',  14,  2,   'site',   5200, 21, '149 Legacy Oaks Blvd',             'Crawfordville','32327', 30.2216, -84.3613, 'Legacy Oaks Preserve at Wakulla Springs Phase II', '149'),
    ('j18','h12','soft_wash_pressure_washing', 'scheduled',   'scheduled',  15,  1,   'wash',    690, 12, '1201 Spring Creek Hwy',            'Crawfordville','32327', 30.1215, -84.3460, NULL, NULL),
    ('j19','b3', 'clean_up',                   'scheduled',   'scheduled',  16,  1,   'hern',    880, 13, '18 Bloxham Cutoff Rd',             'Crawfordville','32327', 30.2055, -84.3301, 'Bloxham Cutoff Estates', '18'),
    ('j20','h2', 'soft_wash_pressure_washing', 'sold',        'pending',    17,  1,   NULL,      600,  5, '90 Surf Rd',                       'Panacea',      '32346', 30.0392, -84.3898, NULL, NULL),
    ('j21','b1', 'lawn_care',                  'sold',        'pending',  NULL, NULL, NULL,     1250, 10, '150 Legacy Oaks Blvd',             'Crawfordville','32327', 30.2219, -84.3617, 'Legacy Oaks Preserve at Wakulla Springs Phase II', '150'),
    ('j22','b2', 'landscaping',                'sold',        'pending',  NULL, NULL, NULL,     4400,  3, '23 Wakulla Station Ct Unit B-205', 'Crawfordville','32327', 30.2442, -84.3352, 'Wakulla Station Townhomes — Building B (Phase 3 Final Release)', '205'),
    ('j23','h5', 'tractor_land_work',          'materials',   'pending',  NULL, NULL, NULL,     3100, 14, '1842 Thomasville Rd',              'Tallahassee',  '32303', 30.4708, -84.2648, NULL, NULL),
    ('j24','h13','soft_wash_pressure_washing', 'sold',        'pending',  NULL, NULL, NULL,      525,  2, '310 Sopchoppy Hwy',                'Sopchoppy',    '32358', 30.0610, -84.4860, NULL, NULL),
    ('j25','h14','clean_up',                   'sold',        'pending',  NULL, NULL, NULL,      390,  1, '45 Riverside Dr',                  'St. Marks',    '32355', 30.1560, -84.2060, NULL, NULL);

  -- Every trade must be one of the company's active trades (else the board drops it).
  SELECT count(*) INTO v_bad FROM _ds_job j WHERE NOT EXISTS (SELECT 1 FROM public.org_trades t WHERE t.org_id = p_org AND t.slug = j.trade AND t.active);
  IF v_bad > 0 THEN RAISE EXCEPTION 'refused: % seeded trade(s) are not active trades of the demo company', v_bad; END IF;

  INSERT INTO public.sub_contractors (id, org_id, company_name, contact_name, phone, email, services, active, internal_notes)
  SELECT c.id, p_org, c.name, c.contact, c.phone, c.email, c.services, true, 'Schedule test data (demo seed 2026-12-23).' FROM _ds_crew c;

  INSERT INTO public.customers (id, org_id, name, phone, email, address_text)
  SELECT c.id, p_org, c.name, c.phone, c.email, NULL FROM _ds_cust c;

  INSERT INTO public.properties (id, org_id, customer_id, address_line1, city, state, zip, address_text, lat, lng, source, created_by, community, lot)
  SELECT j.prop_id, p_org, c.id, j.addr, j.city, 'FL', j.zip, j.addr || ', ' || j.city || ', FL ' || j.zip, j.lat, j.lng, 'manual', v_owner, j.community, j.lot
  FROM _ds_job j JOIN _ds_cust c ON c.k = j.cust;

  INSERT INTO public.projects (id, org_id, customer_id, owner_user_id, status, project_type, address_text, lat, lng, notes)
  SELECT j.proj_id, p_org, c.id, v_owner, 'in_progress', 'other', j.addr || ', ' || j.city || ', FL ' || j.zip, j.lat, j.lng, 'Schedule test data (demo seed 2026-12-23).'
  FROM _ds_job j JOIN _ds_cust c ON c.k = j.cust;

  INSERT INTO public.production_jobs (id, org_id, project_id, customer_id, property_id, job_number, status, job_type, address_text, lat, lng,
                                      sale_amount, sale_date, scheduled_date, install_days, assigned_sub_id, started_at, completed_at,
                                      created_by, created_at, internal_notes)
  SELECT j.job_id, p_org, j.proj_id, c.id, j.prop_id, '', j.job_status, j.trade, j.addr || ', ' || j.city || ', FL ' || j.zip, j.lat, j.lng,
         j.amount, v_base + 2 - j.sale_ago,
         CASE WHEN j.day_off IS NULL THEN NULL ELSE v_base + j.day_off END,
         CASE WHEN j.day_off IS NULL THEN NULL WHEN j.days > 1 THEN 2 ELSE 1 END,
         cr.id,
         CASE WHEN j.job_status IN ('in_progress', 'complete') THEN ((v_base + j.day_off)::timestamp + interval '13 hours') AT TIME ZONE 'UTC' END,
         CASE WHEN j.job_status = 'complete' THEN ((v_base + j.day_off)::timestamp + interval '21 hours') AT TIME ZONE 'UTC' END,
         v_owner, ((v_base + 2 - j.sale_ago)::timestamp + interval '15 hours') AT TIME ZONE 'UTC', 'Schedule test data (demo seed 2026-12-23).'
  FROM _ds_job j JOIN _ds_cust c ON c.k = j.cust LEFT JOIN _ds_crew cr ON cr.k = j.crew;

  INSERT INTO public.work_orders (id, org_id, work_order_number, job_id, project_id, customer_id, property_id, work_order_type, trade, trade_source,
                                  title, address, city, state, zip, status, scheduled_date, install_days, scheduled_time_start, assigned_sub_id,
                                  crew_link_token, completed_at, completed_by_sub_id, created_by, created_at)
  SELECT j.wo_id, p_org, '', j.job_id, j.proj_id, c.id, j.prop_id, 'install', j.trade, 'auto',
         t.label || ' install', j.addr, j.city, 'FL', j.zip, j.wo_status,
         CASE WHEN j.day_off IS NULL THEN NULL ELSE v_base + j.day_off END,
         j.days,
         CASE WHEN j.days = 0.5 THEN time '08:00' END,
         cr.id,
         CASE WHEN cr.id IS NOT NULL THEN rtrim(translate(encode(gen_random_bytes(24), 'base64'), '+/', '-_'), '=') END,
         CASE WHEN j.wo_status = 'completed' THEN ((v_base + j.day_off)::timestamp + interval '21 hours') AT TIME ZONE 'UTC' END,
         CASE WHEN j.wo_status = 'completed' THEN cr.id END,
         v_owner, ((v_base + 2 - j.sale_ago)::timestamp + interval '15 hours') AT TIME ZONE 'UTC'
  FROM _ds_job j JOIN _ds_cust c ON c.k = j.cust LEFT JOIN _ds_crew cr ON cr.k = j.crew
  JOIN public.org_trades t ON t.org_id = p_org AND t.slug = j.trade;

  -- Ledger: every inserted row, with the row as written.
  INSERT INTO release_backups.demo_schedule_seed_rows (run_id, tbl, id, action, row_data)
            SELECT p_run, 'sub_contractors', x.id, 'insert', to_jsonb(x) FROM public.sub_contractors x WHERE x.id IN (SELECT id FROM _ds_crew)
  UNION ALL SELECT p_run, 'customers',       x.id, 'insert', to_jsonb(x) FROM public.customers x       WHERE x.id IN (SELECT id FROM _ds_cust)
  UNION ALL SELECT p_run, 'properties',      x.id, 'insert', to_jsonb(x) FROM public.properties x      WHERE x.id IN (SELECT prop_id FROM _ds_job)
  UNION ALL SELECT p_run, 'projects',        x.id, 'insert', to_jsonb(x) FROM public.projects x        WHERE x.id IN (SELECT proj_id FROM _ds_job)
  UNION ALL SELECT p_run, 'production_jobs', x.id, 'insert', to_jsonb(x) FROM public.production_jobs x WHERE x.id IN (SELECT job_id FROM _ds_job)
  UNION ALL SELECT p_run, 'work_orders',     x.id, 'insert', to_jsonb(x) FROM public.work_orders x     WHERE x.id IN (SELECT wo_id FROM _ds_job);

  -- Company fence: every ledger row must be a demo-company row (catches a trigger or default writing elsewhere).
  SELECT count(*) INTO v_bad FROM release_backups.demo_schedule_seed_rows r
   WHERE r.run_id = p_run AND (r.row_data->>'org_id') IS DISTINCT FROM p_org::text;
  IF v_bad > 0 THEN RAISE EXCEPTION 'refused: % seeded row(s) not in the demo company', v_bad; END IF;
  -- And nothing extra was made by triggers (ensure_property autos, partner roles).
  SELECT count(*) INTO v_bad FROM public.deal_commission_roles d WHERE d.job_id IN (SELECT job_id FROM _ds_job);
  IF v_bad > 0 THEN RAISE EXCEPTION 'refused: % partner role row(s) were written by a trigger', v_bad; END IF;

  RETURN QUERY SELECT r.tbl, count(*)::bigint FROM release_backups.demo_schedule_seed_rows r WHERE r.run_id = p_run GROUP BY r.tbl ORDER BY 1;
END $fn$;

CREATE OR REPLACE FUNCTION release_backups.demo_schedule_seed(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS TABLE(tbl text, n bigint)
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $fn$
DECLARE
  c_demo constant uuid := 'c57e5e60-a9c7-43c2-96e5-c8dc277a7387';
  v_run uuid := gen_random_uuid();
  v_counts jsonb;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_org IS DISTINCT FROM c_demo THEN RAISE EXCEPTION 'refused: this seed is for the demo company % only', c_demo; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_org AND o.is_demo IS TRUE AND o.original_brand IS NOT TRUE) THEN
    RAISE EXCEPTION 'refused: org % is not flagged as the demo company', p_org;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('release_backups.demo_schedule_seed'));
  IF EXISTS (SELECT 1 FROM release_backups.demo_schedule_seed_rows r WHERE r.undone_at IS NULL AND r.action = 'insert') THEN
    RAISE EXCEPTION 'refused: a seed run is already live (undo it first)';
  END IF;

  IF p_mode = 'apply' THEN
    IF current_date > date '2027-01-03' THEN RAISE EXCEPTION 'refused: the seed dates (weeks of 2026-12-21 to 2027-01-04) are stale; update v_base first'; END IF;
    RETURN QUERY SELECT * FROM release_backups._demo_schedule_seed_write(p_org, v_run);
    RETURN;
  END IF;

  -- Preview: really write (so constraints and triggers are exercised), count, then roll the sub-transaction back.
  BEGIN
    SELECT jsonb_object_agg(w.tbl, w.n) INTO v_counts FROM release_backups._demo_schedule_seed_write(p_org, v_run) w;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'demo_seed_preview_rollback', DETAIL = v_counts::text;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'demo_seed_preview_rollback' THEN RAISE; END IF;
  END;
  RETURN QUERY SELECT k, v::bigint FROM jsonb_each_text(v_counts) AS e(k, v) ORDER BY 1;
END $fn$;

-- Undo: deletes exactly the seeded rows. App-written history pointing at them is backed up and deleted with them; any other
-- referencing row makes it refuse (listed as 'blocking: <table>.<column>').
CREATE OR REPLACE FUNCTION release_backups.undo_demo_schedule_seed(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS TABLE(tbl text, n bigint)
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $fn$
DECLARE
  c_demo constant uuid := 'c57e5e60-a9c7-43c2-96e5-c8dc277a7387';
  c_history constant text[] := ARRAY['work_order_moves', 'work_order_status_history', 'production_job_changes', 'production_job_notes', 'deal_commission_roles', 'job_insurance_stage_log'];
  v_run uuid;
  fk record;
  v_n bigint;
  v_block bigint := 0;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_org IS DISTINCT FROM c_demo THEN RAISE EXCEPTION 'refused: demo company only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('release_backups.demo_schedule_seed'));
  SELECT DISTINCT r.run_id INTO v_run FROM release_backups.demo_schedule_seed_rows r WHERE r.undone_at IS NULL AND r.action = 'insert';
  IF v_run IS NULL THEN RETURN; END IF;

  DROP TABLE IF EXISTS _ds_undo, _ds_dep;
  CREATE TEMP TABLE _ds_undo ON COMMIT DROP AS SELECT r.tbl, r.id::uuid AS id FROM release_backups.demo_schedule_seed_rows r WHERE r.run_id = v_run AND r.action = 'insert';
  CREATE TEMP TABLE _ds_dep (tbl text, col text, id text, row_data jsonb, history boolean) ON COMMIT DROP;

  -- Every single-column FK pointing at a seeded table: rows that are not themselves seeded.
  FOR fk IN
    SELECT c.conrelid::regclass::text AS src, a.attname AS col, c.confrelid::regclass::text AS target
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
       AND c.confrelid IN ('public.sub_contractors'::regclass, 'public.customers'::regclass, 'public.properties'::regclass,
                           'public.projects'::regclass, 'public.production_jobs'::regclass, 'public.work_orders'::regclass)
  LOOP
    EXECUTE format(
      'INSERT INTO _ds_dep (tbl, col, id, row_data, history)
         SELECT %1$L, %2$L, to_jsonb(x)->>''id'', to_jsonb(x), %4$L::boolean FROM public.%1$I x
          WHERE x.%2$I IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = %3$L)
            AND NOT EXISTS (SELECT 1 FROM _ds_undo s WHERE s.tbl = %1$L AND s.id::text = to_jsonb(x)->>''id'')',
      replace(fk.src, 'public.', ''), fk.col, replace(fk.target, 'public.', ''), replace(fk.src, 'public.', '') = ANY(c_history));
  END LOOP;

  SELECT count(*) INTO v_block FROM _ds_dep d WHERE NOT d.history;

  IF p_mode = 'preview' OR v_block > 0 THEN
    RETURN QUERY
      SELECT 'delete: ' || u.tbl, count(*)::bigint FROM _ds_undo u GROUP BY u.tbl
      UNION ALL SELECT 'delete history: ' || d.tbl, count(*)::bigint FROM _ds_dep d WHERE d.history GROUP BY d.tbl
      UNION ALL SELECT 'blocking: ' || d.tbl || '.' || d.col, count(*)::bigint FROM _ds_dep d WHERE NOT d.history GROUP BY d.tbl, d.col
      ORDER BY 1;
    IF p_mode = 'apply' THEN RAISE EXCEPTION 'refused: % row(s) outside the seed reference seeded rows (run preview to list them)', v_block; END IF;
    RETURN;
  END IF;

  -- Back up and delete history rows first, then the seed in child-to-parent order.
  INSERT INTO release_backups.demo_schedule_seed_rows (run_id, tbl, id, action, row_data)
    SELECT DISTINCT ON (d.tbl, d.row_data) v_run, d.tbl, d.id, 'dependent_delete', d.row_data FROM _ds_dep d WHERE d.history;
  FOR fk IN SELECT DISTINCT d.tbl, d.col FROM _ds_dep d WHERE d.history LOOP
    EXECUTE format('DELETE FROM public.%1$I x WHERE x.%2$I IN (SELECT u.id FROM _ds_undo u)', fk.tbl, fk.col);
  END LOOP;

  DELETE FROM public.work_orders x     WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'work_orders');
  DELETE FROM public.production_jobs x WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'production_jobs');
  DELETE FROM public.projects x        WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'projects');
  DELETE FROM public.properties x      WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'properties');
  DELETE FROM public.customers x       WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'customers');
  DELETE FROM public.sub_contractors x WHERE x.org_id = p_org AND x.id IN (SELECT u.id FROM _ds_undo u WHERE u.tbl = 'sub_contractors');

  UPDATE release_backups.demo_schedule_seed_rows r SET undone_at = now() WHERE r.run_id = v_run;
  RETURN QUERY SELECT r.action || ': ' || r.tbl, count(*)::bigint FROM release_backups.demo_schedule_seed_rows r WHERE r.run_id = v_run GROUP BY 1 ORDER BY 1;
END $fn$;

REVOKE EXECUTE ON FUNCTION release_backups._demo_schedule_seed_write(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION release_backups.demo_schedule_seed(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION release_backups.undo_demo_schedule_seed(uuid, text) FROM PUBLIC;
