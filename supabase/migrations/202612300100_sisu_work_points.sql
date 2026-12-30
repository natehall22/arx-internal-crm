-- Sisu points for the work itself (2026-12-30): the points ledger may hold rows earned by doing the work.
-- ADDITIVE. NOT APPLIED (owner approves). Until it runs the feature says it is waiting and nothing is awarded.
-- Run AFTER 202612230100_sisu_prize_store.sql: that file writes the same rule without 'work', so the wrong order would
-- switch work points off again. It stops here with a clear message instead.
-- It changes no existing row, gives nobody any points and turns nothing on. The ledger stays append-only.
-- Undo: supabase/rollbacks/202612300100_sisu_work_points_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.sisu_prize_costs') IS NULL THEN
    RAISE EXCEPTION 'Run 202612230100_sisu_prize_store.sql first (owner adjustments and the prize store need it).';
  END IF;
END $$;

-- The company day the work was done (points are added a few days later). NULL for contest places, prizes and adjustments.
-- The app reads this column to know that this update has run.
ALTER TABLE public.sisu_points_ledger ADD COLUMN IF NOT EXISTS work_day date NULL;

-- Same rule as before plus 'work'.
ALTER TABLE public.sisu_points_ledger DROP CONSTRAINT IF EXISTS sisu_points_ledger_source_check;
ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check
  CHECK (source IN ('contest_place', 'redemption', 'adjustment', 'work'));
COMMIT;
