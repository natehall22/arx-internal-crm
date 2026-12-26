-- "Does this house have solar?" answers belong to the company that gave them (canvass isolation audit 2026-12-26, finding 3).
-- NOT APPLIED. Before this, one company's yes / no was written on the shared candidate row, so it removed the question from (or put a
-- confirmed marker on) every other company's map. New table, one answer per company per candidate; the candidates are not changed.
-- The answer keeps its own map point and no foreign key to the candidate: a detection expires after 30 days and is purged, a
-- person's answer is ours to keep.
-- The code works without this table (answers go on the candidate row, as today).
-- Rollback: drop table if exists public.solar_candidate_answers;
--   (answers given after this was applied live only there; answers from before are still on solar_candidates.)

begin;

create table if not exists public.solar_candidate_answers (
  org_id uuid not null references public.orgs(id),
  candidate_id uuid not null,
  has_solar boolean not null,
  lat double precision not null,
  lng double precision not null,
  answered_by uuid null references public.users(id),
  answered_at timestamptz not null default now(),
  primary key (org_id, candidate_id)
);
create index if not exists solar_candidate_answers_org_point on public.solar_candidate_answers (org_id, lat, lng);

alter table public.solar_candidate_answers enable row level security;
revoke all on public.solar_candidate_answers from anon, authenticated;

-- Answers already on candidate rows go to the company of the person who gave them (none on 2026-12-26).
insert into public.solar_candidate_answers (org_id, candidate_id, has_solar, lat, lng, answered_by, answered_at)
select u.org_id, c.id, c.verified_has_solar, c.lat, c.lng, c.verified_by, coalesce(c.verified_at, now())
from public.solar_candidates c
join public.users u on u.id = c.verified_by
where c.verified_has_solar is not null and u.org_id is not null
on conflict (org_id, candidate_id) do nothing;

commit;
