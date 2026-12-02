-- Quote builder PR2: item pricing rules on the price book. ADDITIVE ONLY and nullable: an item with all of these NULL prices
-- exactly as it always did (unit_price, or its size option). Apply BEFORE the code if you want the rules to take effect; the code
-- reads a missing column as "no rule" and the price book editor hides the rules until this is applied.
--
--  pricebook_items.quantity_breaks       jsonb  [{minQty, price}] ascending, at most 6; unit price = the highest break <= qty, else unit_price.
--                                               Items WITHOUT size options only (the editor and the server refuse both).
--  pricebook_items.small_order           jsonb  {belowQty, price, label}: ONE extra line per quote / per lot when the item's total quantity is
--                                               above 0 and below belowQty. Stamped by the server.
--  pricebook_items.coverage_sqft         numeric  sq ft one unit covers (sod: 475 per pallet). Enables "Type sq ft" / "Measure yard" on the quote.
--  pricebook_items.labor_hours_per_unit  numeric  crew hours per unit (cost side: stripped like the cost columns without reports:financials).
--  pricebook_items.components            jsonb  [{itemId, qty}] a kit (at most 20). Cost side; the customer sees the kit's own name only.
--  proposal_line_items.auto_kind         text   'small_order' = a charge the server stamped (rebuilt on every save, never typed).
--  proposals.small_order_rules           jsonb  {itemId: {rule:{belowQty,price,label}, taxable}} FROZEN at builder save: the customer page, fingerprint and approval read only this, never the price book.
--  proposal_line_items.measured_sqft     numeric  the area the rep typed / measured when the quantity came from square feet.
--  lot_work_lines.auto_kind              text   'small_order' = the lot's automatic charge; at most one live row per lot and item.
--
-- Rollback (nothing else reads them): ALTER TABLE pricebook_items DROP COLUMN ... (the five above); ALTER TABLE proposal_line_items
-- DROP COLUMN auto_kind, DROP COLUMN measured_sqft; ALTER TABLE proposals DROP COLUMN small_order_rules; DROP INDEX lot_work_lines_small_order_once; ALTER TABLE lot_work_lines DROP COLUMN auto_kind.
-- The lot part runs only once lot_work_lines exists (migration 202612010070).

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.pricebook_items
  ADD COLUMN IF NOT EXISTS quantity_breaks jsonb NULL,
  ADD COLUMN IF NOT EXISTS small_order jsonb NULL,
  ADD COLUMN IF NOT EXISTS coverage_sqft numeric NULL,
  ADD COLUMN IF NOT EXISTS labor_hours_per_unit numeric NULL,
  ADD COLUMN IF NOT EXISTS components jsonb NULL;

ALTER TABLE public.proposals ADD COLUMN IF NOT EXISTS small_order_rules jsonb NULL;

ALTER TABLE public.proposal_line_items
  ADD COLUMN IF NOT EXISTS auto_kind text NULL,
  ADD COLUMN IF NOT EXISTS measured_sqft numeric NULL;

-- New columns are all NULL, so these checks cost nothing to add (NOT VALID + VALIDATE would only add a second lock).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricebook_items_quantity_breaks_shape') THEN
    ALTER TABLE public.pricebook_items ADD CONSTRAINT pricebook_items_quantity_breaks_shape
      CHECK (quantity_breaks IS NULL OR (jsonb_typeof(quantity_breaks) = 'array' AND jsonb_array_length(quantity_breaks) <= 6));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricebook_items_small_order_shape') THEN
    ALTER TABLE public.pricebook_items ADD CONSTRAINT pricebook_items_small_order_shape
      CHECK (small_order IS NULL OR jsonb_typeof(small_order) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricebook_items_components_shape') THEN
    ALTER TABLE public.pricebook_items ADD CONSTRAINT pricebook_items_components_shape
      CHECK (components IS NULL OR (jsonb_typeof(components) = 'array' AND jsonb_array_length(components) <= 20));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricebook_items_coverage_positive') THEN
    ALTER TABLE public.pricebook_items ADD CONSTRAINT pricebook_items_coverage_positive CHECK (coverage_sqft IS NULL OR coverage_sqft > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricebook_items_labor_hours_nonneg') THEN
    ALTER TABLE public.pricebook_items ADD CONSTRAINT pricebook_items_labor_hours_nonneg CHECK (labor_hours_per_unit IS NULL OR labor_hours_per_unit >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'proposal_line_items_auto_kind_known') THEN
    ALTER TABLE public.proposal_line_items ADD CONSTRAINT proposal_line_items_auto_kind_known CHECK (auto_kind IS NULL OR auto_kind IN ('small_order'));
  END IF;
END $$;

-- Lot work (migration 202612010070): only when that table exists, so this file never fails on a database that has not had it yet
-- (apply this file again after 202612010070 to add the lot part).
DO $$
BEGIN
  IF to_regclass('public.lot_work_lines') IS NOT NULL THEN
    ALTER TABLE public.lot_work_lines ADD COLUMN IF NOT EXISTS auto_kind text NULL;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lot_work_lines_auto_kind_known') THEN
      ALTER TABLE public.lot_work_lines ADD CONSTRAINT lot_work_lines_auto_kind_known CHECK (auto_kind IS NULL OR auto_kind IN ('small_order'));
    END IF;
    -- A lot never carries two live small-order charges for the same item (two taps / two people adding work at once).
    CREATE UNIQUE INDEX IF NOT EXISTS lot_work_lines_small_order_once
      ON public.lot_work_lines (org_id, job_id, item_id)
      WHERE auto_kind = 'small_order' AND removed_at IS NULL;
  END IF;
END $$;
