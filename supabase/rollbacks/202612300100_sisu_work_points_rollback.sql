-- Undo 202612300100_sisu_work_points.sql. Points for work stop at once (the app sees the column is gone).
-- NOT AN EXACT UNDO once points for work were given: those rows are KEPT (every balance includes them) and the old rule
-- comes back NOT VALID (it checks new rows only).
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.sisu_points_ledger DROP CONSTRAINT IF EXISTS sisu_points_ledger_source_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sisu_points_ledger WHERE source = 'work') THEN
    ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check CHECK (source IN ('contest_place', 'redemption', 'adjustment')) NOT VALID;
  ELSE
    ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check CHECK (source IN ('contest_place', 'redemption', 'adjustment'));
  END IF;
END $$;
ALTER TABLE public.sisu_points_ledger DROP COLUMN IF EXISTS work_day;
COMMIT;
