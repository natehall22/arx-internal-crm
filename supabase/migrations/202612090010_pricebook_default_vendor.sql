-- Price book item "Usually ordered from" (Nathan, 2026-12-09: "add-ons do need to be able to have their own supplier, whether
-- Lowe's, ABC or someone else"). A sold add-on is now a materials order line (key addon:<price book item id>); this remembers which
-- supplier that item is normally bought from, so OSB / rafters land on the Lowe's PO and pipe boots on ABC's without a pick per job.
--
--   * pricebook_items.default_vendor_id: nullable FK to vendors, ON DELETE SET NULL. No default, no backfill: until an owner picks one,
--     the line goes to its trade's supplier exactly as before (and shows under "Confirm before ordering").
--   * pricebook_items.default_material_source: nullable text, 'installer' | 'customer' | 'stock' — the item is usually NOT bought
--     from a supplier (gutters formed by the gutter sub, owner-furnished fixtures, our own stock). At most one of the two is set
--     (the editor writes both together); a vendor wins if both ever are.
--   * Precedence (lib/material-sourcing.ts): the line's own pick on the job → this item default (when it is an active supplier of the
--     same company) → the job/trade pick → the company default for the trade.
--   * Written only by the price book editor routes (app/api/admin/proposals, service client), which check the vendor belongs to the
--     same company and is not a subcontractor-only vendor. Not a cost column, so it joins the column grant the browser role already
--     has (that grant was narrowed to named columns on 2026-10-29; a `select('*')` must not start failing).
--
-- Deploy: additive; the code tolerates the column missing (every item = no default, one server log line; the editor shows the picker
-- but says the choice could not be saved yet). Apply before or after the code.
-- Rollback: alter table public.pricebook_items drop constraint if exists pricebook_items_default_material_source_check,
--   drop column if exists default_material_source, drop column if exists default_vendor_id;

alter table public.pricebook_items
  add column if not exists default_vendor_id uuid null references public.vendors(id) on delete set null,
  add column if not exists default_material_source text null;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pricebook_items_default_material_source_check') then
    alter table public.pricebook_items
      add constraint pricebook_items_default_material_source_check
      check (default_material_source is null or default_material_source in ('installer', 'customer', 'stock'));
  end if;
end $$;

create index if not exists idx_pricebook_items_default_vendor_id on public.pricebook_items(default_vendor_id) where default_vendor_id is not null;

comment on column public.pricebook_items.default_vendor_id is 'Usually ordered from: the supplier a sold add-on line from this item is ordered from by default. NULL = the trade''s supplier.';
comment on column public.pricebook_items.default_material_source is 'Usually supplied by: installer | customer | stock when the item is not bought from a supplier. NULL = bought (see default_vendor_id).';

grant select (default_vendor_id, default_material_source) on public.pricebook_items to authenticated;
