-- Funding plan: who pays for a job, and in what pieces (home builders). NOT APPLIED: the owner approves it first.
--
-- IN PLAIN WORDS. Adds two new, empty lists to the database:
--   1. job_funding_payers: who pays on one job (buyer, bank, investor, the company's own money), the loan number, the percent
--      held back, and whether the bank pays us or pays the client.
--   2. job_funding_lines: the pieces the contract is paid in (deposit, draws, change orders, held money given back, final).
-- and one blank column on invoices, funding_line_id: which piece an invoice bills.
-- EXISTING DATA: nothing is changed, moved or filled in. Every existing invoice keeps a blank funding_line_id. No existing
-- function, view, trigger or access rule is touched. Only a company with the "Funding plan" switch on ever writes here.
--
-- NEEDS 202612230010 (create_job_invoice_checked) FIRST: a funding invoice is made by that ONE invoice writer, so it still
-- refuses to bill past the contract. The check below stops this file, with nothing done, if that one has not run.
--
-- RULES THE DATABASE ITSELF KEEPS (all writes go through the funding_* functions; each locks the job row, so two people
-- acting at once take turns, and each leaves one line in the job's history):
--   * a line has at most ONE invoice that is not void;
--   * billed / paid are never stored: they are read from the invoice (lib/funding/plan.ts);
--   * amount billed = the line's amount minus the amount held, in whole cents, so billed + held is always exactly the line;
--   * the bank approves less: the line becomes the approved amount and the rest becomes its own line (nothing is lost);
--   * held money released is its own line and can never add up to more than is held;
--   * a cancelled job and a job billed by the hour take no changes;
--   * sale_amount, commission, payments and paid-in-full are never written here.
--
-- ACCESS: row level security on, no policies, nothing granted to signed-in users: server only, like job_budget_lines.
-- ROLLBACK: supabase/rollbacks/202612290100_funding_plan_rollback.sql

begin;
set local lock_timeout = '5s';

do $$ begin
  if to_regprocedure('public.create_job_invoice_checked(uuid,uuid,text,integer,text,text,date,uuid,text,text,boolean,boolean,boolean)') is null then
    raise exception 'Run migration 202612230010_job_invoice_cover_guard.sql first: the funding plan makes its invoices through it';
  end if;
end $$;

create table if not exists public.job_funding_payers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id) on delete cascade,
  kind text not null check (kind in ('buyer', 'bank', 'investor', 'own_money')),
  name text not null check (length(btrim(name)) between 1 and 120),
  contact_name text null check (contact_name is null or length(contact_name) <= 120),
  contact_email text null check (contact_email is null or length(contact_email) <= 200),
  contact_phone text null check (contact_phone is null or length(contact_phone) <= 40),
  loan_number text null check (loan_number is null or length(loan_number) <= 60),
  -- Percent held back, in hundredths of a percent (1000 = 10%).
  held_bps integer not null default 0 check (held_bps between 0 and 5000),
  -- 'client' = the bank releases the money to the client, who then pays us.
  pays text not null default 'us' check (pays in ('us', 'client')),
  version integer not null default 1,
  create_key text null,
  removed_at timestamptz null,
  created_by uuid null references public.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default now()
);
create index if not exists job_funding_payers_job_idx on public.job_funding_payers (org_id, job_id);
create unique index if not exists job_funding_payers_key_uidx on public.job_funding_payers (job_id, create_key) where create_key is not null;
alter table public.job_funding_payers enable row level security;
revoke all on public.job_funding_payers from anon, authenticated;

create table if not exists public.job_funding_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id) on delete cascade,
  -- A payer is only ever marked removed. No "on delete restrict": deleting a whole job takes its payers and lines together.
  payer_id uuid not null references public.job_funding_payers(id),
  kind text not null check (kind in ('deposit', 'draw', 'change_order', 'final', 'release', 'other')),
  label text not null check (length(btrim(label)) between 1 and 120),
  amount_cents integer not null check (amount_cents > 0),
  -- NULL = follows the payer's percent. Set when the line is asked for or billed, so a later change of percent never moves it.
  held_cents integer null check (held_cents is null or (held_cents >= 0 and held_cents < amount_cents)),
  -- The step on the job's schedule (job_stages.stage_key). Kept by key: replacing a schedule must not break the plan.
  stage_key text null check (stage_key is null or length(stage_key) <= 40),
  change_order_id uuid null references public.job_change_orders(id) on delete set null,
  -- 'release' lines only: whose held money this gives back (the payer of the line may be someone else).
  held_from_payer_id uuid null references public.job_funding_payers(id),
  -- The rest of a line the bank approved less for.
  split_from_id uuid null references public.job_funding_lines(id) on delete set null,
  -- Made from an invoice that existed before the plan: may be taken off the plan again (the invoice stays).
  adopted boolean not null default false,
  -- What was asked for and what was approved, before held money. Kept as they were said: amount_cents is the plan and may change.
  asked_cents integer null check (asked_cents is null or asked_cents > 0),
  approved_cents integer null check (approved_cents is null or approved_cents > 0),
  asked_on date null,
  asked_by uuid null references public.users(id) on delete set null,
  approved_on date null,
  approved_by uuid null references public.users(id) on delete set null,
  -- The invoice was paid short: who owes the rest.
  short_payer_id uuid null references public.job_funding_payers(id),
  sort_order integer not null default 0,
  version integer not null default 1,
  create_key text null,
  removed_at timestamptz null,
  created_by uuid null references public.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default now(),
  check (approved_on is null or asked_on is not null),
  check ((kind = 'release') = (held_from_payer_id is not null))
);
create index if not exists job_funding_lines_job_idx on public.job_funding_lines (org_id, job_id);
create index if not exists job_funding_lines_payer_idx on public.job_funding_lines (payer_id);
create index if not exists job_funding_lines_co_idx on public.job_funding_lines (change_order_id) where change_order_id is not null;
create unique index if not exists job_funding_lines_key_uidx on public.job_funding_lines (job_id, create_key) where create_key is not null;
alter table public.job_funding_lines enable row level security;
revoke all on public.job_funding_lines from anon, authenticated;

alter table public.job_invoices add column if not exists funding_line_id uuid null references public.job_funding_lines(id) on delete set null;
comment on column public.job_invoices.funding_line_id is 'The funding plan line this invoice bills (job_funding_lines). NULL = not part of a plan.';
create unique index if not exists job_invoices_funding_line_uidx on public.job_invoices (funding_line_id) where funding_line_id is not null and status <> 'void';

-- ---------------------------------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------------------------------

-- Locks the job (every funding change and create_job_invoice_checked take the same lock, so they never overlap) and refuses
-- a job that takes no funding changes.
create or replace function public.funding_lock_job(p_org uuid, p_job uuid) returns public.production_jobs
language plpgsql set search_path = public, pg_temp as $$
declare v public.production_jobs%rowtype;
begin
  select * into v from public.production_jobs where id = p_job and org_id = p_org for update;
  if not found then raise exception 'job_not_found' using errcode = 'P0002'; end if;
  if v.status::text = 'cancelled' then raise exception 'job_cancelled' using errcode = 'P0001'; end if;
  if v.billing_mode is not distinct from 'time_materials' then raise exception 'hourly_job' using errcode = 'P0001'; end if;
  return v;
end $$;

-- One line of job history. Amounts and typed reasons go in the change itself, which people without money access never see.
create or replace function public.funding_log(p_org uuid, p_job uuid, p_user uuid, p_label text, p_old text, p_new text) returns void
language sql set search_path = public, pg_temp as $$
  insert into public.production_job_changes (org_id, job_id, changed_by, source, changes)
  values (p_org, p_job, p_user, 'billing', jsonb_build_array(jsonb_build_object('field', 'funding_plan', 'label', left('Funding: ' || p_label, 160), 'old', p_old, 'new', left(p_new, 600))));
$$;

create or replace function public.funding_money(p_cents bigint) returns text language sql immutable set search_path = public, pg_temp as $$
  select to_char(p_cents / 100.0, 'FM$999,999,999,990.00');
$$;

-- Percent held on an amount: half a cent rounds up. The ONE rounding; mirrored by heldFor() in lib/funding/plan.ts.
create or replace function public.funding_held_for(p_kind text, p_amount integer, p_bps integer) returns integer language sql immutable set search_path = public, pg_temp as $$
  select case when p_kind in ('draw', 'change_order', 'other') then ((p_amount::bigint * p_bps + 5000) / 10000)::integer else 0 end;
$$;

create or replace function public.funding_get_payer(p_org uuid, p_job uuid, p_payer uuid) returns public.job_funding_payers
language plpgsql set search_path = public, pg_temp as $$
declare v public.job_funding_payers%rowtype;
begin
  select * into v from public.job_funding_payers where id = p_payer and org_id = p_org and job_id = p_job and removed_at is null;
  if not found then raise exception 'payer_not_found' using errcode = 'P0002'; end if;
  return v;
end $$;

-- p_version NULL = not checked. Otherwise the line must still be as the person saw it.
create or replace function public.funding_get_line(p_org uuid, p_job uuid, p_line uuid, p_version integer) returns public.job_funding_lines
language plpgsql set search_path = public, pg_temp as $$
declare v public.job_funding_lines%rowtype;
begin
  select * into v from public.job_funding_lines where id = p_line and org_id = p_org and job_id = p_job and removed_at is null for update;
  if not found then raise exception 'line_not_found' using errcode = 'P0002'; end if;
  if p_version is not null and v.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  return v;
end $$;

create or replace function public.funding_live_invoice(p_line uuid) returns public.job_invoices
language sql stable set search_path = public, pg_temp as $$
  select * from public.job_invoices where funding_line_id = p_line and status <> 'void' limit 1;
$$;

-- What a payer still holds and nobody has asked back yet: held on billed lines, less every line giving it back.
create or replace function public.funding_held_left(p_job uuid, p_payer uuid, p_except uuid default null) returns bigint
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select sum(l.held_cents) from public.job_funding_lines l
                    where l.job_id = p_job and l.payer_id = p_payer and l.removed_at is null and l.kind <> 'release'
                      and exists (select 1 from public.job_invoices i where i.funding_line_id = l.id and i.status <> 'void')), 0)
       - coalesce((select sum(r.amount_cents) from public.job_funding_lines r
                    where r.job_id = p_job and r.held_from_payer_id = p_payer and r.removed_at is null and r.id is distinct from p_except), 0);
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Payers
-- ---------------------------------------------------------------------------------------------------------------------------

-- Add (p_payer null) or change a payer. p_fields: kind, name, contact_name, contact_email, contact_phone, loan_number, held_bps, pays.
create or replace function public.funding_save_payer(p_org uuid, p_job uuid, p_user uuid, p_payer uuid, p_version integer, p_fields jsonb, p_key text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_payers%rowtype;
  o public.job_funding_payers%rowtype;
begin
  perform public.funding_lock_job(p_org, p_job);
  if p_payer is null then
    if p_key is not null then
      select * into v from public.job_funding_payers where job_id = p_job and create_key = p_key;
      if found then return jsonb_build_object('payer_id', v.id, 'duplicate', true); end if;
    end if;
    if (select count(*) from public.job_funding_payers where job_id = p_job and removed_at is null) >= 12 then raise exception 'too_many' using errcode = 'P0001'; end if;
    insert into public.job_funding_payers (org_id, job_id, kind, name, contact_name, contact_email, contact_phone, loan_number, held_bps, pays, create_key, created_by)
    values (p_org, p_job, p_fields->>'kind', btrim(p_fields->>'name'), nullif(btrim(p_fields->>'contact_name'), ''), nullif(btrim(p_fields->>'contact_email'), ''),
            nullif(btrim(p_fields->>'contact_phone'), ''), nullif(btrim(p_fields->>'loan_number'), ''), coalesce((p_fields->>'held_bps')::integer, 0), coalesce(p_fields->>'pays', 'us'), p_key, p_user)
    returning * into v;
    perform public.funding_log(p_org, p_job, p_user, v.name, null, 'Added as ' || replace(v.kind, '_', ' ') || case when v.held_bps > 0 then ', holds ' || (v.held_bps / 100.0)::float8 || '%' else '' end);
    return jsonb_build_object('payer_id', v.id, 'duplicate', false);
  end if;

  o := public.funding_get_payer(p_org, p_job, p_payer);
  if p_version is not null and o.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  -- Own money is never invoiced, so a payer with an invoice cannot become it (and the other way round would bill nothing twice).
  if (p_fields ? 'kind') and p_fields->>'kind' is distinct from o.kind and exists (
    select 1 from public.job_funding_lines l where l.payer_id = o.id and l.removed_at is null and (l.asked_on is not null or exists (select 1 from public.job_invoices i where i.funding_line_id = l.id and i.status <> 'void'))
  ) then raise exception 'payer_in_use' using errcode = 'P0001'; end if;
  update public.job_funding_payers set
    kind = case when p_fields ? 'kind' then p_fields->>'kind' else kind end,
    name = case when p_fields ? 'name' then btrim(p_fields->>'name') else name end,
    contact_name = case when p_fields ? 'contact_name' then nullif(btrim(p_fields->>'contact_name'), '') else contact_name end,
    contact_email = case when p_fields ? 'contact_email' then nullif(btrim(p_fields->>'contact_email'), '') else contact_email end,
    contact_phone = case when p_fields ? 'contact_phone' then nullif(btrim(p_fields->>'contact_phone'), '') else contact_phone end,
    loan_number = case when p_fields ? 'loan_number' then nullif(btrim(p_fields->>'loan_number'), '') else loan_number end,
    held_bps = case when p_fields ? 'held_bps' then (p_fields->>'held_bps')::integer else held_bps end,
    pays = case when p_fields ? 'pays' then p_fields->>'pays' else pays end,
    version = version + 1, updated_at = now()
  where id = o.id returning * into v;
  if (v.kind, v.name, v.contact_name, v.contact_email, v.contact_phone, v.loan_number, v.held_bps, v.pays) is distinct from
     (o.kind, o.name, o.contact_name, o.contact_email, o.contact_phone, o.loan_number, o.held_bps, o.pays) then
    perform public.funding_log(p_org, p_job, p_user, o.name,
      concat_ws(', ', o.name, replace(o.kind, '_', ' '), 'holds ' || (o.held_bps / 100.0)::float8 || '%', case when o.pays = 'client' then 'pays the client' else 'pays us' end, o.loan_number, o.contact_name, o.contact_email, o.contact_phone),
      concat_ws(', ', v.name, replace(v.kind, '_', ' '), 'holds ' || (v.held_bps / 100.0)::float8 || '%', case when v.pays = 'client' then 'pays the client' else 'pays us' end, v.loan_number, v.contact_name, v.contact_email, v.contact_phone));
  end if;
  return jsonb_build_object('payer_id', v.id, 'duplicate', false);
end $$;

-- Refused while any line on the plan is theirs (paid ones included): move or take off those lines first.
create or replace function public.funding_remove_payer(p_org uuid, p_job uuid, p_user uuid, p_payer uuid) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare v public.job_funding_payers%rowtype;
begin
  perform public.funding_lock_job(p_org, p_job);
  select * into v from public.job_funding_payers where id = p_payer and org_id = p_org and job_id = p_job;
  if not found then raise exception 'payer_not_found' using errcode = 'P0002'; end if;
  if v.removed_at is not null then return jsonb_build_object('payer_id', v.id, 'duplicate', true); end if;
  if exists (select 1 from public.job_funding_lines where job_id = p_job and removed_at is null and (payer_id = v.id or held_from_payer_id = v.id or short_payer_id = v.id)) then
    raise exception 'payer_in_use' using errcode = 'P0001';
  end if;
  update public.job_funding_payers set removed_at = now(), version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.name, 'On the plan', 'Taken off');
  return jsonb_build_object('payer_id', v.id, 'duplicate', false);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Lines
-- ---------------------------------------------------------------------------------------------------------------------------

-- Add one or more lines. p_lines: [{payer_id, kind, label, amount_cents, stage_key, change_order_id}]. One key per form opening.
-- p_first_for_co: only when that change order never had a line (used when the client signs, so it can never undo a person's choice).
create or replace function public.funding_add_lines(p_org uuid, p_job uuid, p_user uuid, p_lines jsonb, p_key text, p_first_for_co boolean default false)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v_job public.production_jobs%rowtype;
  p public.job_funding_payers%rowtype;
  x jsonb;
  n integer := 0;
  v_sort integer;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_co uuid;
begin
  v_job := public.funding_lock_job(p_org, p_job);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'bad_input' using errcode = '22023'; end if;
  if p_key is not null then
    select array_agg(id order by sort_order) into v_ids from public.job_funding_lines where job_id = p_job and create_key like replace(replace(p_key, '%', ''), '_', '\_') || ':%';
    if v_ids is not null then return jsonb_build_object('line_ids', to_jsonb(v_ids), 'duplicate', true); end if;
    v_ids := '{}';
  end if;
  if (select count(*) from public.job_funding_lines where job_id = p_job and removed_at is null) + jsonb_array_length(p_lines) > 100 then raise exception 'too_many' using errcode = 'P0001'; end if;
  select coalesce(max(sort_order), 0) into v_sort from public.job_funding_lines where job_id = p_job;
  for x in select * from jsonb_array_elements(p_lines) loop
    p := public.funding_get_payer(p_org, p_job, (x->>'payer_id')::uuid);
    if x->>'kind' = 'release' then raise exception 'bad_input' using errcode = '22023'; end if;
    v_co := (x->>'change_order_id')::uuid;
    if v_co is not null then
      if not exists (select 1 from public.job_change_orders c where c.id = v_co and c.org_id = p_org and c.status = 'completed'
                        and (c.job_id = p_job or (c.job_id is null and c.project_id = v_job.project_id))) then
        raise exception 'change_order_not_found' using errcode = 'P0002';
      end if;
      -- Already on the plan (two tabs, two people): once. Taken off before = a person may put it back, the signing never does.
      if exists (select 1 from public.job_funding_lines where change_order_id = v_co and (removed_at is null or p_first_for_co)) then
        return jsonb_build_object('line_ids', '[]'::jsonb, 'duplicate', true);
      end if;
    end if;
    n := n + 1;
    insert into public.job_funding_lines (org_id, job_id, payer_id, kind, label, amount_cents, stage_key, change_order_id, sort_order, create_key, created_by)
    values (p_org, p_job, p.id, x->>'kind', btrim(x->>'label'), (x->>'amount_cents')::integer, nullif(x->>'stage_key', ''), v_co, v_sort + n * 10,
            case when p_key is null then null else replace(p_key, '%', '') || ':' || n end, p_user)
    returning id into v_id;
    v_ids := v_ids || v_id;
    perform public.funding_log(p_org, p_job, p_user, btrim(x->>'label'), null, 'Added, ' || public.funding_money((x->>'amount_cents')::bigint) || ' from ' || p.name);
  end loop;
  return jsonb_build_object('line_ids', to_jsonb(v_ids), 'duplicate', false);
end $$;

-- Change a line nobody has asked for or billed yet. p_fields: payer_id, label, amount_cents, stage_key, kind.
create or replace function public.funding_edit_line(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer, p_fields jsonb)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  o public.job_funding_lines%rowtype;
  v public.job_funding_lines%rowtype;
  np public.job_funding_payers%rowtype;
  op_name text;
begin
  perform public.funding_lock_job(p_org, p_job);
  o := public.funding_get_line(p_org, p_job, p_line, p_version);
  if (public.funding_live_invoice(o.id)).id is not null then raise exception 'line_billed' using errcode = 'P0001'; end if;
  if o.asked_on is not null then raise exception 'line_asked' using errcode = 'P0001'; end if;
  if (p_fields ? 'kind') and (p_fields->>'kind' = 'release') <> (o.kind = 'release') then raise exception 'bad_input' using errcode = '22023'; end if;
  np := public.funding_get_payer(p_org, p_job, coalesce((p_fields->>'payer_id')::uuid, o.payer_id));
  select name into op_name from public.job_funding_payers where id = o.payer_id;
  update public.job_funding_lines set
    payer_id = np.id,
    kind = case when p_fields ? 'kind' then p_fields->>'kind' else kind end,
    label = case when p_fields ? 'label' then btrim(p_fields->>'label') else label end,
    amount_cents = case when p_fields ? 'amount_cents' then (p_fields->>'amount_cents')::integer else amount_cents end,
    stage_key = case when p_fields ? 'stage_key' then nullif(p_fields->>'stage_key', '') else stage_key end,
    held_cents = null, version = version + 1, updated_at = now()
  where id = o.id returning * into v;
  if v.kind = 'release' and v.amount_cents > public.funding_held_left(p_job, v.held_from_payer_id, v.id) then
    raise exception 'more_than_held' using errcode = 'P0001', detail = public.funding_held_left(p_job, v.held_from_payer_id, v.id)::text;
  end if;
  if (v.payer_id, v.label, v.amount_cents, v.stage_key, v.kind) is distinct from (o.payer_id, o.label, o.amount_cents, o.stage_key, o.kind) then
    perform public.funding_log(p_org, p_job, p_user, o.label,
      concat_ws(', ', o.label, public.funding_money(o.amount_cents), op_name, o.stage_key), concat_ws(', ', v.label, public.funding_money(v.amount_cents), np.name, v.stage_key));
  end if;
  return jsonb_build_object('line_id', v.id);
end $$;

-- Take a line off the plan. A billed line stays, except one made from an invoice that was there before the plan (the invoice stays).
create or replace function public.funding_remove_line(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  i public.job_invoices%rowtype;
begin
  perform public.funding_lock_job(p_org, p_job);
  select * into v from public.job_funding_lines where id = p_line and org_id = p_org and job_id = p_job;
  if found and v.removed_at is not null then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  v := public.funding_get_line(p_org, p_job, p_line, p_version);
  i := public.funding_live_invoice(v.id);
  if i.id is not null and not v.adopted then raise exception 'line_billed' using errcode = 'P0001'; end if;
  if i.id is null and v.asked_on is not null then raise exception 'line_asked' using errcode = 'P0001'; end if;
  if i.id is not null then update public.job_invoices set funding_line_id = null where id = i.id; end if;
  if i.id is not null and coalesce(v.held_cents, 0) > 0 and public.funding_held_left(p_job, v.payer_id) < 0 then raise exception 'held_released' using errcode = 'P0001'; end if;
  update public.job_funding_lines set removed_at = now(), version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, public.funding_money(v.amount_cents), 'Taken off the plan');
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- Release held money: its own line, never more than is held and not already on another such line.
create or replace function public.funding_release_held(p_org uuid, p_job uuid, p_user uuid, p_payer uuid, p_amount integer, p_label text, p_key text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  p public.job_funding_payers%rowtype;
  v public.job_funding_lines%rowtype;
  v_left bigint;
begin
  perform public.funding_lock_job(p_org, p_job);
  if p_key is not null then
    select * into v from public.job_funding_lines where job_id = p_job and create_key = p_key;
    if found then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  end if;
  p := public.funding_get_payer(p_org, p_job, p_payer);
  v_left := public.funding_held_left(p_job, p.id);
  if p_amount is null or p_amount <= 0 then raise exception 'bad_input' using errcode = '22023'; end if;
  if p_amount > v_left then raise exception 'more_than_held' using errcode = 'P0001', detail = v_left::text; end if;
  insert into public.job_funding_lines (org_id, job_id, payer_id, held_from_payer_id, kind, label, amount_cents, held_cents, sort_order, create_key, created_by)
  values (p_org, p_job, p.id, p.id, 'release', coalesce(nullif(btrim(p_label), ''), 'Held money'), p_amount, 0,
          (select coalesce(max(sort_order), 0) + 10 from public.job_funding_lines where job_id = p_job), p_key, p_user)
  returning * into v;
  perform public.funding_log(p_org, p_job, p_user, v.label, null, 'Added, ' || public.funding_money(p_amount) || ' of the ' || public.funding_money(v_left) || ' ' || p.name || ' holds');
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Ask, approve, bill
-- ---------------------------------------------------------------------------------------------------------------------------

-- Makes the line's ONE invoice through create_job_invoice_checked (never past the contract). Called by approve and bill, job locked.
create or replace function public.funding_make_invoice(p_org uuid, p_job uuid, p_user uuid, p_line public.job_funding_lines, p_payer public.job_funding_payers)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v_net integer := p_line.amount_cents - coalesce(p_line.held_cents, 0);
  v_kind text;
  v_text text;
  r jsonb;
  v_inv uuid;
begin
  if p_payer.kind = 'own_money' then raise exception 'own_money' using errcode = 'P0001'; end if;
  if p_line.kind = 'release' and p_line.amount_cents > public.funding_held_left(p_job, p_line.held_from_payer_id, p_line.id) then
    raise exception 'more_than_held' using errcode = 'P0001', detail = public.funding_held_left(p_job, p_line.held_from_payer_id, p_line.id)::text;
  end if;
  v_kind := case
    when p_line.kind = 'deposit' and not exists (select 1 from public.job_invoices where job_id = p_job and invoice_kind = 'deposit' and status <> 'void') then 'deposit'
    when p_line.kind = 'final' then 'final' else 'standard' end;
  v_text := p_line.label || case when coalesce(p_line.held_cents, 0) > 0
    then ' (' || public.funding_money(p_line.amount_cents) || ' less ' || public.funding_money(p_line.held_cents) || ' held)' else '' end;
  -- No request key: the line itself is the key (one live invoice per line, checked by the caller under the lock).
  r := public.create_job_invoice_checked(p_org, p_job, v_kind, v_net, v_text, null, null, p_user, null, null, true, true, false);
  v_inv := (r->'invoice'->>'id')::uuid;
  update public.job_invoices set funding_line_id = p_line.id where id = v_inv;
  -- Its invoice now comes from the plan, so the line can no longer be taken off while billed.
  update public.job_funding_lines set adopted = false where id = p_line.id and adopted;
  return jsonb_build_object('line_id', p_line.id, 'invoice_id', v_inv, 'invoice_number', r->'invoice'->>'invoice_number', 'billed_cents', v_net, 'duplicate', false);
end $$;

create or replace function public.funding_ask(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer, p_on date) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  p public.job_funding_payers%rowtype;
  v_held integer;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, null);
  -- A second tap: already asked for, nothing more to do.
  if v.asked_on is not null then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  if p_version is not null and v.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  if (public.funding_live_invoice(v.id)).id is not null then raise exception 'line_billed' using errcode = 'P0001'; end if;
  p := public.funding_get_payer(p_org, p_job, v.payer_id);
  if p.kind not in ('bank', 'investor') then raise exception 'no_ask_needed' using errcode = 'P0001'; end if;
  if v.kind = 'release' and v.amount_cents > public.funding_held_left(p_job, v.held_from_payer_id, v.id) then
    raise exception 'more_than_held' using errcode = 'P0001', detail = public.funding_held_left(p_job, v.held_from_payer_id, v.id)::text;
  end if;
  v_held := public.funding_held_for(v.kind, v.amount_cents, p.held_bps);
  if v_held >= v.amount_cents then raise exception 'nothing_to_bill' using errcode = 'P0001'; end if;
  update public.job_funding_lines set asked_on = coalesce(p_on, current_date), asked_by = p_user, asked_cents = amount_cents, held_cents = v_held, version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, 'Not ready', 'Asked ' || p.name || ' for ' || public.funding_money(v.amount_cents) || case when v_held > 0 then ', ' || public.funding_money(v_held) || ' of it to be held back' else '' end);
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- The bank said no, it was asked by mistake, or its invoice was voided: back to not ready, free to change again.
create or replace function public.funding_pull_back(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer, p_reason text) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare v public.job_funding_lines%rowtype;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, null);
  if v.asked_on is null then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  if p_version is not null and v.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  if (public.funding_live_invoice(v.id)).id is not null then raise exception 'line_billed' using errcode = 'P0001'; end if;
  update public.job_funding_lines set asked_on = null, asked_by = null, asked_cents = null, approved_on = null, approved_by = null, approved_cents = null, held_cents = null, version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, case when v.approved_on is null then 'Asked for' else 'Approved' end, 'Pulled back' || coalesce(': ' || nullif(btrim(p_reason), ''), ''));
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- The bank's answer. Approves p_approved of the line (before held money), bills it less p_held (null = the percent), and turns
-- what was not approved into its own line for p_rest_payer (null = the same payer). All or nothing.
create or replace function public.funding_approve(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer, p_approved integer, p_held integer, p_on date, p_rest_payer uuid)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  p public.job_funding_payers%rowtype;
  rp public.job_funding_payers%rowtype;
  i public.job_invoices%rowtype;
  v_rest integer;
  v_asked integer;
  v_held integer;
  v_rest_id uuid;
  r jsonb;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, null);
  i := public.funding_live_invoice(v.id);
  if v.approved_on is not null and i.id is not null then
    -- The same answer again (a double tap, or a second person): the first one stands. A different answer is refused.
    if v.amount_cents = p_approved and (p_held is null or p_held = v.held_cents) then
      return jsonb_build_object('line_id', v.id, 'invoice_id', i.id, 'invoice_number', i.invoice_number, 'duplicate', true);
    end if;
    raise exception 'already_approved' using errcode = 'P0001';
  end if;
  if p_version is not null and v.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  if i.id is not null then raise exception 'line_billed' using errcode = 'P0001'; end if;
  -- Approved before and its invoice voided: it is billed again (funding_bill) or pulled back, never approved twice.
  if v.approved_on is not null then raise exception 'already_approved' using errcode = 'P0001'; end if;
  if v.asked_on is null then raise exception 'not_asked' using errcode = 'P0001'; end if;
  if p_approved is null or p_approved <= 0 then raise exception 'bad_input' using errcode = '22023'; end if;
  if p_approved > v.amount_cents then raise exception 'more_than_asked' using errcode = 'P0001', detail = v.amount_cents::text; end if;
  p := public.funding_get_payer(p_org, p_job, v.payer_id);
  v_held := case when p_held is not null then p_held
                 when p_approved = v.amount_cents then coalesce(v.held_cents, 0)
                 else public.funding_held_for(v.kind, p_approved, p.held_bps) end;
  if v_held < 0 or (v.kind = 'release' and v_held > 0) then raise exception 'bad_input' using errcode = '22023'; end if;
  if v_held >= p_approved then raise exception 'nothing_to_bill' using errcode = 'P0001'; end if;
  v_rest := v.amount_cents - p_approved;
  v_asked := v.amount_cents;
  update public.job_funding_lines set amount_cents = p_approved, approved_cents = p_approved, held_cents = v_held, approved_on = coalesce(p_on, current_date), approved_by = p_user, version = version + 1, updated_at = now()
   where id = v.id returning * into v;
  if v_rest > 0 then
    rp := public.funding_get_payer(p_org, p_job, coalesce(p_rest_payer, v.payer_id));
    insert into public.job_funding_lines (org_id, job_id, payer_id, kind, label, amount_cents, stage_key, change_order_id, held_from_payer_id, split_from_id, sort_order, created_by)
    values (p_org, p_job, rp.id, v.kind, left(regexp_replace(v.label, ' \(rest\)$', ''), 113) || ' (rest)', v_rest, v.stage_key, v.change_order_id, v.held_from_payer_id, v.id, v.sort_order + 1, p_user)
    returning id into v_rest_id;
  end if;
  r := public.funding_make_invoice(p_org, p_job, p_user, v, p);
  perform public.funding_log(p_org, p_job, p_user, v.label, 'Asked for ' || public.funding_money(v_asked),
    p.name || ' approved ' || public.funding_money(p_approved) || '. Invoice ' || (r->>'invoice_number') || ' for ' || public.funding_money((r->>'billed_cents')::bigint)
    || case when v_held > 0 then ', ' || public.funding_money(v_held) || ' held' else '' end
    || case when v_rest > 0 then '. The other ' || public.funding_money(v_rest) || ' is now its own line for ' || rp.name else '' end);
  return r || jsonb_build_object('rest_line_id', v_rest_id, 'rest_cents', v_rest);
end $$;

-- Bill a buyer's line, or an approved line whose invoice was voided.
create or replace function public.funding_bill(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  p public.job_funding_payers%rowtype;
  i public.job_invoices%rowtype;
  r jsonb;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, null);
  i := public.funding_live_invoice(v.id);
  if i.id is not null then return jsonb_build_object('line_id', v.id, 'invoice_id', i.id, 'invoice_number', i.invoice_number, 'duplicate', true); end if;
  if p_version is not null and v.version <> p_version then raise exception 'line_changed' using errcode = 'P0001'; end if;
  p := public.funding_get_payer(p_org, p_job, v.payer_id);
  if p.kind in ('bank', 'investor') and v.approved_on is null then raise exception 'not_approved' using errcode = 'P0001'; end if;
  update public.job_funding_lines set held_cents = case when p.kind in ('bank', 'investor') or v.adopted then coalesce(held_cents, 0) else public.funding_held_for(kind, amount_cents, p.held_bps) end,
         short_payer_id = null, version = version + 1, updated_at = now()
   where id = v.id returning * into v;
  r := public.funding_make_invoice(p_org, p_job, p_user, v, p);
  perform public.funding_log(p_org, p_job, p_user, v.label, 'Not billed', 'Invoice ' || (r->>'invoice_number') || ' for ' || public.funding_money((r->>'billed_cents')::bigint) || ', ' || p.name);
  return r;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Existing invoices, short payments, edited invoices
-- ---------------------------------------------------------------------------------------------------------------------------

-- Put an invoice that is not on the plan onto it: a line for what it bills, plus what the payer held back when it was billed.
create or replace function public.funding_adopt_invoice(p_org uuid, p_job uuid, p_user uuid, p_invoice uuid, p_payer uuid, p_kind text, p_label text, p_held integer, p_sort integer default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  p public.job_funding_payers%rowtype;
  i public.job_invoices%rowtype;
  v public.job_funding_lines%rowtype;
  v_net integer;
begin
  perform public.funding_lock_job(p_org, p_job);
  p := public.funding_get_payer(p_org, p_job, p_payer);
  if p.kind = 'own_money' then raise exception 'own_money' using errcode = 'P0001'; end if;
  select * into i from public.job_invoices where id = p_invoice and job_id = p_job and status <> 'void' for update;
  if not found then raise exception 'invoice_not_found' using errcode = 'P0002'; end if;
  if i.funding_line_id is not null then return jsonb_build_object('line_id', i.funding_line_id, 'invoice_id', i.id, 'duplicate', true); end if;
  if exists (select 1 from public.job_invoice_items it where it.invoice_id = i.id and it.lot_work_line_id is not null) then raise exception 'extra_work_invoice' using errcode = 'P0001'; end if;
  v_net := i.total_cents - coalesce(i.tax_cents, 0);
  if v_net <= 0 or coalesce(p_held, 0) < 0 or p_kind = 'release' then raise exception 'bad_input' using errcode = '22023'; end if;
  insert into public.job_funding_lines (org_id, job_id, payer_id, kind, label, amount_cents, held_cents, adopted, sort_order, created_by)
  values (p_org, p_job, p.id, p_kind, btrim(p_label), v_net + coalesce(p_held, 0), coalesce(p_held, 0), true,
          coalesce(p_sort, (select coalesce(max(sort_order), 0) + 10 from public.job_funding_lines where job_id = p_job)), p_user)
  returning * into v;
  update public.job_invoices set funding_line_id = v.id where id = i.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, null, 'Invoice ' || i.invoice_number || ' put on the plan, ' || public.funding_money(v_net) || ' from ' || p.name || case when v.held_cents > 0 then ', ' || public.funding_money(v.held_cents) || ' held' else '' end);
  return jsonb_build_object('line_id', v.id, 'invoice_id', i.id, 'duplicate', false);
end $$;

-- First plan for a job: the payers, and every live invoice already on the job (each under the payer picked for it). A job that
-- has a plan gets its plan back, unchanged.
-- p_payers: [{kind, name, ...}]; p_adopt: [{invoice_id, payer (index into p_payers), kind, label, held_cents}].
create or replace function public.funding_start(p_org uuid, p_job uuid, p_user uuid, p_payers jsonb, p_adopt jsonb) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v_job public.production_jobs%rowtype;
  v_ids uuid[] := '{}';
  x jsonb;
  n integer := 0;
begin
  v_job := public.funding_lock_job(p_org, p_job);
  if exists (select 1 from public.job_funding_payers where job_id = p_job and removed_at is null) then return jsonb_build_object('duplicate', true); end if;
  if coalesce(v_job.sale_amount, 0) <= 0 then raise exception 'no_contract' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_payers) is distinct from 'array' or jsonb_array_length(p_payers) = 0 then raise exception 'bad_input' using errcode = '22023'; end if;
  for x in select * from jsonb_array_elements(p_payers) loop
    v_ids := v_ids || (public.funding_save_payer(p_org, p_job, p_user, null, null, x, null)->>'payer_id')::uuid;
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p_adopt, '[]'::jsonb)) loop
    n := n + 1;
    if (x->>'payer')::integer is null or (x->>'payer')::integer < 0 or (x->>'payer')::integer >= cardinality(v_ids) then raise exception 'bad_input' using errcode = '22023'; end if;
    perform public.funding_adopt_invoice(p_org, p_job, p_user, (x->>'invoice_id')::uuid, v_ids[(x->>'payer')::integer + 1], x->>'kind', x->>'label', coalesce((x->>'held_cents')::integer, 0), n * 10);
  end loop;
  return jsonb_build_object('duplicate', false, 'payer_ids', to_jsonb(v_ids));
end $$;

-- The bank sent less than billed: who owes the rest. NULL clears it. The invoice itself is never rewritten.
create or replace function public.funding_mark_short(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_payer uuid) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  i public.job_invoices%rowtype;
  p public.job_funding_payers%rowtype;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, null);
  if v.short_payer_id is not distinct from p_payer then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  if p_payer is not null then
    i := public.funding_live_invoice(v.id);
    if i.id is null or i.status::text not in ('sent', 'partially_paid') then raise exception 'not_short' using errcode = 'P0001'; end if;
    p := public.funding_get_payer(p_org, p_job, p_payer);
  end if;
  update public.job_funding_lines set short_payer_id = p_payer, version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, 'Paid short', case when p_payer is null then 'Nobody marked for the rest' else p.name || ' owes the rest' end);
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- The invoice was changed after it was made: the line takes the invoice's amount. The held amount stays as it was.
create or replace function public.funding_match_invoice(p_org uuid, p_job uuid, p_user uuid, p_line uuid, p_version integer) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.job_funding_lines%rowtype;
  i public.job_invoices%rowtype;
  v_new integer;
begin
  perform public.funding_lock_job(p_org, p_job);
  v := public.funding_get_line(p_org, p_job, p_line, p_version);
  i := public.funding_live_invoice(v.id);
  if i.id is null then raise exception 'not_billed' using errcode = 'P0001'; end if;
  if i.total_cents - coalesce(i.tax_cents, 0) <= 0 then raise exception 'nothing_to_bill' using errcode = 'P0001'; end if;
  v_new := i.total_cents - coalesce(i.tax_cents, 0) + coalesce(v.held_cents, 0);
  if v_new = v.amount_cents then return jsonb_build_object('line_id', v.id, 'duplicate', true); end if;
  if v.kind = 'release' and v_new > public.funding_held_left(p_job, v.held_from_payer_id, v.id) then
    raise exception 'more_than_held' using errcode = 'P0001', detail = public.funding_held_left(p_job, v.held_from_payer_id, v.id)::text;
  end if;
  update public.job_funding_lines set amount_cents = v_new, version = version + 1, updated_at = now() where id = v.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, public.funding_money(v.amount_cents), public.funding_money(v_new) || ', to match invoice ' || i.invoice_number);
  return jsonb_build_object('line_id', v.id, 'duplicate', false);
end $$;

-- A copy of a voided plan invoice takes its place on the line, only while the line still waits for exactly that: on the plan, its
-- held amount still fixed (not pulled back or changed since), approved if a bank pays it, and no other invoice on it. Otherwise the
-- copy stays off the plan, where the screen shows it as an invoice that is not on the plan.
create or replace function public.funding_relink_copy(p_org uuid, p_job uuid, p_user uuid, p_from uuid, p_to uuid) returns boolean
language plpgsql set search_path = public, pg_temp as $$
declare
  o public.job_invoices%rowtype;
  c public.job_invoices%rowtype;
  v public.job_funding_lines%rowtype;
  k text;
begin
  perform 1 from public.production_jobs where id = p_job and org_id = p_org for update;
  if not found then raise exception 'job_not_found' using errcode = 'P0002'; end if;
  select * into o from public.job_invoices where id = p_from and job_id = p_job;
  select * into c from public.job_invoices where id = p_to and job_id = p_job for update;
  if o.id is null or c.id is null or o.status <> 'void' or c.status = 'void' or o.funding_line_id is null then return false; end if;
  if c.funding_line_id is not null then return c.funding_line_id = o.funding_line_id; end if;
  select * into v from public.job_funding_lines where id = o.funding_line_id and org_id = p_org and job_id = p_job and removed_at is null for update;
  if not found or v.held_cents is null then return false; end if;
  select kind into k from public.job_funding_payers where id = v.payer_id;
  if k = 'own_money' or (k in ('bank', 'investor') and v.approved_on is null and not v.adopted) then return false; end if;
  if (public.funding_live_invoice(v.id)).id is not null then return false; end if;
  if v.kind = 'release' and v.amount_cents > public.funding_held_left(p_job, v.held_from_payer_id, v.id) then return false; end if;
  update public.job_invoices set funding_line_id = v.id where id = c.id;
  perform public.funding_log(p_org, p_job, p_user, v.label, 'Invoice ' || o.invoice_number || ' void', 'Its copy ' || c.invoice_number || ' took its place');
  return true;
end $$;

-- The contract went down and what is left to lower is money a payer holds: take it off what they hold. The invoices stay as they
-- are; each line and its held amount drop by the same cents, so billed + held is still exactly the line. Never more than the plan
-- is over the contract, nor more than is held and not already on a release line. p_over = how much too much the person saw: once anyone has lowered anything it no longer
-- matches, so a second tap (or a second person) is refused instead of taking the amount off again.
create or replace function public.funding_lower_held(p_org uuid, p_job uuid, p_user uuid, p_payer uuid, p_amount integer, p_over bigint) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v_job public.production_jobs%rowtype;
  p public.job_funding_payers%rowtype;
  v_over bigint;
  v_left bigint;
  v_rest integer := p_amount;
  v_take integer;
  l record;
begin
  v_job := public.funding_lock_job(p_org, p_job);
  p := public.funding_get_payer(p_org, p_job, p_payer);
  if p_amount is null or p_amount <= 0 then raise exception 'bad_input' using errcode = '22023'; end if;
  select coalesce(sum(amount_cents), 0) - round(coalesce(v_job.sale_amount, 0) * 100)::bigint into v_over
    from public.job_funding_lines where job_id = p_job and removed_at is null and kind <> 'release';
  if v_over <= 0 then return jsonb_build_object('duplicate', true); end if;
  if p_over is distinct from v_over or p_amount > v_over then raise exception 'line_changed' using errcode = 'P0001'; end if;
  v_left := public.funding_held_left(p_job, p.id);
  if p_amount > v_left then raise exception 'more_than_held' using errcode = 'P0001', detail = v_left::text; end if;
  for l in
    select f.id, f.held_cents from public.job_funding_lines f
     where f.job_id = p_job and f.payer_id = p.id and f.removed_at is null and f.kind <> 'release' and f.held_cents > 0
       and exists (select 1 from public.job_invoices i where i.funding_line_id = f.id and i.status <> 'void')
     order by f.sort_order desc, f.created_at desc for update
  loop
    exit when v_rest <= 0;
    v_take := least(v_rest, l.held_cents);
    update public.job_funding_lines set held_cents = held_cents - v_take, amount_cents = amount_cents - v_take, version = version + 1, updated_at = now() where id = l.id;
    v_rest := v_rest - v_take;
  end loop;
  perform public.funding_log(p_org, p_job, p_user, p.name, 'Holds ' || public.funding_money(v_left), 'Holds ' || public.funding_money(v_left - p_amount) || ', the contract went down');
  return jsonb_build_object('duplicate', false);
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('funding_lock_job', 'funding_log', 'funding_money', 'funding_held_for', 'funding_get_payer', 'funding_get_line', 'funding_live_invoice', 'funding_held_left', 'funding_save_payer', 'funding_remove_payer', 'funding_add_lines', 'funding_edit_line', 'funding_remove_line', 'funding_release_held', 'funding_make_invoice', 'funding_ask', 'funding_pull_back', 'funding_approve', 'funding_bill', 'funding_adopt_invoice', 'funding_start', 'funding_mark_short', 'funding_match_invoice', 'funding_relink_copy', 'funding_lower_held') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

commit;
