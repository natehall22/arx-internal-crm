-- A commission change line an owner removed stays removed.
--   The app (lib/payroll-commission-change.ts) figures the next line from every line on the job: the live ones and the ones an owner
--   removed (status 'void'). This function refuses a line figured from lines that changed meanwhile. It only looked at the live ones, so
--   a line written AND removed by somebody else between the app's read and its write went unseen. The app now also sends
--   `expected_covered` (all lines) next to `expected_prior` (live lines), and both are checked.
--   Safe in either order. App without the new key (the version before) = the old check, unchanged. New app on the old function = the old
--   function reads `expected_prior` and ignores the new key.
--   Also: "the base changed meanwhile" is answered as PT409, not 40001. The API in front of Postgres (PostgREST) repeats a call that
--   failed with 40001 by itself, with the same numbers, so two syncs at once never got an answer and never recomputed.
--   (The app before this one does not know PT409: it marks the job for the morning retry, which writes the line.)
--   And payroll_adjustments.removed_at: when a line was removed. "Raise and its take-back both removed" and "raise removed, then a real drop
--   removed" are the same two rows, and owe different money when the base drops again; the time a line was removed says whether it still
--   stood when the next one was written, and so which part of the base that one covered. The database fills it (a trigger, the
--   database's clock), so every version of the app does. Lines removed before this have none and behave as before.
-- One nullable column, one trigger, one function replaced (same signature, search_path and grants); no row touched.
-- Rollback: drop trigger trg_payroll_adjustment_removed_at on payroll_adjustments; drop function payroll_adjustment_removed_at();
--   alter table payroll_adjustments drop column removed_at; run the payroll_add_commission_changes block of 202611120030_hourly_billing.sql again.
begin;
set local lock_timeout = '5s';

alter table public.payroll_adjustments add column if not exists removed_at timestamptz null;
comment on column public.payroll_adjustments.removed_at is 'When the line was removed (status void). Filled by the database; null = not removed, or removed before 202612290510.';

create or replace function public.payroll_adjustment_removed_at() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status <> 'void' then new.removed_at := null;
  elsif old.status <> 'void' then new.removed_at := clock_timestamp(); -- not now(): that is when the transaction began, which can be before a line written meanwhile
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_adjustment_removed_at() from public, anon, authenticated;
drop trigger if exists trg_payroll_adjustment_removed_at on public.payroll_adjustments;
create trigger trg_payroll_adjustment_removed_at before update of status on public.payroll_adjustments
  for each row execute function public.payroll_adjustment_removed_at();

-- p_lines: [{ user_id, amount, base_delta, reason, expected_prior, expected_covered }] — what the app read when it figured the line, as sums
-- of base_delta over this person's commission_change lines on the job: expected_prior = the live lines, expected_covered = all of them,
-- removed ones too (not checked when missing). Returns the number of lines written.
create or replace function public.payroll_add_commission_changes(
  p_org uuid, p_job uuid, p_period uuid, p_source_period uuid, p_actor uuid, p_lines jsonb
) returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_line jsonb;
  v_covered numeric;
  v_live numeric;
  v_n integer := 0;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then
    raise exception 'payroll_add_commission_changes: 1–100 lines' using errcode = '22023';
  end if;
  if not exists (select 1 from public.production_jobs j where j.id = p_job and j.org_id = p_org) then
    raise exception 'payroll_add_commission_changes: job not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.payroll_periods p where p.id = p_period and p.org_id = p_org and p.status = 'open') then
    raise exception 'payroll_add_commission_changes: that week is not open' using errcode = '55006';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('commission_change:' || p_job::text, 0));
  for v_line in select * from jsonb_array_elements(p_lines) loop
    select coalesce(sum(a.base_delta), 0), coalesce(sum(a.base_delta) filter (where a.status <> 'void'), 0)
      into v_covered, v_live
      from public.payroll_adjustments a
     where a.org_id = p_org and a.job_id = p_job and a.user_id = (v_line->>'user_id')::uuid
       and a.kind = 'commission_change';
    if v_live is distinct from coalesce((v_line->>'expected_prior')::numeric, 0)
       or (v_line ? 'expected_covered' and v_covered is distinct from (v_line->>'expected_covered')::numeric) then
      raise exception 'payroll_add_commission_changes: the base changed meanwhile — recompute' using errcode = 'PT409';
    end if;
    if not exists (select 1 from public.users u where u.id = (v_line->>'user_id')::uuid and u.org_id = p_org) then
      raise exception 'payroll_add_commission_changes: person not in this company' using errcode = '42501';
    end if;
    insert into public.payroll_adjustments (org_id, payroll_period_id, user_id, job_id, amount, reason, kind, status, source_period_id, created_by, base_delta)
    values (p_org, p_period, (v_line->>'user_id')::uuid, p_job, round((v_line->>'amount')::numeric, 2), left(btrim(v_line->>'reason'), 300),
            'commission_change', 'pending', p_source_period, p_actor, round((v_line->>'base_delta')::numeric, 2));
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.payroll_add_commission_changes(uuid, uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_add_commission_changes(uuid, uuid, uuid, uuid, uuid, jsonb) to service_role;

commit;
