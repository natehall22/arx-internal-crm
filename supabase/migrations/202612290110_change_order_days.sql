-- Change orders: how many days the change adds, and who pays for it (home builders). NOT APPLIED: the owner approves it first.
--
-- IN PLAIN WORDS. Adds four blank columns to change orders:
--   added_days          how many work days the change adds (printed on the change order when it is filled in);
--   funding_payer_id    who pays for it, from the job's funding plan (office only, never printed);
--   days_applied_at     when a person confirmed the new finish date, so the days are only ever added once;
--   days_applied        how many work days they moved the schedule by (delays overlap, so it can be fewer, or 0).
-- EXISTING DATA: nothing is changed. Every existing change order keeps all four blank and reads and prints as it does today.
-- Commission, sale amount and signing rules are not touched.
--
-- Also one new function, apply_change_order_days, run when a person confirms: marks the days as added AND moves the schedule steps in one go, or does neither.
-- NEEDS 202612290100_funding_plan.sql first (funding_payer_id points at its payers).
-- ROLLBACK: drop function public.apply_change_order_days(uuid,uuid,uuid,uuid,integer,jsonb);
--           alter table public.job_change_orders drop column if exists added_days, drop column if exists funding_payer_id, drop column if exists days_applied_at, drop column if exists days_applied;

begin;
set local lock_timeout = '5s';

alter table public.job_change_orders add column if not exists added_days integer null check (added_days between 1 and 365);
alter table public.job_change_orders add column if not exists funding_payer_id uuid null references public.job_funding_payers(id) on delete set null;
alter table public.job_change_orders add column if not exists days_applied_at timestamptz null;
alter table public.job_change_orders add column if not exists days_applied integer null check (days_applied between 0 and 365);

-- p_moves: [{id, from, to}] worked out by lib/job-schedule.ts (work days, what waits on what). A step that moved since it was
-- read makes the whole thing answer 'stale' and change nothing; the caller reads again.
create or replace function public.apply_change_order_days(p_org uuid, p_job uuid, p_co uuid, p_user uuid, p_days integer, p_moves jsonb) returns text
language plpgsql set search_path = public, pg_temp as $$
declare
  c public.job_change_orders%rowtype;
  x jsonb;
begin
  -- The change order must be this job's own: on it, or saved on its project before the job existed (the rule the screen uses).
  select o.* into c from public.job_change_orders o where o.id = p_co and o.org_id = p_org
    and (o.job_id = p_job or (o.job_id is null and o.project_id = (select j.project_id from public.production_jobs j where j.id = p_job and j.org_id = p_org))) for update of o;
  if not found then raise exception 'change_order_not_found' using errcode = 'P0002'; end if;
  if c.status <> 'completed' or c.added_days is null then return 'nothing'; end if;
  if c.days_applied_at is not null then return 'already'; end if;
  if p_days is null or p_days < 0 or p_days > 365 then raise exception 'bad_input' using errcode = '22023'; end if;
  perform 1 from public.job_stages where job_id = p_job and org_id = p_org order by id for update;
  for x in select * from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) loop
    perform 1 from public.job_stages where id = (x->>'id')::uuid and job_id = p_job and org_id = p_org and start_date = (x->>'from')::date and done_at is null;
    if not found then return 'stale'; end if;
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) loop
    update public.job_stages set start_date = (x->>'to')::date, updated_at = now() where id = (x->>'id')::uuid and org_id = p_org;
  end loop;
  update public.job_change_orders set days_applied_at = now(), days_applied = p_days where id = p_co;
  insert into public.production_job_changes (org_id, job_id, changed_by, source, changes)
  values (p_org, p_job, p_user, 'schedule', jsonb_build_array(jsonb_build_object('field', 'change_order_days', 'label', c.co_number || ' added days', 'old', null,
    'new', case when p_days = 0 then 'Schedule left as it was' else 'Schedule moved ' || p_days || case when p_days = 1 then ' work day' else ' work days' end end)));
  return 'applied';
end $$;
revoke all on function public.apply_change_order_days(uuid, uuid, uuid, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.apply_change_order_days(uuid, uuid, uuid, uuid, integer, jsonb) to service_role;

commit;
