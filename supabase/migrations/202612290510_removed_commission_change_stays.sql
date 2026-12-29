-- A commission change line an owner removed stays removed.
--   payroll_add_commission_changes checks "base covered so far" before it writes. A removed line (status 'void') was left out of that
--   sum, so the next payment on the job wrote the same line again. The app (lib/payroll-commission-change.ts) now counts removed lines
--   as covered and says so in a new key, `expected_covered`; this version checks that key.
--   Safe in either order. App without the key (the version before) = the old check, unchanged. New app on the old function = it also
--   sends `expected_prior` (live lines only), which the old function checks; the removed line stays removed there too. What only this
--   version catches: a line written AND removed by somebody else between the app's read and its write.
--   Also: "the base changed meanwhile" is answered as PT409, not 40001. The API in front of Postgres (PostgREST) repeats a call that
--   failed with 40001 by itself, with the same numbers, so two syncs at once never got an answer and never recomputed.
--   (The app before this one does not know PT409: it marks the job for the morning retry, which writes the line.)
-- One function replaced (same signature, search_path and grants); no table, column or row touched.
-- Rollback: run the payroll_add_commission_changes block of 202611120030_hourly_billing.sql again.
begin;

-- p_lines: [{ user_id, amount, base_delta, reason, expected_covered, expected_prior }] — what the app read when it figured the line:
-- expected_covered = the sum of base_delta of ALL this person's commission_change lines on the job, removed ones too;
-- expected_prior = the same without the removed ones (checked only when expected_covered is missing). Returns the lines written.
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
    if (v_line ? 'expected_covered' and v_covered is distinct from (v_line->>'expected_covered')::numeric)
       or (not (v_line ? 'expected_covered') and v_live is distinct from coalesce((v_line->>'expected_prior')::numeric, 0)) then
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
