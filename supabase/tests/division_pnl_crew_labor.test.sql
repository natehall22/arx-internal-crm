-- DB test for 202612050110_visit_labor_costs + 202612050111_rpt_division_pnl_crew_labor. THROWAWAY local Postgres only; runs
-- AFTER revenue_report.test.sql in the same database (run-division-pnl-crew-labor.sh does both), reusing its tables and its
-- bill() helper. A fresh company (o3) so the revenue test's rows never mix in.
\set ON_ERROR_STOP 1

-- The real columns the views / functions read that the revenue harness's minimal copies lack.
ALTER TABLE job_cost_lines ADD COLUMN IF NOT EXISTS org_id uuid, ADD COLUMN IF NOT EXISTS incurred_on date, ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS cost_code text, ADD COLUMN IF NOT EXISTS cost_type text, ADD COLUMN IF NOT EXISTS source text, ADD COLUMN IF NOT EXISTS time_week_ending date,
  ADD COLUMN IF NOT EXISTS approved boolean, ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid, ADD COLUMN IF NOT EXISTS approved_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_by uuid;
CREATE UNIQUE INDEX IF NOT EXISTS job_cost_lines_time_week_once ON job_cost_lines (job_id, time_week_ending) WHERE time_week_ending IS NOT NULL; -- 202611110070
CREATE TABLE IF NOT EXISTS org_cost_codes (org_id uuid, code text, label text);
CREATE TABLE IF NOT EXISTS payroll_periods (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, cutoff_at timestamptz, status text DEFAULT 'open');
CREATE TABLE IF NOT EXISTS payroll_rep_hours (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, payroll_period_id uuid, user_id uuid, hourly_earnings numeric(14, 2), hours_source text NOT NULL DEFAULT 'typed');

\i supabase/migrations/202611300150_rpt_division_pnl.sql
CREATE TEMP TABLE pnl_cols_before AS SELECT attnum, attname FROM pg_attribute WHERE attrelid = 'rpt_division_pnl'::regclass AND attnum > 0 AND NOT attisdropped;
\i supabase/migrations/202612050110_visit_labor_costs.sql
-- Idempotent re-apply.
\i supabase/migrations/202612050110_visit_labor_costs.sql
\i supabase/migrations/202612050111_rpt_division_pnl_crew_labor.sql
\i supabase/migrations/202612050111_rpt_division_pnl_crew_labor.sql

DO $t$
DECLARE
  o3 uuid := 'cccccccc-0000-4000-8000-000000000003'; u3 uuid := 'cccccccc-0000-4000-8000-0000000000a3';
  c3 uuid := 'cccccccc-0000-4000-8000-0000000000c3'; p3 uuid; tpl uuid; plan_id uuid; v_lawn uuid; v_wash uuid; v_job uuid; j uuid; j2 uuid; j3 uuid; u record;
  per uuid; per2 uuid; r jsonb; run uuid; other_before numeric; n int;
BEGIN
  -- old columns unchanged, in the same order; one column appended
  ASSERT (SELECT array_agg(attname ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'rpt_division_pnl'::regclass AND attnum > 0 AND NOT attisdropped)
       = (SELECT array_agg(attname ORDER BY attnum) FROM pnl_cols_before) || ARRAY['uncosted_hours'::name], 'P0 same columns + uncosted_hours at the end';
  other_before := (SELECT coalesce(sum(cost), 0) FROM rpt_division_pnl WHERE org_id <> o3);

  INSERT INTO orgs (id, name, timezone) VALUES (o3, 'Green Co', 'America/New_York');
  INSERT INTO users (id, org_id, full_name) VALUES (u3, o3, 'Owner');
  INSERT INTO customers (id, org_id, name) VALUES (c3, o3, 'Pat');
  INSERT INTO org_trades VALUES (o3, 'lawn', 'Lawn care'), (o3, 'wash', 'Soft wash');
  INSERT INTO properties (org_id, customer_id, address_text) VALUES (o3, c3, '1 Oak') RETURNING id INTO p3;
  INSERT INTO service_plan_templates (org_id, name, trade) VALUES (o3, 'Weekly lawn', 'lawn') RETURNING id INTO tpl;
  INSERT INTO service_plans (org_id, customer_id, property_id, template_id, trade, name, price, created_by, start_date)
    VALUES (o3, c3, p3, tpl, 'lawn', 'Pat lawn', 100, u3, '2026-06-01') RETURNING id INTO plan_id;
  -- A plan visit whose own trade differs from its plan's: the PLAN trade wins (revenue's rule).
  INSERT INTO work_orders (org_id, customer_id, trade, work_order_type, status, title, service_plan_id, property_id, visit_step, service_planned_date, scheduled_date)
    VALUES (o3, c3, 'wash', 'service_visit', 'completed', 'mow', plan_id, p3, 'service', '2026-06-03', '2026-06-03') RETURNING id INTO v_lawn;
  -- A one-off visit with no plan: its own trade.
  INSERT INTO work_orders (org_id, customer_id, trade, work_order_type, status, title, property_id, scheduled_date)
    VALUES (o3, c3, 'wash', 'service_call', 'completed', 'wash', p3, '2026-06-04') RETURNING id INTO v_wash;
  r := bill(o3, c3, p3, u3, jsonb_build_array(jsonb_build_object('description', 'Weekly lawn', 'qty', 1, 'unit_price_cents', 10000, 'work_order_id', v_lawn, 'service_plan_id', plan_id, 'service_date', '2026-06-03')));
  UPDATE job_invoices SET status = 'sent', issued_at = '2026-06-03' WHERE id = (r->>'invoice_id')::uuid;

  -- Clock cost: visit lawn $40 on Wed 3 Jun + 2 h with no pay rate; visit wash $25 on Thu 4 Jun; pay week ending Sun 7 Jun.
  INSERT INTO visit_labor_costs (org_id, work_order_id, week_ending, work_date, amount, seconds, allocated_seconds, unpriced_seconds)
    VALUES (o3, v_lawn, '2026-06-07', '2026-06-03', 40, 7200, 1800, 7200), (o3, v_wash, '2026-06-07', '2026-06-04', 25, 3600, 0, 0);
  -- A job (trade wash) with a clock day line $50 and 1 h with no pay rate.
  INSERT INTO production_jobs (org_id, job_number, sale_date, sale_amount, job_type) VALUES (o3, 'G-1', '2026-06-01', 500, 'wash') RETURNING id INTO j;
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on, time_unpriced_seconds)
    VALUES (j, o3, 50, 'active', 'Crew time — 2026-06-05 (2.5 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-05', 3600);

  -- P1 visit revenue and visit labor share ONE division line (plan trade wins over the visit's own)
  ASSERT (SELECT sum(revenue) FROM rpt_division_pnl WHERE org_id = o3 AND division = 'Lawn care' AND line = 'Revenue') = 100, 'P1 lawn revenue';
  ASSERT (SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o3 AND division = 'Lawn care' AND line = 'Labor' AND entry_date = '2026-06-03') = 40, 'P1 lawn visit labor on its day';
  ASSERT (SELECT count(DISTINCT split_part(pnl_id, '|', 2)) FROM rpt_division_pnl WHERE org_id = o3 AND division = 'Lawn care') = 1, 'P1 one division key for revenue and labor';
  ASSERT (SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o3 AND division = 'Soft wash' AND line = 'Labor') = 75, 'P1 one-off visit (own trade) + the wash job line';
  -- P2 hours with no pay rate: 0 cost, hours shown, on the right division and day
  ASSERT (SELECT uncosted_hours FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew hours not costed — no pay rate' AND division = 'Lawn care') = 2, 'P2 lawn 2 h not costed';
  ASSERT (SELECT uncosted_hours FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew hours not costed — no pay rate' AND division = 'Soft wash' AND entry_date = '2026-06-05') = 1, 'P2 job 1 h not costed';
  ASSERT (SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew hours not costed — no pay rate') = 0, 'P2 no cost on those rows';

  -- P3 crew time not on work = clock-fed hourly pay of the week - clock cost of the week, dated the week ending
  -- costed labor with no clock pay yet: the week shows the labor as negative (the sum identity, full outer join)
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = -115, 'P3 before any clock pay';
  INSERT INTO payroll_periods (org_id, cutoff_at, status) VALUES (o3, '2026-06-08 03:59:59.999+00', 'open') RETURNING id INTO per; -- Sun 7 Jun 23:59:59 local
  INSERT INTO payroll_rep_hours (org_id, payroll_period_id, user_id, hourly_earnings, hours_source) VALUES
    (o3, per, u3, 150.004, 'clock'),   -- rounds to 150.00 like the Hourly pay line
    (o3, per, gen_random_uuid(), 999, 'typed'),  -- typed hours: not crew clock time
    (o3, per, gen_random_uuid(), 0, 'clock');    -- a $0 row is not a pay line
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = 150 - 40 - 25 - 50, 'P3 150 - 115 = 35';
  ASSERT (SELECT entry_date FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = '2026-06-07', 'P3 dated the pay week end';
  ASSERT (SELECT division FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = 'No division', 'P3 under No division';
  -- an archived clock line and a cancelled week do not count
  UPDATE job_cost_lines SET deleted_at = now(), status = 'archived' WHERE job_id = j;
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = 85, 'P3 archived line out';
  UPDATE job_cost_lines SET deleted_at = NULL, status = 'active' WHERE job_id = j;
  UPDATE payroll_periods SET status = 'cancelled' WHERE id = per;
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work') = -115, 'P3 cancelled week pays nothing';
  UPDATE payroll_periods SET status = 'open' WHERE id = per;
  -- profit adds up per division (revenue - every cost row)
  ASSERT (SELECT sum(profit) FROM rpt_division_pnl WHERE org_id = o3) = (SELECT sum(revenue) - sum(cost) FROM rpt_division_pnl WHERE org_id = o3), 'P4 profit adds up';
  -- P4b the sum identity holds with a week that has costed labor and NO clock pay (full outer join), and a pay-only week
  INSERT INTO visit_labor_costs (org_id, work_order_id, week_ending, work_date, amount, seconds) VALUES (o3, v_wash, '2026-06-14', '2026-06-12', 33, 3600);
  INSERT INTO payroll_periods (org_id, cutoff_at, status) VALUES (o3, '2026-06-22 03:59:59.999+00', 'open') RETURNING id INTO per2;
  INSERT INTO payroll_rep_hours (org_id, payroll_period_id, user_id, hourly_earnings, hours_source) VALUES (o3, per2, u3, 12, 'clock');
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work' AND entry_date = '2026-06-14') = -33, 'P4b cost-only week';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o3 AND line = 'Crew time not on work' AND entry_date = '2026-06-21') = 12, 'P4b pay-only week';
  ASSERT (SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o3 AND (line = 'Crew time not on work' OR (line = 'Labor' AND pnl_id NOT LIKE '%|lender_fee')))
       = (SELECT sum(round(h.hourly_earnings, 2)) FROM payroll_rep_hours h WHERE h.org_id = o3 AND h.hours_source = 'clock' AND h.hourly_earnings > 0),
         'P4b not on work + clock labor = clock pay';
  -- P4c the cost lease answers false (never NULL) while held, and frees on unlock
  ASSERT public.time_cost_try_lock(o3, 'visit:x:w', '00000000-0000-4000-8000-000000000001', 15) IS TRUE, 'P4c first holder';
  ASSERT public.time_cost_try_lock(o3, 'visit:x:w', '00000000-0000-4000-8000-000000000002', 15) IS FALSE, 'P4c second waits (false, not NULL)';
  PERFORM public.time_cost_unlock(o3, 'visit:x:w', '00000000-0000-4000-8000-000000000001');
  ASSERT public.time_cost_try_lock(o3, 'visit:x:w', '00000000-0000-4000-8000-000000000002', 15) IS TRUE, 'P4c free after unlock';
  ASSERT NOT has_function_privilege('authenticated', 'public.time_cost_try_lock(uuid, text, uuid, integer)', 'execute'), 'P4c not for the browser';
  -- P5 nothing leaks into other companies
  ASSERT (SELECT coalesce(sum(cost), 0) FROM rpt_division_pnl WHERE org_id <> o3) = other_before, 'P5 other companies unchanged';

  -- P6 a visit cost row must be in the visit's company; the table is closed to the browser roles
  BEGIN
    INSERT INTO visit_labor_costs (org_id, work_order_id, week_ending, work_date, amount) VALUES ((SELECT id FROM orgs WHERE id <> o3 LIMIT 1), v_lawn, '2026-06-07', '2026-06-03', 1);
    RAISE EXCEPTION 'P6 cross-company row was allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT NOT has_table_privilege('authenticated', 'visit_labor_costs', 'select') AND NOT has_table_privilege('anon', 'visit_labor_costs', 'select'), 'P6 revoked';
  ASSERT NOT has_table_privilege('authenticated', 'rpt_division_pnl', 'select'), 'P6 view revoked';
  -- P7 one row per visit, pay week and day
  BEGIN
    INSERT INTO visit_labor_costs (org_id, work_order_id, week_ending, work_date, amount) VALUES (o3, v_lawn, '2026-06-07', '2026-06-03', 1);
    RAISE EXCEPTION 'P7 duplicate allowed';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- P8 job clock lines: several days in one week are allowed now; the same day twice is not
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on)
    VALUES (j, o3, 10, 'active', 'Crew time — 2026-06-06 (0.5 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-06');
  BEGIN
    INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on)
      VALUES (j, o3, 10, 'active', 'dup', 'labor', 'time_entries', '2026-06-07', '2026-06-06');
    RAISE EXCEPTION 'P8 same job/day twice allowed';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- D1 data fix: pre-daily weekly lines are listed, snapshotted, recomputed (simulated: the app's writer), recorded, undone.
  -- Two job-weeks: G-2 (untouched after the record step) and G-3 (one of its day lines edited later).
  INSERT INTO production_jobs (org_id, job_number, sale_date, sale_amount, job_type) VALUES (o3, 'G-2', '2026-06-01', 900, 'lawn') RETURNING id INTO j2;
  INSERT INTO production_jobs (org_id, job_number, sale_date, sale_amount, job_type) VALUES (o3, 'G-3', '2026-06-01', 900, 'lawn') RETURNING id INTO j3;
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on, approved, approved_by, approved_at)
    VALUES (j2, o3, 160, 'active', 'Crew time — week ending 2026-06-07 (8 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-07', true, u3, '2026-06-08 12:00+00'),
           (j3, o3, 100, 'active', 'Crew time — week ending 2026-06-07 (5 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-07', NULL, NULL, NULL);
  ASSERT (SELECT count(*) FROM release_backups.clock_labor_daily(o3, 'preview')) = 2, 'D1 preview lists the two weekly lines';
  ASSERT (SELECT count(*) FROM release_backups.clock_labor_daily(o3, 'preview') x WHERE x.job_id = j) = 0, 'D1 day lines are not listed';
  SELECT x.run_id INTO run FROM release_backups.clock_labor_daily(o3, 'snapshot') x LIMIT 1;
  -- what syncTimeFeeds does: the week line is archived first (no Sunday work), day lines appear, approval cleared
  UPDATE job_cost_lines SET deleted_at = now(), status = 'archived', approved = false, approved_by = NULL, approved_at = NULL WHERE job_id IN (j2, j3);
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on, time_unpriced_seconds)
    VALUES (j2, o3, 80, 'active', 'Crew time — 2026-06-03 (4 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-03', 0),
           (j2, o3, 80, 'active', 'Crew time — 2026-06-04 (4 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-04', 0),
           (j3, o3, 60, 'active', 'Crew time — 2026-06-03 (3 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-03', 0),
           (j3, o3, 40, 'active', 'Crew time — 2026-06-04 (2 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-04', 3600);
  PERFORM release_backups.clock_labor_daily(o3, 'record', run);
  ASSERT (SELECT count(*) FROM release_backups.clock_labor_daily(o3, 'preview')) = 0, 'D1 nothing weekly left';
  ASSERT (SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o3 AND division = 'Lawn care' AND line = 'Labor' AND entry_date IN ('2026-06-03', '2026-06-04')) = 40 + 160 + 100, 'D1 the job cost now sits on its days';
  -- a later clock edit changes one of G-3's day lines: G-3 is left alone WHOLE (all or nothing), G-2 is undone
  UPDATE job_cost_lines SET amount = 50 WHERE job_id = j3 AND incurred_on = '2026-06-04';
  SELECT * INTO u FROM release_backups.undo_clock_labor_daily(run);
  ASSERT u.restored = 1 AND u.archived = 2 AND u.groups_left_alone = 1, format('D1 undo counts %s', u);
  ASSERT (SELECT row(amount, deleted_at IS NULL, status, approved, approved_by, approved_at) FROM job_cost_lines WHERE job_id = j2 AND incurred_on = '2026-06-07')
       = row(160::numeric, true, 'active'::text, true, u3, '2026-06-08 12:00+00'::timestamptz), 'D1 G-2 week line restored, approval included';
  ASSERT NOT EXISTS (SELECT 1 FROM job_cost_lines WHERE job_id = j2 AND incurred_on <> '2026-06-07' AND deleted_at IS NULL), 'D1 G-2 day lines archived';
  ASSERT (SELECT sum(amount) FROM job_cost_lines WHERE job_id = j3 AND deleted_at IS NULL) = 60 + 50, 'D1 G-3 untouched: day lines live, week line still archived';
  ASSERT EXISTS (SELECT 1 FROM job_cost_lines WHERE job_id = j3 AND incurred_on = '2026-06-07' AND deleted_at IS NOT NULL), 'D1 G-3 week line not revived';
  -- a second undo puts back nothing new and still reports G-3
  SELECT * INTO u FROM release_backups.undo_clock_labor_daily(run);
  ASSERT u.restored = 0 AND u.archived = 0 AND u.groups_left_alone = 1, format('D1 second undo %s', u);
  -- a clock line ADDED to a group after the record step also keeps the group whole
  SELECT x.run_id INTO run FROM release_backups.clock_labor_daily(o3, 'snapshot') x LIMIT 1; -- G-2 is weekly again
  UPDATE job_cost_lines SET amount = 120, description = 'Crew time — 2026-06-07 (6 h)' WHERE job_id = j2 AND incurred_on = '2026-06-07';
  PERFORM release_backups.clock_labor_daily(o3, 'record', run);
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on)
    VALUES (j2, o3, 40, 'active', 'Crew time — 2026-06-05 (2 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-05');
  SELECT * INTO u FROM release_backups.undo_clock_labor_daily(run);
  ASSERT u.restored = 0 AND u.groups_left_alone = 1, format('D1 added line keeps the group %s', u);

  RAISE NOTICE 'DIVISION PNL CREW LABOR: all assertions passed';
END
$t$;
