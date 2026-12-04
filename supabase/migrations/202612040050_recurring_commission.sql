-- Recurring commission (Nathan, 2026-12-03): a pay-plan rule for the seller (and setter) of a service plan / package.
--   comp_plans.recurring_commission = { mode: percent | flat_per_payment | flat_per_sale, amount, months, setterAmount?, since? }
--   Blank = pays nothing. Lines are ordinary payroll_adjustments (kind 'recurring_commission', counted by PAY_LINE_SOURCES 'Adjustment':
--   no change to payroll_week_person_totals). Additive; the code answers "not ready" until this is applied. Apply BEFORE the code.
-- Rollback: drop function payroll_add_recurring_commission; restore the kind CHECK without 'recurring_commission';
--   alter table payroll_adjustments drop column service_plan_id, source_key, recurring_rule; alter table comp_plans drop column recurring_commission;
--   drop table recurring_commission_status; drop table recurring_commission_synced (both additive, service role only; the sweep and Pay this week treat a missing table as "nothing stored").
begin;

alter table public.comp_plans add column if not exists recurring_commission jsonb null;
do $$ begin
  alter table public.comp_plans add constraint comp_plans_recurring_commission_shape
    check (recurring_commission is null or jsonb_typeof(recurring_commission) = 'object');
exception when duplicate_object then null; end $$;

alter table public.payroll_adjustments
  add column if not exists service_plan_id uuid null references public.service_plans(id) on delete set null,
  add column if not exists source_key text null,
  add column if not exists recurring_rule jsonb null;
comment on column public.payroll_adjustments.source_key is 'kind recurring_commission: rc:<invoice id>:<plan id> — the group one invoice''s lines for one plan are summed over.';
comment on column public.payroll_adjustments.recurring_rule is 'kind recurring_commission: the rule the first line on this invoice was figured on; later changes to the invoice keep it.';
create index if not exists idx_payroll_adjustments_source_key on public.payroll_adjustments (org_id, source_key) where source_key is not null;

alter table public.payroll_adjustments drop constraint if exists payroll_adjustments_kind_check;
alter table public.payroll_adjustments add constraint payroll_adjustments_kind_check
  check (kind in ('fix', 'balance', 'chargeback', 'resplit', 'topup', 'commission_change', 'advance', 'advance_recovery', 'recurring_commission'));

-- p_lines: [{ user_id, plan_id, source_key, amount, reason, expected_prior, rule }] — expected_prior = the sum of this person's live
-- lines for that source_key when the app computed the delta. A mismatch (someone wrote meanwhile) = 40001, recompute.
create or replace function public.payroll_add_recurring_commission(p_org uuid, p_period uuid, p_actor uuid, p_lines jsonb)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_line jsonb;
  v_prior numeric;
  v_n integer := 0;
  v_key text;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 200 then
    raise exception 'payroll_add_recurring_commission: 1–200 lines' using errcode = '22023';
  end if;
  if not exists (select 1 from public.payroll_periods p where p.id = p_period and p.org_id = p_org and p.status = 'open') then
    raise exception 'payroll_add_recurring_commission: that week is not open' using errcode = '55006';
  end if;
  for v_key in select distinct x->>'source_key' from jsonb_array_elements(p_lines) x order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('recurring_commission:' || v_key, 0));
  end loop;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from public.users u where u.id = (v_line->>'user_id')::uuid and u.org_id = p_org)
       or not exists (select 1 from public.service_plans s where s.id = (v_line->>'plan_id')::uuid and s.org_id = p_org) then
      raise exception 'payroll_add_recurring_commission: person or plan not in this company' using errcode = '42501';
    end if;
    select coalesce(sum(a.amount), 0) into v_prior from public.payroll_adjustments a
     where a.org_id = p_org and a.source_key = v_line->>'source_key' and a.user_id = (v_line->>'user_id')::uuid
       and a.kind = 'recurring_commission' and a.status <> 'void'
       and not exists (select 1 from public.payroll_periods cp where cp.id = a.payroll_period_id and cp.status = 'cancelled');
    if round(v_prior, 2) is distinct from round(coalesce((v_line->>'expected_prior')::numeric, 0), 2) then
      raise exception 'payroll_add_recurring_commission: changed meanwhile — recompute' using errcode = '40001';
    end if;
    if round((v_line->>'amount')::numeric, 2) = 0 then continue; end if;
    insert into public.payroll_adjustments (org_id, payroll_period_id, user_id, amount, reason, kind, status, created_by, service_plan_id, source_key, recurring_rule)
    values (p_org, p_period, (v_line->>'user_id')::uuid, round((v_line->>'amount')::numeric, 2), left(btrim(v_line->>'reason'), 300),
            'recurring_commission', 'pending', p_actor, (v_line->>'plan_id')::uuid, v_line->>'source_key', v_line->'rule');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.payroll_add_recurring_commission(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_add_recurring_commission(uuid, uuid, uuid, jsonb) to service_role;

-- The sweep's last result, one row per company (lines still waiting, self-generated deals with a different setter). The daily run WRITES it;
-- Pay this week only READS it, so no page load ever sweeps. Service role only (RLS on, no policies, no grants).
create table if not exists public.recurring_commission_status (
  org_id uuid primary key references public.orgs(id) on delete cascade,
  pending integer not null default 0,
  conflicts text[] not null default '{}',
  waiting text null,
  ran_at timestamptz not null default now(),
  -- A run that hits its time budget stops and the next run resumes after `cursor` (the last invoice id it finished); null = start of a pass.
  cursor text null,
  completed_at timestamptz null,   -- when the last full pass finished
  stopped_early boolean not null default false,
  failed integer not null default 0, -- invoices (or the whole sweep) that errored in the last run
  last_error text null
);
alter table public.recurring_commission_status enable row level security;
revoke all on public.recurring_commission_status from public, anon, authenticated;

-- A settled invoice (paid in full, plan started, lines equal the target) is skipped by the sweep until its fingerprint (payments, plan,
-- invoice) changes. One small row per invoice; service role only.
create table if not exists public.recurring_commission_synced (
  org_id uuid not null references public.orgs(id) on delete cascade,
  invoice_id uuid not null references public.job_invoices(id) on delete cascade,
  fingerprint text not null,
  synced_at timestamptz not null default now(),
  primary key (org_id, invoice_id)
);
alter table public.recurring_commission_synced enable row level security;
revoke all on public.recurring_commission_synced from public, anon, authenticated;

commit;
