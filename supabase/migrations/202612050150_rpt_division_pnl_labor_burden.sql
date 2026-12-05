-- Reports: Profit by division gets a per-company labor burden and splits "Crew time not on work" in two. Replaces
-- rpt_division_pnl (202612050111, applied live). Before writing this the LIVE definition was read with
-- pg_get_viewdef('public.rpt_division_pnl', true) on 2026-12-05: md5 of that text = 2fba3f11f27d614da2a1bee3c805a77a
-- (10173 chars; it hashes the live text exactly as pg_get_viewdef prints it, not this file). It matched 0111 line for line,
-- so this file is 0111 with the changes below. Same 11 columns in the same order (org_id .. uncosted_hours); no column added.
--
-- RELEASE ORDER: 202612050110 -> 202612050111 (both applied) -> this file -> code. The code does not read anything new from the
-- view (only new row labels), so applying this before or after the deploy is safe; the setting just has no effect until it is.
--
-- Plan safety (review fix): cost and not_on_work are read more than once, so they are NOT MATERIALIZED (a materialized CTE
-- stops the report's org_id filter at the CTE and every read would scan every company); the pay/cost week pairing is a
-- UNION ALL grouped by org_id instead of 0111's FULL OUTER JOIN, so the filter reaches payroll_rep_hours and the clock lines
-- too. supabase/tests/division_pnl_labor_burden.test.sql E1 checks the plan.
--
-- Changes:
--   * "Crew time not on work" becomes two lines under No division, dated the pay week's end:
--       'Overtime premium'                 = per pay week, the clock-fed Hourly pay above straight time: for each clock row with
--                                            overtime hours, round(hourly_earnings, 2) - round(hourly_rate_snapshot x
--                                            (regular_hours + overtime_hours), 2). All four are what payroll stored
--                                            (rate snapshot is numeric(10,2), the cent-rounded rate computeHourlyEarnings used),
--                                            so nothing about pay is re-derived and any OT multiplier is honored.
--                                            Cents drift: the clock feed computes hourly_earnings from the EXACT clock hours
--                                            but stores the hours to 2 dp, so stored rate x stored hours can differ from the
--                                            pay by a few cents (at most rate x 0.01 h). That drift lands in Overtime premium
--                                            (only on rows with overtime) and the opposite amount in Paid time not on a job or
--                                            visit; their sum, and the identity below, are exact. Payroll does not store the
--                                            regular and overtime parts of the pay separately, so there is nothing exact to
--                                            read instead.
--       'Paid time not on a job or visit'  = the rest: clock-fed Hourly pay - Overtime premium - clock labor of the pay week.
--     Sum identity (per company, any set of whole weeks): Overtime premium + Paid time not on a job or visit + clock labor
--     = clock-fed Hourly pay (one-sided weeks kept: pay and cost weeks side by side, grouped by company and week). Line key @not_on_work is kept for the second line.
--   * 'Labor burden (N%)' line (key @burden): the company's orgs.settings.timeTracking.laborBurdenPercent (default 0 = no rows)
--     x every clock wage line: clock labor on jobs/visits on their own division and day, and the two lines above under
--     No division on the pay week end. Applied at report time, so wages stay what was paid and a changed % applies to every
--     period the same way. Typed labor lines and subcontractor costs are never burdened. Payroll pay is never touched.
-- Companies with no clock time (ARX) get no new rows; ARX has no burden set.
--
-- Rollback: re-apply 202612050111_rpt_division_pnl_crew_labor.sql (same columns, CREATE OR REPLACE works).

create or replace view public.rpt_division_pnl with (security_invoker = true) as
with rev as (
  -- division_key: the trade's slug, or '@none' for the "No division" bucket. A real trade that is itself named "No division"
  -- is shown as "No division (trade)" so it never merges with the bucket.
  select r.org_id,
         r.event_date::date as entry_date,
         coalesce(t.slug, '@none') as division_key,
         case when t.slug is null then 'No division'
              when t.label = 'No division' then 'No division (trade)' else t.label end as division,
         r.billed as amount
  from public.rpt_revenue r
  left join lateral (select t0.slug, t0.label from public.org_trades t0
                     where t0.org_id = r.org_id and t0.label = r.trade order by t0.slug limit 1) t on true
  where r.entry = 'Billed'
    and r.service is distinct from 'Sales tax'
    and r.billed <> 0
),
-- NOT MATERIALIZED: cost is read three times (lines, clock_costed, burden_base). A CTE read more than once is materialized by
-- default, and then a report's org_id filter no longer reaches the job_cost_lines / visit scans: every read would scan every
-- company. Inlined, the filter is pushed into each copy (DB test E1 checks the plan).
cost as not materialized (
  select l.org_id,
         coalesce(l.incurred_on, arx_private.org_date(l.org_id, l.created_at))::date as entry_date,
         coalesce(tr.slug, '@none') as division_key,
         case when tr.slug is null then 'No division' when tr.label = 'No division' then 'No division (trade)' else tr.label end as division,
         coalesce(nullif(btrim(l.cost_code), ''),
                  case l.cost_type when 'material' then 'materials' when 'labor' then 'labor' when 'subcontractor' then 'sub'
                                   when 'permit' then 'permit' else 'other' end) as code,
         l.amount,
         -- A clock wage line: written by the time clock feed and filed under a pay week. The ONE clock-line set: clock_costed
         -- (Paid time not on a job or visit) and burden_base both read cost where is_clock, so they can't disagree.
         (l.source = 'time_entries' and l.time_week_ending is not null) as is_clock,
         l.time_week_ending as week_ending
  from public.job_cost_lines l
  join public.production_jobs j on j.id = l.job_id and j.org_id = l.org_id
  left join public.org_trades tr on tr.org_id = j.org_id and tr.slug = j.job_type
  where l.status = 'active' and l.deleted_at is null
    and btrim(coalesce(l.description, '')) <> 'Lender / dealer fee'

  union all
  select j.org_id,
         coalesce(j.sale_date, arx_private.org_date(j.org_id, j.created_at))::date,
         coalesce(tr.slug, '@none'),
         case when tr.slug is null then 'No division' when tr.label = 'No division' then 'No division (trade)' else tr.label end,
         'lender_fee',
         j.dealer_fee_amount,
         false,
         null::date
  from public.production_jobs j
  left join public.org_trades tr on tr.org_id = j.org_id and tr.slug = j.job_type
  where j.status <> 'cancelled' and coalesce(j.dealer_fee_amount, 0) <> 0

  union all
  -- Crew time on a visit with no job (visit_labor_costs, written by the time clock feed), on the day it was worked. Division =
  -- the visit's plan trade, else the visit's own trade: the revenue side's rule (rpt_revenue service lines), then the same
  -- label -> division step as rev above, so the visit's revenue and its labor land on the same division line.
  select v.org_id, v.work_date, coalesce(t.slug, '@none'),
         case when t.slug is null then 'No division' when t.label = 'No division' then 'No division (trade)' else t.label end,
         'labor', v.amount, true, v.week_ending
  from public.visit_labor_costs v
  join public.work_orders w on w.id = v.work_order_id and w.org_id = v.org_id
  left join public.service_plans sp on sp.id = w.service_plan_id and sp.org_id = w.org_id
  left join public.org_trades tr on tr.org_id = w.org_id and tr.slug = coalesce(sp.trade, w.trade)
  left join lateral (select t0.slug, t0.label from public.org_trades t0
                     where t0.org_id = v.org_id and t0.label = tr.label order by t0.slug limit 1) t on true
  where v.amount <> 0
),
-- Clocked crew hours that carry no cost because the person has no pay rate: shown with their hours so margin is never
-- quietly too high. Job lines carry them in time_unpriced_seconds, visits in unpriced_seconds.
uncosted as (
  select l.org_id, l.incurred_on as entry_date, coalesce(tr.slug, '@none') as division_key,
         case when tr.slug is null then 'No division' when tr.label = 'No division' then 'No division (trade)' else tr.label end as division,
         l.time_unpriced_seconds / 3600.0 as hours
  from public.job_cost_lines l
  join public.production_jobs j on j.id = l.job_id and j.org_id = l.org_id
  left join public.org_trades tr on tr.org_id = j.org_id and tr.slug = j.job_type
  where l.source = 'time_entries' and l.status = 'active' and l.deleted_at is null and coalesce(l.time_unpriced_seconds, 0) > 0

  union all
  select v.org_id, v.work_date, coalesce(t.slug, '@none'),
         case when t.slug is null then 'No division' when t.label = 'No division' then 'No division (trade)' else t.label end,
         v.unpriced_seconds / 3600.0
  from public.visit_labor_costs v
  join public.work_orders w on w.id = v.work_order_id and w.org_id = v.org_id
  left join public.service_plans sp on sp.id = w.service_plan_id and sp.org_id = w.org_id
  left join public.org_trades tr on tr.org_id = w.org_id and tr.slug = coalesce(sp.trade, w.trade)
  left join lateral (select t0.slug, t0.label from public.org_trades t0
                     where t0.org_id = v.org_id and t0.label = tr.label order by t0.slug limit 1) t on true
  where v.unpriced_seconds > 0
),
-- Crew time not on work, per pay week, dated the week ending: the hourly pay the time clock fed to payroll (payroll_rep_hours
-- rows with hours_source 'clock', counted exactly as the Hourly pay-line source of PAY_LINE_SOURCES / payroll_week_person_totals:
-- COALESCE(h.hourly_earnings, 0) > 0, rounded to the cent) minus the crew labor the clock costed to jobs and visits in the same
-- pay week. It is paid time on no job or visit (shop, loading, paid drive time) plus the overtime premium (costs use straight
-- time). Commissions, bonuses, salaries and subcontractor pay are not crew clock time and are not here.
pay_weeks as (
  select h.org_id, arx_private.org_date(h.org_id, p.cutoff_at) as week_ending, sum(round(h.hourly_earnings, 2)) as paid,
         -- Overtime premium = the pay above straight time: the stored pay less the stored straight-time rate x every stored hour
         -- (regular + overtime). Only rows with overtime hours and a stored rate; every other row is all straight time.
         sum(case when coalesce(h.overtime_hours, 0) > 0 and h.hourly_rate_snapshot is not null
                  then round(h.hourly_earnings, 2) - round(h.hourly_rate_snapshot * (coalesce(h.regular_hours, 0) + h.overtime_hours), 2)
                  else 0 end) as ot_premium
  from public.payroll_rep_hours h
  join public.payroll_periods p on p.id = h.payroll_period_id and p.org_id = h.org_id
  where h.hours_source = 'clock' and COALESCE(h.hourly_earnings, 0) > 0 and p.status <> 'cancelled'
  group by 1, 2
),
-- The clock labor of each pay week: exactly the clock lines the report shows as Labor (job clock lines on a live job of the
-- same company, visit labor), from cost. 0111 read job_cost_lines / visit_labor_costs here directly with no job / work-order
-- join; the rows are the same (job_id and work_order_id are foreign keys and visit rows are fenced to their visit's company).
clock_costed as (
  select org_id, week_ending, amount from cost where is_clock
),
-- Pay weeks and costed weeks side by side (UNION ALL, then grouped by company and week): a week with pay and no costed labor,
-- or costed labor and no clock pay yet (a week approved before its late time was costed, or hours still typed), still gets its
-- line, so per company
--   Overtime premium + Paid time not on a job or visit + clock labor on jobs and visits = clock-fed Hourly pay, always.
-- 0111 did this with a FULL OUTER JOIN on coalesce(org_id): same rows, but a report's org filter could not pass through it, so
-- every read scanned every company's pay and clock lines. Grouped by org_id, the filter is pushed into both sides (test E1).
-- NOT MATERIALIZED: read four times (two lines and burden_base); see cost above.
not_on_work as not materialized (
  select x.org_id, x.week_ending,
         sum(x.paid) - sum(x.ot_premium) - sum(x.costed) as amount,
         sum(x.ot_premium) as ot_premium
  from (select org_id, week_ending, paid, ot_premium, 0::numeric as costed from pay_weeks
        union all
        select org_id, week_ending, 0::numeric, 0::numeric, amount from clock_costed) x
  group by x.org_id, x.week_ending
),
-- Labor burden: the company's own % (orgs.settings.timeTracking.laborBurdenPercent, owners set it on the Time page) for payroll
-- taxes and workers comp on top of wages. Read the way readTimeTrackingSettings (lib/time-tracking.ts) reads it: a number (or a
-- numeric string) from 0 to 100, anything else = 0. Companies at 0 get no rows.
burden_pct as (
  select o.id as org_id, b.pct
  from public.orgs o
  cross join lateral (select o.settings -> 'timeTracking' -> 'laborBurdenPercent' as x) s
  cross join lateral (select case when jsonb_typeof(s.x) = 'number' then (s.x #>> '{}')::numeric
                                  when jsonb_typeof(s.x) = 'string' and btrim(s.x #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' then btrim(s.x #>> '{}')::numeric
                             end as raw) r
  cross join lateral (select case when r.raw between 0 and 100 then r.raw else 0 end as pct) b
  where b.pct > 0
),
-- Every clock wage line is burdened, and nothing else: clock labor on jobs and visits (on their division and day), the
-- overtime premium and the paid time not on a job or visit (No division, pay week end). Typed labor lines, subcontractors,
-- materials and the lender fee are not. So per company, total burden = % x clock-fed Hourly pay (to the cent per row).
burden_base as (
  select org_id, entry_date, division_key, division, amount from cost where is_clock
  union all
  select org_id, week_ending, '@none', 'No division', amount + ot_premium from not_on_work
),
lines as (
  select org_id, entry_date, division_key, division, '@revenue'::text as line_key, 'Revenue'::text as line, sum(amount) as revenue, 0::numeric as cost,
         0::numeric as uncosted_hours
  from rev
  group by org_id, entry_date, division_key, division

  union all
  select c.org_id, c.entry_date, c.division_key, c.division, c.code as line_key,
         coalesce(oc.label,
                  case c.code when 'materials' then 'Materials' when 'labor' then 'Labor' when 'sub' then 'Sub' when 'permit' then 'Permit'
                              when 'dump' then 'Dump' when 'equipment' then 'Equipment' when 'other' then 'Other' when 'lender_fee' then 'Lender fee'
                              else initcap(replace(c.code, '_', ' ')) end),
         0::numeric, sum(c.amount), 0::numeric
  from cost c
  left join public.org_cost_codes oc on oc.org_id = c.org_id and oc.code = c.code
  group by c.org_id, c.entry_date, c.division_key, c.division, c.code, oc.label

  union all
  select u.org_id, u.entry_date, u.division_key, u.division, '@uncosted', 'Crew hours not costed — no pay rate', 0::numeric, 0::numeric, round(sum(u.hours), 2)
  from uncosted u
  group by u.org_id, u.entry_date, u.division_key, u.division

  union all
  select n.org_id, n.week_ending, '@none', 'No division', '@ot_premium', 'Overtime premium', 0::numeric, n.ot_premium, 0::numeric
  from not_on_work n
  where n.ot_premium <> 0

  union all
  select n.org_id, n.week_ending, '@none', 'No division', '@not_on_work', 'Paid time not on a job or visit', 0::numeric, n.amount, 0::numeric
  from not_on_work n
  where n.amount <> 0

  union all
  select bb.org_id, bb.entry_date, bb.division_key, bb.division, '@burden', 'Labor burden (' || trim_scale(bp.pct)::text || '%)', 0::numeric,
         round(sum(bb.amount) * bp.pct / 100, 2), 0::numeric
  from burden_base bb
  join burden_pct bp on bp.org_id = bb.org_id
  group by bb.org_id, bb.entry_date, bb.division_key, bb.division, bp.pct
  having round(sum(bb.amount) * bp.pct / 100, 2) <> 0
)
select org_id,
       entry_date::text || '|' || division_key || '|' || line_key as pnl_id,
       -- order for the report: divisions by name with "No division" last; in each, Revenue first, then cost codes by name
       (case when division_key = '@none' then '1' else '0' end) || '|' || lower(division) || '|' || (case when line_key = '@revenue' then '0' else '1|' || lower(line) end) as sort_key,
       entry_date,
       division,
       line,
       division || ' · ' || line as division_line,
       revenue,
       cost,
       revenue - cost as profit,
       uncosted_hours
from lines
where org_id is not null;

-- Read through the API only (service role), like every other rpt_* view (202610220010).
revoke all on public.rpt_division_pnl from anon, authenticated;

comment on view public.rpt_division_pnl is 'Profit and loss rows by day, division (org_trades label, else No division) and line (Revenue, or a cost code). Revenue = billed (issued, no tax) from rpt_revenue; cost = live job_cost_lines + the job''s lender fee + crew time on visits with no job (visit_labor_costs) + Overtime premium and Paid time not on a job or visit (clock-fed hourly pay less clock-costed labor, per pay week) + Labor burden (the company''s % on every clock wage line). uncosted_hours = clocked hours with no pay rate. profit = revenue - cost.';
