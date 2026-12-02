-- Roof measure "Generate estimate" makes a DRAFT QUOTE (a proposals row), not an estimates row (owner, 2026-12-02).
-- One quote per drawing: the route stores a key (sha-256 of deal + measurement id + roof sections + options) and a second
-- tap opens the quote it already made. Additive and nullable; the code works without it (then a second tap can make a
-- second draft), so it may be applied before or after the deploy.
alter table public.proposals add column if not exists estimate_source_key text;

create unique index if not exists proposals_estimate_source_key_uniq
  on public.proposals (org_id, estimate_source_key)
  where estimate_source_key is not null;
