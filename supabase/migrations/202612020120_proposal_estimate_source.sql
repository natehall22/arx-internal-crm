-- Roof measure "Generate estimate" makes a DRAFT QUOTE (a proposals row), not an estimates row (owner, 2026-12-02).
-- Additive only. The code works before it is applied (see each part), so it may go before or after the deploy.

-- 1. One quote per drawing: the route stores a key (sha-256 of deal + roof sections + options); a second tap opens the quote
--    it already made. Without the column a second tap can make a second draft.
alter table public.proposals add column if not exists estimate_source_key text;

create unique index if not exists proposals_estimate_source_key_uniq
  on public.proposals (org_id, estimate_source_key)
  where estimate_source_key is not null;

-- 2. The saved drawing (roof_measurements row) the quote was made from. Without the column the link is simply not stored.
alter table public.proposals add column if not exists roof_measurement_id uuid
  references public.roof_measurements(id) on delete set null;

-- 3. Proposal numbers: a per-company counter. Before, the app used COUNT(*) + 1, which repeats a number after a delete or
--    on two saves at once (prod 2026-12-02: 7 numbers used twice in one company — no unique index is added because of
--    them). The counter row's lock serializes saves; it starts from the company's highest P-<n>. Numbers past 99,999 are
--    written in full (P-100000). Without this function the app falls back to the highest P-<n> + 1 (still unlocked).
create table if not exists public.proposal_number_counters (
  org_id uuid primary key references public.orgs(id) on delete cascade,
  last_number bigint not null
);
alter table public.proposal_number_counters enable row level security;
revoke all on public.proposal_number_counters from anon, authenticated;

create or replace function public.next_proposal_number(p_org_id uuid)
returns text
language plpgsql security definer set search_path = public
as $function$
declare
  next_num bigint;
begin
  update public.proposal_number_counters set last_number = last_number + 1 where org_id = p_org_id returning last_number into next_num;
  if not found then
    perform pg_advisory_xact_lock(hashtext('proposal_number:' || p_org_id::text));
    update public.proposal_number_counters set last_number = last_number + 1 where org_id = p_org_id returning last_number into next_num;
    if not found then
      select coalesce(max(substring(proposal_number from 3)::bigint), 0) + 1 into next_num
        from public.proposals where org_id = p_org_id and proposal_number ~ '^P-[0-9]{1,18}$';
      insert into public.proposal_number_counters (org_id, last_number) values (p_org_id, next_num);
    end if;
  end if;
  return 'P-' || case when next_num < 100000 then lpad(next_num::text, 5, '0') else next_num::text end;
end;
$function$;
revoke all on function public.next_proposal_number(uuid) from public, anon, authenticated;
grant execute on function public.next_proposal_number(uuid) to service_role;
