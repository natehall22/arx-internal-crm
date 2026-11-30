-- Reports: insurance claims. Two datasets (lib/reporting/catalog.ts: insurance_claims, insurance_stage_history), both only for companies with
-- the `insurance` feature on (lib/org-features.ts FEATURE_REPORT_DATASETS). A new pair of views; no existing view is changed.
-- Needs 202612010130 (job_insurance_stage_log, job_insurance_claims, job_claim_invoices), 202611230010 (arx_private.org_date) and the latest rpt_jobs (202611240020; balance_due = THE collection rule).
--
--   rpt_insurance_claims        one row per insurance job (cancelled jobs left out): its stage, how long it has been there, the insurer,
--                               the money the carrier / homeowner still owes, and supplement requested vs approved.
--   rpt_insurance_stage_history one row per stay in a stage (from the stage log): entered, left, days. A stay with no end is the current one.
--
-- The money columns are in dollars (like rpt_jobs). They are 'money' columns in the catalog, so only people with reports:financials see them.
-- "Owed" follows lib/insurance-claims/rules.ts claimMoney: a live (not void) stage invoice owes its total less what was applied to it;
-- a step with no invoice yet owes what the claim says is expected (ACV, supplement, depreciation = the job's amounts, deductible = the claim's);
-- a claim at 'fully_collected', or a job that is paid in full by THE collection rule (rpt_jobs.balance_due within $0.05, or a super admin's
-- forced paid-in-full), owes nothing; and no combination of steps owes more than the job still has to collect (rpt_jobs.balance_due: every payment
-- and every non-claim invoice on the job is already in it). The cap is applied in payment order ACV, deductible, supplement, final.
-- Carrier = ACV + supplement + depreciation; homeowner = deductible. Change one, change both.
-- Days are counted on the company's day (arx_private.org_date), not the server's.
-- Days before the stage log existed are not known: rows from the seed (source 'seed') start counting on the day the log began (is_tracked = false).
--
-- Rollback: drop view if exists public.rpt_insurance_stage_history; drop view if exists public.rpt_insurance_claims;

create or replace view public.rpt_insurance_claims with (security_invoker = true) as
select
  j.id as job_id,
  j.org_id,
  j.job_number,
  j.status as job_status,
  case j.insurance_stage
    when 'contingency_signed' then 'Contingency signed'
    when 'claim_filed' then 'Claim filed'
    when 'claim_approved' then 'Claim approved'
    when 'acv_received' then 'ACV received'
    when 'job_complete' then 'Job complete'
    when 'depreciation_filed' then 'Depreciation filed'
    when 'depreciation_received' then 'Depreciation received'
    when 'supplements_filed' then 'Supplements filed'
    when 'fully_collected' then 'Fully collected'
    else 'No stage' end as stage,
  case j.insurance_stage
    when 'contingency_signed' then 1 when 'claim_filed' then 2 when 'claim_approved' then 3 when 'acv_received' then 4
    when 'job_complete' then 5 when 'depreciation_filed' then 6 when 'depreciation_received' then 7 when 'supplements_filed' then 8
    when 'fully_collected' then 9 else 0 end as stage_sort,
  coalesce(nullif(btrim(j.insurance_company), ''), 'Not entered') as insurer,
  coalesce(arx_private.org_date(j.org_id, lg.entered_at), j.sale_date::date) as stage_entered_on,
  case when j.insurance_stage is null then null
       else greatest(0, arx_private.org_date(j.org_id, now()) - coalesce(arx_private.org_date(j.org_id, lg.entered_at), j.sale_date::date)) end as days_in_stage,
  (lg.source is not null and lg.source <> 'seed') as is_tracked,
  coalesce(j.acv_amount, 0) as acv,
  coalesce(j.depreciation_amount, 0) as depreciation,
  coalesce(j.supplement_amount, 0) as supplement_approved,
  coalesce(c.supplement_requested_cents, 0)::numeric / 100.0 as supplement_requested,
  coalesce(o.carrier_owed, 0) as carrier_outstanding,
  coalesce(o.homeowner_owed, 0) as homeowner_outstanding,
  case c.mortgage_check_status
    when 'received' then 'Check received'
    when 'sent_for_endorsement' then 'Sent for endorsement'
    when 'endorsed' then 'Endorsed'
    when 'deposited' then 'Deposited'
    else null end as mortgage_check
from public.production_jobs j
left join public.job_insurance_claims c on c.job_id = j.id
left join lateral (
  select l.entered_at, l.source
  from public.job_insurance_stage_log l
  where l.job_id = j.id and l.to_stage is not distinct from j.insurance_stage
  order by l.entered_at desc
  limit 1
) lg on true
left join public.rpt_jobs rj on rj.job_id = j.id
left join lateral (
  select
    sum(case when k.kind in ('acv', 'supplement', 'final') then k.owed_capped else 0 end) as carrier_owed,
    sum(case when k.kind = 'deductible' then k.owed_capped else 0 end) as homeowner_owed
  from (
    select r.kind,
           case when j.insurance_stage = 'fully_collected'
                  or (j.allow_close_with_balance is true and j.close_balance_by is not null)
                  or coalesce((case when coalesce(j.sale_amount, 0) > 0 then rj.balance_due end), 1) <= 0.05 then 0
                else greatest(0, least(r.owed, coalesce((case when coalesce(j.sale_amount, 0) > 0 then rj.balance_due end), r.owed) - coalesce(sum(r.owed) over (order by r.ord rows between unbounded preceding and 1 preceding), 0)))
           end as owed_capped
    from (
      select x.kind, x.ord,
             case when i.id is not null and i.status <> 'void'
                  then greatest(i.total_cents - coalesce(ap.applied, 0), 0)::numeric / 100.0
                  else coalesce(x.expected, 0) end as owed
      from (values
        ('acv'::text, 1, coalesce(j.acv_amount, 0)::numeric),
        ('deductible'::text, 2, coalesce(c.deductible_cents, 0)::numeric / 100.0),
        ('supplement'::text, 3, coalesce(j.supplement_amount, 0)::numeric),
        ('final'::text, 4, coalesce(j.depreciation_amount, 0)::numeric)
      ) as x(kind, ord, expected)
      left join public.job_claim_invoices ci on ci.job_id = j.id and ci.kind = x.kind
      left join public.job_invoices i on i.id = ci.invoice_id
      left join lateral (select sum(ip.applied_cents) as applied from public.invoice_payments ip where ip.invoice_id = i.id) ap on true
    ) r
  ) k
) o on true
where j.job_source = 'insurance' and j.status <> 'cancelled';

create or replace view public.rpt_insurance_stage_history with (security_invoker = true) as
with stays as (
  select l.id, l.org_id, l.job_id, l.to_stage, l.entered_at, l.source,
         lead(l.entered_at) over (partition by l.job_id order by l.entered_at, l.id) as left_at
  from public.job_insurance_stage_log l
)
select
  s.id as stay_id,
  s.org_id,
  j.job_number,
  coalesce(nullif(btrim(j.insurance_company), ''), 'Not entered') as insurer,
  case s.to_stage
    when 'contingency_signed' then 'Contingency signed'
    when 'claim_filed' then 'Claim filed'
    when 'claim_approved' then 'Claim approved'
    when 'acv_received' then 'ACV received'
    when 'job_complete' then 'Job complete'
    when 'depreciation_filed' then 'Depreciation filed'
    when 'depreciation_received' then 'Depreciation received'
    when 'supplements_filed' then 'Supplements filed'
    when 'fully_collected' then 'Fully collected'
    else 'No stage' end as stage,
  case s.to_stage
    when 'contingency_signed' then 1 when 'claim_filed' then 2 when 'claim_approved' then 3 when 'acv_received' then 4
    when 'job_complete' then 5 when 'depreciation_filed' then 6 when 'depreciation_received' then 7 when 'supplements_filed' then 8
    when 'fully_collected' then 9 else 0 end as stage_sort,
  arx_private.org_date(s.org_id, s.entered_at) as entered_on,
  arx_private.org_date(s.org_id, s.left_at) as left_on,
  greatest(0, (coalesce(arx_private.org_date(s.org_id, s.left_at), arx_private.org_date(s.org_id, now())) - arx_private.org_date(s.org_id, s.entered_at)))::integer as days_in_stage,
  (s.left_at is null) as is_current,
  (s.source <> 'seed') as is_tracked
from stays s
join public.production_jobs j on j.id = s.job_id
where s.to_stage is not null and j.job_source = 'insurance' and j.status <> 'cancelled';

revoke all on public.rpt_insurance_claims from anon, authenticated;
revoke all on public.rpt_insurance_stage_history from anon, authenticated;
