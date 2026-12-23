-- Prize store (2026-12-23): prize photo and stock limit, owner point adjustments, prize dollar costs and monthly budget.
-- ADDITIVE. NOT APPLIED (owner approves). The app works without it (those features stay hidden with a plain note).
-- Undo: supabase/rollbacks/202612230100_sisu_prize_store_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.sisu_store_items ADD COLUMN IF NOT EXISTS image_url text NULL;
-- Total units ever offered; NULL = no limit. "Left" is computed from the requests, never decremented.
ALTER TABLE public.sisu_store_items ADD COLUMN IF NOT EXISTS stock integer NULL CHECK (stock >= 0);

-- An owner's adjustment is a new ledger row (the ledger stays append-only). Same rule as before plus 'adjustment'.
ALTER TABLE public.sisu_points_ledger DROP CONSTRAINT IF EXISTS sisu_points_ledger_source_check;
ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check
  CHECK (source IN ('contest_place', 'redemption', 'adjustment'));

-- Dollars are kept apart from the prize rows because every member may read those. ref_id = a prize, a request (its cost
-- when asked for), or the company itself (the monthly budget). No signed-in access at all: service role only.
CREATE TABLE IF NOT EXISTS public.sisu_prize_costs (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  ref_id uuid NOT NULL,
  cost_cents integer NOT NULL CHECK (cost_cents >= 0),
  updated_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, ref_id)
);
ALTER TABLE public.sisu_prize_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sisu_prize_costs FROM anon, authenticated;
COMMIT;
