-- Price book item flag "Needs ordering" (owner decision 2026-11-30, Nathan): for a company that is not roofing, whether a JOB
-- needs materials is decided by what was SOLD. A job needs materials when a sold quote line points at a price book item that has
-- this flag ticked (sod, plants, mulch ...), or when the job already has a purchase order. Mowing / soft wash / cleanups need nothing.
--
--   * pricebook_items.needs_ordering: boolean, NULL / false = not flagged. No default, no backfill: until an owner ticks an item,
--     no job needs materials (jobs sold before any item is flagged are never asked about).
--   * Written only by the price book editor routes (service client). Not a cost column, so it joins the column grant the browser
--     role already has (that grant was narrowed to named columns on 2026-10-29).
--   * Roofing is untouched: the roofing profile ignores the flag (every job keeps its materials step).
--
-- Deploy: apply BEFORE the code. The code tolerates the column missing (nothing is flagged, the editor box saves nothing and says
-- so), but a flag cannot be saved until it exists.
-- Rollback: alter table public.pricebook_items drop column needs_ordering;

alter table public.pricebook_items add column if not exists needs_ordering boolean null;

comment on column public.pricebook_items.needs_ordering is 'Needs ordering: a job that sells a line from this item needs a materials order (non-roofing companies). NULL / false = not flagged.';

grant select (needs_ordering) on public.pricebook_items to authenticated;
