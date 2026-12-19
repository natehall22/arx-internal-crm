-- Builder budget on a lot's PO (2026-12-19, Nathan; builder customers with lots in developments). Additive and nullable only.
-- NOT applied by the builder.
--
-- production_jobs (the lot job, where the builder's PO # already lives in customer_po):
--   po_budget_cents     the dollar budget the builder gave for this lot's PO, in cents. NULL = not known (never $0, never warned on).
--   po_budget_set_by    who set it last (users.id; RESTRICT like every users.id reference: users are deactivated, never deleted)
--   po_budget_set_at    when
--   Written ONLY by setLotPoBudget (lib/lot-budget-db.ts). Information and warnings only: nothing refuses work or billing on it.
--
-- job_invoices:
--   billed_to_job_id    which lot's PO this invoice counts against for the budget. NULL = its own job (every invoice today).
--                       Builders pay work from whatever lot PO still has money ("mow lots 1-5, bill it on lot 1's PO"), so the
--                       budget reader attributes an invoice to coalesce(billed_to_job_id, job_id). Nothing writes it yet; a later
--                       "Bill to another lot's PO" picker sets it. Keyed by job, not PO text: one PO # may sit on several lots.
--                       SET NULL on job delete: the invoice then counts against its own job again.
--
-- Deploy: apply any time (before or after the code). Before it, the code hides every budget line and the writer answers
-- "needs a database update".
-- Rollback: DROP TRIGGER IF EXISTS job_invoices_billed_to_same_org ON public.job_invoices;
--           DROP FUNCTION IF EXISTS public.job_invoices_billed_to_same_org();
--           ALTER TABLE public.job_invoices DROP COLUMN billed_to_job_id;
--           ALTER TABLE public.production_jobs DROP COLUMN po_budget_set_at, DROP COLUMN po_budget_set_by, DROP COLUMN po_budget_cents;

BEGIN;

ALTER TABLE public.production_jobs
  ADD COLUMN IF NOT EXISTS po_budget_cents bigint NULL CHECK (po_budget_cents IS NULL OR po_budget_cents >= 0),
  ADD COLUMN IF NOT EXISTS po_budget_set_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS po_budget_set_at timestamptz NULL;

ALTER TABLE public.job_invoices
  ADD COLUMN IF NOT EXISTS billed_to_job_id uuid NULL REFERENCES public.production_jobs(id) ON DELETE SET NULL;

-- Same-company guard: an invoice may only be billed to a job of its own job's company (the service client skips RLS, so the
-- database checks it too). Any writer must still load that job through orgDb first.
CREATE OR REPLACE FUNCTION public.job_invoices_billed_to_same_org()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.billed_to_job_id IS NOT NULL AND NOT EXISTS (
    -- Compared with the invoice's OWN job's company (not NEW.org_id, which another BEFORE trigger may fill after this one).
    SELECT 1 FROM public.production_jobs j, public.production_jobs own
    WHERE j.id = NEW.billed_to_job_id AND own.id = NEW.job_id AND j.org_id = own.org_id
  ) THEN
    RAISE EXCEPTION 'billed_to_job_id must be a job of the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS job_invoices_billed_to_same_org ON public.job_invoices;
CREATE TRIGGER job_invoices_billed_to_same_org
  BEFORE INSERT OR UPDATE OF billed_to_job_id, job_id ON public.job_invoices
  FOR EACH ROW EXECUTE FUNCTION public.job_invoices_billed_to_same_org();

-- The budget reader looks up invoices billed to a lot from another job.
CREATE INDEX IF NOT EXISTS job_invoices_billed_to_job
  ON public.job_invoices (billed_to_job_id)
  WHERE billed_to_job_id IS NOT NULL;

COMMIT;
