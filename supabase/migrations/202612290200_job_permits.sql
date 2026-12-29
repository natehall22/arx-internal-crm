-- Permit list (2026-12-29, Nathan): many permits per job, each with its own permit inspections. NOT APPLIED: waits for Nathan's yes.
--
-- IN PLAIN WORDS: adds two empty lists. One holds a job's permits (type, number, who pulled it, fee, dates, files, note), the other the
-- permit inspections under each (date, passed or failed, note, re-inspection fee). A "permit inspection" is the city's, never a sales visit.
-- WHAT CHANGES FOR EXISTING DATA: nothing. No row is read, copied or changed by running this file. A job's one old permit stays where it
-- is (production_jobs.permit_required / permit_status / permit_number) and is shown from there. The first time somebody changes
-- the job's permits it becomes the first "Building" row. A number left on a job marked "not needed" becomes a removed row, so it is never lost.
-- Before this is applied the job page shows the same one-permit card as today (lib/job-permits-db.ts).
--
-- THE OLD THREE FIELDS keep working for the board, catch-up lines, crew sheet, job packet, trade partner page and reports. Once a job has
-- a row in job_permits, ONE writer fills them: sync_job_permit_fields(), run by the trigger in the same transaction as the permit.
--   needed   = the job has a permit that is not removed
--   status   = denied if any is denied, approved only when all are, else pending
--   number   = the Building permit's; with no Building permit, the first permit's that has one
--   none left = "not needed", and the number is left as it was (what the old "No permit needed" button does)
--
-- Permits are removed, never deleted (voided_at), so the number and history stay. RLS on, no policies: service role only, every read and
-- write goes through lib/job-permits-db.ts, which applies the company scope, the role rules and the job history. Fees are money: never
-- sent to somebody who may not see the job's money.
-- cost_line_id (a permit's fee, a re-inspection's fee) is claimed BEFORE the cost line is written, with that same id, so a fee can never be added to the job's costs twice.
--
-- ROLLBACK (the old fields already hold the right answer):
--   DROP FUNCTION public.tap_job_permit(uuid,uuid,text,text,uuid); DROP FUNCTION public.save_job_permit(uuid,uuid,uuid,boolean,jsonb,uuid,text);
--   DROP TABLE public.job_permit_inspections; DROP TABLE public.job_permits;
--   DROP FUNCTION public.job_permits_after_write(); DROP FUNCTION public.sync_job_permit_fields(uuid); DROP FUNCTION public.adopt_old_job_permit(uuid,uuid);

begin;
set local lock_timeout = '5s';

create table if not exists public.job_permits (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id) on delete cascade,
  permit_type text not null default 'Building' check (char_length(btrim(permit_type)) between 1 and 60),
  permit_number text null check (permit_number is null or char_length(permit_number) <= 80),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  pulled_by text null check (pulled_by is null or char_length(pulled_by) <= 120),
  fee numeric(12,2) null check (fee is null or fee >= 0),
  applied_on date null,
  issued_on date null,
  expires_on date null,
  note text null check (note is null or char_length(note) <= 2000),
  document_ids uuid[] not null default '{}',
  cost_line_id uuid null,
  request_key text null,
  void_reason text null check (void_reason is null or void_reason in ('removed', 'not_needed')),
  voided_at timestamptz null,
  voided_by uuid null references public.users(id) on delete restrict,
  created_by uuid null references public.users(id) on delete restrict,
  updated_by uuid null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_job_permits_job on public.job_permits (org_id, job_id);
create index if not exists idx_job_permits_expiring on public.job_permits (org_id, expires_on) where voided_at is null and expires_on is not null;
create unique index if not exists uq_job_permits_request on public.job_permits (job_id, request_key) where request_key is not null;
alter table public.job_permits enable row level security;
revoke all on public.job_permits from anon, authenticated;

create table if not exists public.job_permit_inspections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id) on delete cascade,
  permit_id uuid not null references public.job_permits(id) on delete cascade,
  inspection_type text not null check (char_length(btrim(inspection_type)) between 1 and 80),
  inspection_date date not null,
  result text not null default 'scheduled' check (result in ('scheduled', 'passed', 'failed')),
  note text null check (note is null or char_length(note) <= 2000),
  reinspection_fee numeric(12,2) null check (reinspection_fee is null or reinspection_fee >= 0),
  cost_line_id uuid null,
  stage_id uuid null references public.job_stages(id) on delete set null,
  reinspection_of uuid null references public.job_permit_inspections(id) on delete set null,
  request_key text null,
  removed_at timestamptz null,
  removed_by uuid null references public.users(id) on delete restrict,
  created_by uuid null references public.users(id) on delete restrict,
  updated_by uuid null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_job_permit_inspections_job on public.job_permit_inspections (org_id, job_id);
create index if not exists idx_job_permit_inspections_permit on public.job_permit_inspections (permit_id);
create index if not exists idx_job_permit_inspections_open on public.job_permit_inspections (org_id) where removed_at is null and result <> 'passed';
create unique index if not exists uq_job_permit_inspections_request on public.job_permit_inspections (permit_id, request_key) where request_key is not null;
-- One re-inspection per failed permit inspection: two taps on "Set re-inspection date" make one.
create unique index if not exists uq_job_permit_reinspection on public.job_permit_inspections (reinspection_of) where reinspection_of is not null and removed_at is null;
alter table public.job_permit_inspections enable row level security;
revoke all on public.job_permit_inspections from anon, authenticated;

-- THE one writer of production_jobs.permit_required / permit_status / permit_number once a job has rows. Writes only a real change.
create or replace function public.sync_job_permit_fields(p_job uuid)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_live int; v_denied boolean; v_approved boolean; v_number text; v_status text;
begin
  -- Two permits saved at once: the second waits here, then counts both.
  perform 1 from production_jobs where id = p_job for update;
  if not found then return; end if;
  select count(*), bool_or(status = 'denied'), bool_and(status = 'approved') into v_live, v_denied, v_approved
    from job_permits where job_id = p_job and voided_at is null;
  if v_live = 0 then
    update production_jobs set permit_required = false, permit_status = 'not_needed'
     where id = p_job and (permit_required or permit_status <> 'not_needed');
    return;
  end if;
  v_status := case when v_denied then 'denied' when v_approved then 'approved' else 'pending' end;
  if exists (select 1 from job_permits where job_id = p_job and voided_at is null and lower(btrim(permit_type)) = 'building') then
    select permit_number into v_number from job_permits
     where job_id = p_job and voided_at is null and lower(btrim(permit_type)) = 'building'
     order by (permit_number is null), created_at, id limit 1;
  else
    select permit_number into v_number from job_permits
     where job_id = p_job and voided_at is null order by (permit_number is null), created_at, id limit 1;
  end if;
  update production_jobs set permit_required = true, permit_status = v_status, permit_number = v_number
   where id = p_job and (permit_required, permit_status, permit_number) is distinct from (true, v_status, v_number);
end $$;

-- A row is never deleted by the app; a delete here is a deleted job, which has no fields left to fill.
create or replace function public.job_permits_after_write()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform sync_job_permit_fields(new.job_id);
  return null;
end $$;
drop trigger if exists trg_job_permits_sync on public.job_permits;
create trigger trg_job_permits_sync after insert or update of permit_type, permit_number, status, voided_at on public.job_permits
  for each row execute function public.job_permits_after_write();

-- The job's one old permit becomes its first row, the first time somebody touches the job's permits. Caller holds the job's lock. Answers the
-- row's id. A job marked "not needed" that still holds a number gets a REMOVED row with it (answers null: there is no live permit): the next
-- permit fills the job's number field, and the old number would be gone.
create or replace function public.adopt_old_job_permit(p_job uuid, p_user uuid)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_job production_jobs%rowtype; v_id uuid;
begin
  select * into v_job from production_jobs where id = p_job;
  if exists (select 1 from job_permits where job_id = p_job) then return null; end if;
  if not v_job.permit_required then
    if btrim(coalesce(v_job.permit_number, '')) <> '' then
      insert into job_permits (org_id, job_id, permit_type, permit_number, voided_at, voided_by, void_reason, created_by, updated_by)
        values (v_job.org_id, p_job, 'Building', left(btrim(v_job.permit_number), 80), now(), p_user, 'not_needed', p_user, p_user);
    end if;
    return null;
  end if;
  insert into job_permits (org_id, job_id, permit_type, permit_number, status, created_by, updated_by)
    values (v_job.org_id, p_job, 'Building', nullif(left(btrim(coalesce(v_job.permit_number, '')), 80), ''),
            case when v_job.permit_status in ('approved', 'denied') then v_job.permit_status else 'pending' end, p_user, p_user)
    returning id into v_id;
  return v_id;
end $$;

-- Add or change one permit. p_permit null + p_old false = a new permit; p_old true = the job's old one-permit answer, made a row first.
-- p_patch: only the keys that change (values already checked by lib/job-permits.ts). Answers { permit, before, created, kept_number }
-- (kept_number: the old number of a "not needed" job that this save put on a removed row; the history says so).
create or replace function public.save_job_permit(p_org uuid, p_job uuid, p_permit uuid, p_old boolean, p_patch jsonb, p_user uuid, p_key text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_status text; v_id uuid := p_permit; v_before job_permits%rowtype; v_row job_permits%rowtype; v_adopted uuid; v_kept text; p jsonb := coalesce(p_patch, '{}'::jsonb);
begin
  select status into v_status from production_jobs where id = p_job and org_id = p_org for update;
  if not found then raise exception 'job_not_found' using errcode = 'P0002'; end if;
  if v_status = 'cancelled' then raise exception 'job_cancelled' using errcode = 'P0001'; end if;

  if v_id is null and not p_old and p_key is not null then
    select * into v_row from job_permits where job_id = p_job and request_key = p_key;
    if found then return jsonb_build_object('permit', to_jsonb(v_row), 'before', to_jsonb(v_row), 'created', false); end if;
  end if;

  if not exists (select 1 from job_permits where job_id = p_job) then
    select nullif(btrim(coalesce(permit_number, '')), '') into v_kept from production_jobs where id = p_job and not permit_required;
  end if;
  v_adopted := adopt_old_job_permit(p_job, p_user);

  if v_id is null and not p_old then
    insert into job_permits (org_id, job_id, permit_type, permit_number, status, pulled_by, fee, applied_on, issued_on, expires_on, note, request_key, created_by, updated_by)
      values (p_org, p_job, coalesce(p->>'permit_type', 'Building'), p->>'permit_number', coalesce(p->>'status', 'pending'), p->>'pulled_by', (p->>'fee')::numeric,
              (p->>'applied_on')::date, (p->>'issued_on')::date, (p->>'expires_on')::date, p->>'note', p_key, p_user, p_user)
      returning * into v_row;
    return jsonb_build_object('permit', to_jsonb(v_row), 'before', null, 'created', true, 'kept_number', v_kept);
  end if;

  if v_id is null then
    -- Somebody else already turned the old answer into a row (or the job no longer needs one): the screen is out of date.
    if v_adopted is null then raise exception 'permit_changed' using errcode = 'P0001'; end if;
    v_id := v_adopted;
  end if;

  select * into v_before from job_permits where id = v_id and job_id = p_job and org_id = p_org;
  if not found then raise exception 'permit_not_found' using errcode = 'P0002'; end if;
  if v_before.voided_at is not null and (p->>'voided') is distinct from 'false' then raise exception 'permit_removed' using errcode = 'P0001'; end if;

  update job_permits set
    permit_type = case when p ? 'permit_type' then p->>'permit_type' else permit_type end,
    permit_number = case when p ? 'permit_number' then p->>'permit_number' else permit_number end,
    status = case when p ? 'status' then p->>'status' else status end,
    pulled_by = case when p ? 'pulled_by' then p->>'pulled_by' else pulled_by end,
    fee = case when p ? 'fee' then (p->>'fee')::numeric else fee end,
    applied_on = case when p ? 'applied_on' then (p->>'applied_on')::date else applied_on end,
    issued_on = case when p ? 'issued_on' then (p->>'issued_on')::date else issued_on end,
    expires_on = case when p ? 'expires_on' then (p->>'expires_on')::date else expires_on end,
    note = case when p ? 'note' then p->>'note' else note end,
    document_ids = case
      when p ? 'add_document' and not ((p->>'add_document')::uuid = any (document_ids)) then document_ids || (p->>'add_document')::uuid
      when p ? 'remove_document' then array_remove(document_ids, (p->>'remove_document')::uuid)
      else document_ids end,
    voided_at = case p->>'voided' when 'true' then now() when 'false' then null else voided_at end,
    voided_by = case p->>'voided' when 'true' then p_user when 'false' then null else voided_by end,
    void_reason = case p->>'voided' when 'true' then 'removed' when 'false' then null else void_reason end,
    updated_by = p_user, updated_at = now()
  where id = v_id returning * into v_row;
  return jsonb_build_object('permit', to_jsonb(v_row), 'before', to_jsonb(v_before), 'created', false);
end $$;

-- The three old buttons (needs one / approved / not needed) on a job with at most one permit. With several, the button cannot know which
-- one is meant: refused, and the screen shows the list. p_number null = not typed; '' = cleared.
create or replace function public.tap_job_permit(p_org uuid, p_job uuid, p_action text, p_number text, p_user uuid)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_job production_jobs%rowtype; v_live int; v_id uuid; v_before job_permits%rowtype; v_row job_permits%rowtype; v_number text := nullif(left(btrim(p_number), 80), '');
begin
  if p_action is null or p_action not in ('not_needed', 'applied', 'approved') then raise exception 'bad_action' using errcode = '22023'; end if;
  select * into v_job from production_jobs where id = p_job and org_id = p_org for update;
  if not found or v_job.status = 'cancelled' then raise exception 'job_not_found' using errcode = 'P0002'; end if;
  perform adopt_old_job_permit(p_job, p_user);
  select count(*) into v_live from job_permits where job_id = p_job and voided_at is null;
  if v_live > 1 then raise exception 'several_permits' using errcode = 'P0001'; end if;

  if v_live = 1 then
    select * into v_before from job_permits where job_id = p_job and voided_at is null;
    v_id := v_before.id;
  elsif p_action <> 'not_needed' then
    -- "No permit needed" tapped by mistake: the same row comes back, never a second one.
    select * into v_before from job_permits where job_id = p_job and void_reason = 'not_needed' order by voided_at desc, id limit 1;
    v_id := v_before.id;
  end if;

  if p_action = 'not_needed' then
    if v_id is not null then
      update job_permits set voided_at = now(), voided_by = p_user, void_reason = 'not_needed', updated_by = p_user, updated_at = now() where id = v_id returning * into v_row;
    else
      -- No permit to remove. The old fields may still disagree with each other; put them right, as the button always did.
      update production_jobs set permit_required = false, permit_status = 'not_needed' where id = p_job and (permit_required or permit_status <> 'not_needed');
    end if;
  elsif v_id is not null then
    update job_permits set voided_at = null, voided_by = null, void_reason = null, status = case p_action when 'approved' then 'approved' else 'pending' end,
      permit_number = case when p_number is null then permit_number else v_number end, updated_by = p_user, updated_at = now()
     where id = v_id returning * into v_row;
  else
    insert into job_permits (org_id, job_id, permit_type, permit_number, status, created_by, updated_by)
      values (p_org, p_job, 'Building', v_number,
              case p_action when 'approved' then 'approved' else 'pending' end, p_user, p_user) returning * into v_row;
  end if;
  select * into v_job from production_jobs where id = p_job;
  return jsonb_build_object('job', jsonb_build_object('id', v_job.id, 'permit_required', v_job.permit_required, 'permit_status', v_job.permit_status, 'permit_number', v_job.permit_number),
    'before', case when v_before.id is null then null else to_jsonb(v_before) end, 'permit', case when v_row.id is null then null else to_jsonb(v_row) end);
end $$;

revoke all on function public.sync_job_permit_fields(uuid) from public, anon, authenticated;
revoke all on function public.job_permits_after_write() from public, anon, authenticated;
revoke all on function public.adopt_old_job_permit(uuid, uuid) from public, anon, authenticated;
revoke all on function public.save_job_permit(uuid, uuid, uuid, boolean, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.tap_job_permit(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.sync_job_permit_fields(uuid), public.job_permits_after_write(), public.adopt_old_job_permit(uuid, uuid),
  public.save_job_permit(uuid, uuid, uuid, boolean, jsonb, uuid, text), public.tap_job_permit(uuid, uuid, text, text, uuid) to service_role;
grant all on public.job_permits, public.job_permit_inspections to service_role;

comment on table public.job_permits is 'Permits on a job (building, electrical, …). Removed, never deleted. Fills production_jobs.permit_* through sync_job_permit_fields. Written only by lib/job-permits-db.ts.';
comment on table public.job_permit_inspections is 'The permit office''s inspections under a permit (never a sales visit). Written only by lib/job-permits-db.ts.';

commit;
