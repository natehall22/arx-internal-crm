-- Door soft wash — the money side (2026-12-19, Nathan). Additive and nullable only. NOT applied by the builder.
--
-- service_visit_charges (service role only: RLS on, no policy, anon/authenticated revoked in 202611110030) gets the sub's share:
--   sub_cost_cents  the soft wash sub's 50% of the visit price, written ONCE when the visit is done (lib/soft-wash-money.ts —
--                   the conditional "only while NULL" write is also the claim that stops a double Done from emailing twice)
--   sub_paid_at     when an owner marked the sub paid ("Soft wash sub owed" list, markSoftWashSubPaid — the one writer)
--   sub_paid_by     who marked it (users.id; RESTRICT like every users.id reference: users are deactivated, never deleted)
-- Nothing else reads or writes these. Before this is applied the code sends no automatic pay link and the list says "not ready".
--
-- Deploy: apply any time (before or after the code). The `softWash` switch stays OFF until both are live.
-- Rollback: ALTER TABLE public.service_visit_charges DROP COLUMN sub_paid_by, DROP COLUMN sub_paid_at, DROP COLUMN sub_cost_cents;

BEGIN;

ALTER TABLE public.service_visit_charges
  ADD COLUMN IF NOT EXISTS sub_cost_cents integer NULL CHECK (sub_cost_cents IS NULL OR sub_cost_cents >= 0),
  ADD COLUMN IF NOT EXISTS sub_paid_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS sub_paid_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT;

-- The owner list reads "owed, not paid yet" per company.
CREATE INDEX IF NOT EXISTS service_visit_charges_sub_owed
  ON public.service_visit_charges (org_id)
  WHERE sub_cost_cents IS NOT NULL AND sub_paid_at IS NULL;

COMMIT;
