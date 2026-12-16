-- B3 (2026-12-16, Nathan): Developments board actions. Additive and nullable only. NOT applied: Nathan applies it.
-- The code works without it:
--   * customers.lot_po_required missing  -> treated as OFF (the owner's default: the PO never blocks invoicing).
--   * production_jobs.lot_property_id missing -> makeLotJobs falls back to its app-level "already has a job" check.
--
-- 1. Per builder: "Requires a PO to invoice" (lib/lot-jobs.ts lotPoRefusalFor). NULL / false = off.
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS lot_po_required boolean NULL;

COMMENT ON COLUMN public.customers.lot_po_required IS
  'Builder setting: a lot job of this builder cannot be invoiced without the builder PO # (production_jobs.customer_po). NULL/false = not required (default).';

-- 2. One live lot job per lot, guaranteed by the database. Set ONLY by makeLotJobs (lib/lot-jobs-make.ts) to the lot''s property id.
--    A cancelled job (cancelled_at set) leaves the index, so a new job can be made for the lot. Jobs made any other way keep NULL.
--    Every writer that brings a keyed job back to live hits this index when a newer job is live on the lot: undoing a cancel
--    (uncancel_production_job, DELETE /api/ops/jobs/[id]/cancel) answers 409 "This lot already has a live job. Cancel that one first."
--    Re-signing (reinstateCancelledJob) does not apply: lot jobs have no sale agreement.
ALTER TABLE public.production_jobs
  ADD COLUMN IF NOT EXISTS lot_property_id uuid NULL REFERENCES public.properties(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.production_jobs.lot_property_id IS
  'The lot this job was made for by makeLotJobs (Developments board / Add lots). Unique among live jobs: a double tap or retry cannot make a second job for the lot.';

-- The column is new (all NULL), so building the index cannot fail on existing rows.
CREATE UNIQUE INDEX IF NOT EXISTS production_jobs_one_live_lot_job
  ON public.production_jobs (lot_property_id)
  WHERE lot_property_id IS NOT NULL AND cancelled_at IS NULL;
