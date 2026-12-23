-- Undo 202612230100_sisu_prize_store.sql. Drops the prize photos (column), stock limits, costs and budget.
-- Adjustment rows stay (the ledger is append-only and balances include them): the old source rule then applies to new
-- rows only (NOT VALID). With no adjustment rows the rule is restored exactly as it was.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.sisu_points_ledger DROP CONSTRAINT IF EXISTS sisu_points_ledger_source_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sisu_points_ledger WHERE source = 'adjustment') THEN
    ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check CHECK (source IN ('contest_place', 'redemption')) NOT VALID;
  ELSE
    ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check CHECK (source IN ('contest_place', 'redemption'));
  END IF;
END $$;
ALTER TABLE public.sisu_store_items DROP COLUMN IF EXISTS image_url;
ALTER TABLE public.sisu_store_items DROP COLUMN IF EXISTS stock;
DROP TABLE IF EXISTS public.sisu_prize_costs;
COMMIT;
