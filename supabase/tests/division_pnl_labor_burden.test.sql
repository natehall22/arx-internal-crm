-- DB test for 202612050150_rpt_division_pnl_labor_burden. THROWAWAY local Postgres only; runs AFTER revenue_report.test.sql and
-- division_pnl_crew_labor.test.sql in the same database (run-division-pnl-crew-labor.sh runs all three), reusing their tables.
-- A fresh company (o4) for the new lines; o3 (the crew-labor test's company) checks the old numbers survive the split.
\set ON_ERROR_STOP 1

ALTER TABLE orgs ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE payroll_rep_hours ADD COLUMN IF NOT EXISTS regular_hours numeric(7, 2), ADD COLUMN IF NOT EXISTS overtime_hours numeric(7, 2),
  ADD COLUMN IF NOT EXISTS hourly_rate_snapshot numeric(10, 2);

CREATE TEMP TABLE pnl_before AS SELECT * FROM rpt_division_pnl;
CREATE TEMP TABLE cols_before AS SELECT attnum, attname, atttypid FROM pg_attribute WHERE attrelid = 'rpt_division_pnl'::regclass AND attnum > 0 AND NOT attisdropped;
\i supabase/migrations/202612050150_rpt_division_pnl_labor_burden.sql
\i supabase/migrations/202612050150_rpt_division_pnl_labor_burden.sql

DO $t$
DECLARE
  o3 uuid := 'cccccccc-0000-4000-8000-000000000003';
  o4 uuid := 'dddddddd-0000-4000-8000-000000000004'; u4 uuid := 'dddddddd-0000-4000-8000-0000000000a4'; u5 uuid := 'dddddddd-0000-4000-8000-0000000000a5';
  c4 uuid := 'dddddddd-0000-4000-8000-0000000000c4'; p4 uuid; v4 uuid; j4 uuid; per uuid; per2 uuid; n int;
BEGIN
  -- B0 same columns, same order, same types
  ASSERT (SELECT array_agg(attname || ':' || atttypid ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'rpt_division_pnl'::regclass AND attnum > 0 AND NOT attisdropped)
       = (SELECT array_agg(attname || ':' || atttypid ORDER BY attnum) FROM cols_before), 'B0 columns unchanged';
  -- B1 every company with no overtime and no burden: every row identical except the renamed line (same key, same money)
  ASSERT NOT EXISTS (
    (SELECT org_id, pnl_id, sort_key, entry_date, division, line, revenue, cost, uncosted_hours FROM pnl_before WHERE line <> 'Crew time not on work'
     EXCEPT SELECT org_id, pnl_id, sort_key, entry_date, division, line, revenue, cost, uncosted_hours FROM rpt_division_pnl)
    UNION ALL
    (SELECT org_id, pnl_id, sort_key, entry_date, division, line, revenue, cost, uncosted_hours FROM rpt_division_pnl WHERE line <> 'Paid time not on a job or visit'
     EXCEPT SELECT org_id, pnl_id, sort_key, entry_date, division, line, revenue, cost, uncosted_hours FROM pnl_before)), 'B1 other rows unchanged';
  ASSERT (SELECT array_agg(pnl_id || '=' || cost ORDER BY pnl_id) FROM pnl_before WHERE line = 'Crew time not on work')
       = (SELECT array_agg(pnl_id || '=' || cost ORDER BY pnl_id) FROM rpt_division_pnl WHERE line = 'Paid time not on a job or visit'), 'B1 renamed line: same ids and money';
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE line IN ('Overtime premium') OR line LIKE 'Labor burden%'), 'B1 no new lines at 0% and no overtime';

  -- Company o4: a lawn visit ($200 clock labor on Tue 2 Jun), a wash job ($100 clock line Wed 3 Jun, plus a TYPED labor line $70
  -- and a sub line $300 that are never burdened). Pay week ends Sun 7 Jun.
  INSERT INTO orgs (id, name, timezone) VALUES (o4, 'Burden Co', 'America/New_York');
  INSERT INTO users (id, org_id, full_name) VALUES (u4, o4, 'Ann'), (u5, o4, 'Bo');
  INSERT INTO customers (id, org_id, name) VALUES (c4, o4, 'Lee');
  INSERT INTO org_trades VALUES (o4, 'lawn', 'Lawn care'), (o4, 'wash', 'Soft wash');
  INSERT INTO properties (org_id, customer_id, address_text) VALUES (o4, c4, '2 Elm') RETURNING id INTO p4;
  INSERT INTO work_orders (org_id, customer_id, trade, work_order_type, status, title, property_id, scheduled_date)
    VALUES (o4, c4, 'lawn', 'service_call', 'completed', 'mow', p4, '2026-06-02') RETURNING id INTO v4;
  INSERT INTO visit_labor_costs (org_id, work_order_id, week_ending, work_date, amount, seconds) VALUES (o4, v4, '2026-06-07', '2026-06-02', 200, 36000);
  INSERT INTO production_jobs (org_id, job_number, sale_date, sale_amount, job_type) VALUES (o4, 'B-1', '2026-06-01', 1000, 'wash') RETURNING id INTO j4;
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on) VALUES
    (j4, o4, 100, 'active', 'Crew time — 2026-06-03 (5 h)', 'labor', 'time_entries', '2026-06-07', '2026-06-03'),
    (j4, o4, 70, 'active', 'Typed labor', 'labor', 'manual', NULL, '2026-06-03'),
    (j4, o4, 300, 'active', 'Gutter sub', 'subcontractor', 'manual', NULL, '2026-06-03');
  -- Payroll (clock): Ann 40 h + 5 h OT at $20 = 800 + 150 = 950; Bo 10 h at $15.55 = 155.50 (no OT). Clock pay 1105.50.
  INSERT INTO payroll_periods (org_id, cutoff_at, status) VALUES (o4, '2026-06-08 03:59:59.999+00', 'open') RETURNING id INTO per;
  INSERT INTO payroll_rep_hours (org_id, payroll_period_id, user_id, regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings, hours_source) VALUES
    (o4, per, u4, 40, 5, 20, 950, 'clock'),
    (o4, per, u5, 10, 0, 15.55, 155.50, 'clock'),
    (o4, per, gen_random_uuid(), 30, 10, 30, 1350, 'typed'); -- typed hours: never in any of these lines

  -- S1 the split: overtime premium = 950 - round(20 x 45) = 50; the rest = 1105.50 - 50 - (200 + 100) = 755.50
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Overtime premium') = 50, 'S1 OT premium = pay above straight time';
  ASSERT (SELECT row(entry_date, division, split_part(pnl_id, '|', 3)) FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Overtime premium')
       = row('2026-06-07'::date, 'No division'::text, '@ot_premium'::text), 'S1 OT premium: No division, pay week end';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit') = 755.50, 'S1 not on work';
  ASSERT (SELECT split_part(pnl_id, '|', 3) FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit') = '@not_on_work', 'S1 line key kept';
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE line = 'Crew time not on work'), 'S1 old line gone';
  -- S2 the identity, per company: OT premium + not on work + clock labor = clock-fed Hourly pay (o3 and o4)
  FOR n IN 1..2 LOOP
    ASSERT (SELECT sum(r.cost) FROM rpt_division_pnl r WHERE r.org_id = (ARRAY[o3, o4])[n] AND (r.line IN ('Overtime premium', 'Paid time not on a job or visit')))
         + (SELECT coalesce(sum(l.amount), 0) FROM job_cost_lines l WHERE l.org_id = (ARRAY[o3, o4])[n] AND l.source = 'time_entries' AND l.status = 'active' AND l.deleted_at IS NULL AND l.time_week_ending IS NOT NULL)
         + (SELECT coalesce(sum(v.amount), 0) FROM visit_labor_costs v WHERE v.org_id = (ARRAY[o3, o4])[n])
         = (SELECT sum(round(h.hourly_earnings, 2)) FROM payroll_rep_hours h JOIN payroll_periods p ON p.id = h.payroll_period_id
            WHERE h.org_id = (ARRAY[o3, o4])[n] AND h.hours_source = 'clock' AND h.hourly_earnings > 0 AND p.status <> 'cancelled'), format('S2 identity org %s', n);
  END LOOP;
  -- S3 a week with OT but a stored pay BELOW straight time (hand-fixed) shows a negative premium, the identity still holds
  INSERT INTO payroll_periods (org_id, cutoff_at, status) VALUES (o4, '2026-06-15 03:59:59.999+00', 'open') RETURNING id INTO per2;
  INSERT INTO payroll_rep_hours (org_id, payroll_period_id, user_id, regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings, hours_source)
    VALUES (o4, per2, u4, 40, 2, 10, 410, 'clock');
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Overtime premium' AND entry_date = '2026-06-14') = -10, 'S3 negative premium shown';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit' AND entry_date = '2026-06-14') = 420, 'S3 rest';
  DELETE FROM payroll_rep_hours WHERE payroll_period_id = per2;
  -- S4 a row with overtime but no stored rate cannot be split: all of it stays in Paid time not on a job or visit
  INSERT INTO payroll_rep_hours (org_id, payroll_period_id, user_id, regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings, hours_source)
    VALUES (o4, per2, u4, 40, 2, NULL, 430, 'clock');
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Overtime premium' AND entry_date = '2026-06-14'), 'S4 no premium without a rate';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit' AND entry_date = '2026-06-14') = 430, 'S4 all in the rest';
  DELETE FROM payroll_rep_hours WHERE payroll_period_id = per2;
  -- S5 cancelled week: no premium, no pay
  UPDATE payroll_periods SET status = 'cancelled' WHERE id = per;
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Overtime premium'), 'S5 cancelled week has no premium';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit') = -300, 'S5 costed labor only';
  UPDATE payroll_periods SET status = 'open' WHERE id = per;

  -- U1 burden 0 / unset / bad: no burden rows
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id = o4 AND line LIKE 'Labor burden%'), 'U1 unset = none';
  FOREACH n IN ARRAY ARRAY[1, 2, 3, 4] LOOP
    UPDATE orgs SET settings = jsonb_build_object('timeTracking', jsonb_build_object('laborBurdenPercent',
      (ARRAY['0'::jsonb, '"abc"'::jsonb, '101'::jsonb, '-5'::jsonb])[n])) WHERE id = o4;
    ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id = o4 AND line LIKE 'Labor burden%'), format('U1 bad/zero value %s = none', n);
  END LOOP;

  -- U2 18.5%: each division's clock labor x %, on its own day; typed labor and subs never burdened
  UPDATE orgs SET settings = '{"timeTracking": {"laborBurdenPercent": 18.5, "dayFirst": true}}' WHERE id = o4;
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND division = 'Lawn care' AND line = 'Labor burden (18.5%)' AND entry_date = '2026-06-02') = 37, 'U2 lawn 200 x 18.5%';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND division = 'Soft wash' AND line = 'Labor burden (18.5%)' AND entry_date = '2026-06-03') = 18.50, 'U2 wash: only the clock line (100), not typed 70 or sub 300';
  ASSERT (SELECT split_part(pnl_id, '|', 3) FROM rpt_division_pnl WHERE org_id = o4 AND division = 'Soft wash' AND line LIKE 'Labor burden%') = '@burden', 'U2 key';
  -- the two No-division wage lines are burdened too, on the pay week end: (50 + 755.50) x 18.5% = 149.0175 -> 149.02
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND division = 'No division' AND line = 'Labor burden (18.5%)' AND entry_date = '2026-06-07') = 149.02, 'U2 no-division burden';
  -- a clock line with no pay week (not a clock wage line: never written by today's feed) is neither burdened nor in the
  -- week's clock labor: burden_base and Paid time not on a job or visit read the SAME clock-line set (cost where is_clock)
  INSERT INTO job_cost_lines (job_id, org_id, amount, status, description, cost_type, source, time_week_ending, incurred_on)
    VALUES (j4, o4, 1000, 'active', 'Odd clock line, no week', 'labor', 'time_entries', NULL, '2026-06-04');
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id = o4 AND line LIKE 'Labor burden%' AND entry_date = '2026-06-04'), 'U2 no-week line not burdened';
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Paid time not on a job or visit' AND entry_date = '2026-06-07') = 755.50, 'U2 no-week line not in the week';
  -- total burden = % x clock-fed Hourly pay, to a cent per row (the guard that the two sets agree)
  ASSERT abs((SELECT sum(cost) FROM rpt_division_pnl WHERE org_id = o4 AND line LIKE 'Labor burden%') - 1105.50 * 0.185)
       <= 0.005 * (SELECT count(*) FROM rpt_division_pnl WHERE org_id = o4 AND line LIKE 'Labor burden%'), 'U2 total = % x clock pay';
  -- unique row ids, profit still adds up
  ASSERT (SELECT count(*) = count(DISTINCT pnl_id) FROM rpt_division_pnl WHERE org_id = o4), 'U2 unique ids';
  ASSERT (SELECT sum(profit) FROM rpt_division_pnl WHERE org_id = o4) = (SELECT sum(revenue) - sum(cost) FROM rpt_division_pnl WHERE org_id = o4), 'U2 profit adds up';
  -- a numeric string is read like the app reads it; a whole number prints with no decimals
  UPDATE orgs SET settings = '{"timeTracking": {"laborBurdenPercent": " 20 "}}' WHERE id = o4;
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Labor burden (20%)' AND division = 'Lawn care') = 40, 'U3 string 20';
  UPDATE orgs SET settings = '{"timeTracking": {"laborBurdenPercent": 100}}' WHERE id = o4;
  ASSERT (SELECT cost FROM rpt_division_pnl WHERE org_id = o4 AND line = 'Labor burden (100%)' AND division = 'Lawn care') = 200, 'U3 100 is allowed';
  -- U4 a changed % re-prices every period the same way (report time), and the stored wages are untouched
  ASSERT (SELECT amount FROM visit_labor_costs WHERE work_order_id = v4) = 200, 'U4 wages stored as paid';
  -- U5 other companies unchanged by o4's setting (o3 has no burden)
  ASSERT NOT EXISTS (SELECT 1 FROM rpt_division_pnl WHERE org_id <> o4 AND line LIKE 'Labor burden%'), 'U5 only o4 burdened';

  -- E1 plan: a report read for one company filters every scan of the cost, visit, pay and pay-week tables by that company
  -- (cost and not_on_work are NOT MATERIALIZED and the week pairing is grouped by org_id, so the filter is pushed down).
  DECLARE plan jsonb; scans int := 0; node jsonb;
  BEGIN
    EXECUTE format('EXPLAIN (FORMAT JSON) SELECT * FROM rpt_division_pnl WHERE org_id = %L', o4) INTO plan;
    FOR node IN SELECT x FROM jsonb_path_query(plan, 'strict $.**') x
                WHERE jsonb_typeof(x) = 'object' AND x->>'Relation Name' IN ('job_cost_lines', 'visit_labor_costs', 'payroll_rep_hours', 'payroll_periods') LOOP
      scans := scans + 1;
      ASSERT position(o4::text IN node::text) > 0, format('E1 %s is scanned without the company filter', node->>'Relation Name');
    END LOOP;
    ASSERT scans >= 6, format('E1 expected the cost, visit and pay scans in the plan, saw %s', scans);
  END;

  RAISE NOTICE 'DIVISION PNL LABOR BURDEN: all assertions passed';
END
$t$;
