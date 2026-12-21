-- Door soft wash — who the sub's share is owed to, and washes waiting for a share decision (2026-12-21, Nathan). Additive and
-- nullable only. NOT applied by the builder. Needs 202612190020_soft_wash_money.sql (same table) — apply after it.
--
-- service_visit_charges.sub_owed_to_id = the crew the share was worked out for when the wash was done (or set by an owner on
--   "Needs a share decision"). Written only by the share writer (lib/soft-wash-money.ts `writeSoftWashShare`). The Sub owed list shows
--   and totals by it, so a later crew change on the visit never moves money owed. RESTRICT: a sub that is owed (or was paid) money
--   cannot be deleted, only deactivated (the subs DELETE route checks first and says so).
-- service_visit_charges.sub_share_unknown_at = when a Done (switch on) could not read the crew, so no share was worked out. The
--   "Needs a share decision" list reads it (last 365 days, share still NULL). A wash done with the switch off is never flagged.
-- Before this is applied the code works as before: the share write retries without sub_owed_to_id, the list falls back to the
-- visit's crew, the flag write is logged and skipped, and "Needs a share decision" is empty.
--
-- Rollback: DROP INDEX IF EXISTS public.service_visit_charges_share_unknown;
--           ALTER TABLE public.service_visit_charges DROP COLUMN sub_share_unknown_at, DROP COLUMN sub_owed_to_id;

BEGIN;

ALTER TABLE public.service_visit_charges
  ADD COLUMN IF NOT EXISTS sub_owed_to_id uuid NULL REFERENCES public.sub_contractors(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS sub_share_unknown_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS service_visit_charges_share_unknown
  ON public.service_visit_charges (org_id, sub_share_unknown_at)
  WHERE sub_share_unknown_at IS NOT NULL AND sub_cost_cents IS NULL;

COMMIT;
