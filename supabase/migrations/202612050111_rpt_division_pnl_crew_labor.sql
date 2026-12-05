-- Reports: Profit by division now carries crew labor on visits with no job, clocked hours with no pay rate, and the crew pay
-- the clock fed to payroll that no job or visit carries. Replaces rpt_division_pnl (202611300150; the live definition was
-- compared with pg_get_viewdef on 2026-12-04 and matches that file). Same columns in the same order, plus ONE new column at the
-- end (uncosted_hours), which CREATE OR REPLACE VIEW allows.
--
-- RELEASE ORDER (the one order): 202612050110_visit_labor_costs -> 202612050111 (this file) -> deploy the code.
--   This view reads 0110's visit_labor_costs and time_unpriced_seconds, so it fails without 0110. The code's report reads this
--   file's uncosted_hours (the runner reads without it until this is applied: a safety net, not a second order).
--
-- New lines:
--   * 'Labor' on a visit's division: visit_labor_costs.amount on its work day (the feed costs a visit only when it has no job,
--     so a visit on a job is never counted twice). Division = coalesce(service_plans.trade, work_orders.trade) -> org_trades,
--     the revenue side's rule, so revenue and labor of a visit share a line.
--   * 'Crew hours not costed — no pay rate': revenue 0, cost 0, uncosted_hours = clocked hours of people with no pay rate
--     (job lines' time_unpriced_seconds and visits' unpriced_seconds), on the job's / visit's division and day.
--   * 'Crew time not on work' under No division, dated the PAY WEEK's end (pay is per pay week, not per day): the hourly pay
--     the clock fed to payroll (Hourly pay-line source, clock rows only) minus the labor the clock costed to jobs and visits
--     in that pay week. Includes paid shop / drive time and the overtime premium. Can be negative for a week whose late time
--     was paid in the next open week (the cost stays on the week it was worked). Pay and cost weeks are FULL OUTER joined, so
--     sum(Crew time not on work) + clock labor = clock-fed Hourly pay for any set of whole weeks. A pay week that crosses a
--     quarter end puts all of its Crew time not on work in the quarter of its last day.
-- Companies with no clock time (ARX) get no new rows.
--
-- Rollback: re-apply 202611300150_rpt_division_pnl.sql after DROP VIEW public.rpt_division_pnl (a column cannot be removed by
-- CREATE OR REPLACE).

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
cost as (
  select l.org_id,
         coalesce(l.incurred_on, arx_private.org_date(l.org_id, l.created_at))::date as entry_date,
         coalesce(tr.slug, '@none') as division_key,
         case when tr.slug is null then 'No division' when tr.label = 'No division' then 'No division (trade)' else tr.label end as division,
         coalesce(nullif(btrim(l.cost_code), ''),
                  case l.cost_type when 'material' then 'materials' when 'labor' then 'labor' when 'subcontractor' then 'sub'
                                   when 'permit' then 'permit' else 'other' end) as code,
         l.amount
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
         j.dealer_fee_amount
  from public.production_jobs j
  left join public.org_trades tr on tr.org_id = j.org_id and tr.slug = j.job_type
  where j.status <> 'cancelled' and coalesce(j.dealer_fee_amount, 0) <> 0

  union all
  -- Crew time on a visit with no job (visit_labor_costs, written by the time clock feed), on the day it was worked. Division =
  -- the visit's plan trade, else the visit's own trade: the revenue side's rule (rpt_revenue service lines), then the same
  -- label -> division step as rev above, so the visit's revenue and its labor land on the same division line.
  select v.org_id, v.work_date, coalesce(t.slug, '@none'),
         case when t.slug is null then 'No division' when t.label = 'No division' then 'No division (trade)' else t.label end,
         'labor', v.amount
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
  select h.org_id, arx_private.org_date(h.org_id, p.cutoff_at) as week_ending, sum(round(h.hourly_earnings, 2)) as paid
  from public.payroll_rep_hours h
  join public.payroll_periods p on p.id = h.payroll_period_id and p.org_id = h.org_id
  where h.hours_source = 'clock' and COALESCE(h.hourly_earnings, 0) > 0 and p.status <> 'cancelled'
  group by 1, 2
),
clock_costed as (
  select l.org_id, l.time_week_ending as week_ending, l.amount
  from public.job_cost_lines l
  where l.source = 'time_entries' and l.status = 'active' and l.deleted_at is null and l.time_week_ending is not null
  union all
  select v.org_id, v.week_ending, v.amount from public.visit_labor_costs v
),
costed_weeks as (
  select org_id, week_ending, sum(amount) as costed from clock_costed group by 1, 2
),
-- Full outer join: a week with pay and no costed labor, or costed labor and no clock pay yet (a week approved before its late
-- time was costed, or hours still typed), still gets its line, so per company
--   sum(Crew time not on work) + sum(clock labor on jobs and visits) = sum(clock-fed Hourly pay) always holds.
not_on_work as (
  select coalesce(pw.org_id, cw.org_id) as org_id, coalesce(pw.week_ending, cw.week_ending) as week_ending,
         coalesce(pw.paid, 0) - coalesce(cw.costed, 0) as amount
  from pay_weeks pw
  full outer join costed_weeks cw on cw.org_id = pw.org_id and cw.week_ending = pw.week_ending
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
  select n.org_id, n.week_ending, '@none', 'No division', '@not_on_work', 'Crew time not on work', 0::numeric, n.amount, 0::numeric
  from not_on_work n
  where n.amount <> 0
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

comment on view public.rpt_division_pnl is 'Profit and loss rows by day, division (org_trades label, else No division) and line (Revenue, or a cost code). Revenue = billed (issued, no tax) from rpt_revenue; cost = live job_cost_lines + the job''s lender fee + crew time on visits with no job (visit_labor_costs) + Crew time not on work (clock-fed hourly pay less clock-costed labor, per pay week). uncosted_hours = clocked hours with no pay rate. profit = revenue - cost.';
