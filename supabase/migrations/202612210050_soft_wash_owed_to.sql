-- Door soft wash — who the sub's share is owed to (2026-12-21, Nathan). Additive and nullable only. NOT applied by the builder.
--
-- service_visit_charges.sub_owed_to_id = the crew the share was worked out for when the wash was done (or set by an owner on
-- "Needs a share decision"). Written only by the soft wash share writer (lib/soft-wash-money.ts `writeSoftWashShare`). The Sub owed
-- list shows and totals by it, so a later crew change on the visit never moves money owed from one sub to another.
-- Before this is applied the code works as before: the write retries without the column and the list falls back to the visit's crew.
-- Needs 202612190020_soft_wash_money.sql (same table) — apply after it.
--
-- Rollback: ALTER TABLE public.service_visit_charges DROP COLUMN sub_owed_to_id;

BEGIN;

ALTER TABLE public.service_visit_charges
  ADD COLUMN IF NOT EXISTS sub_owed_to_id uuid NULL REFERENCES public.sub_contractors(id) ON DELETE SET NULL;

COMMIT;
