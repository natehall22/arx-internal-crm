-- Development agreements + lot work lines (builder customers with lots in developments).
-- Additive only. Apply AFTER 202611200020 (signature_requests) and 202611300180 (job_invoices / customer_po) and BEFORE the code (the code tolerates both tables being absent: no agreement row / no work lines,
-- and a save says "needs a database update").
--  0. job_invoice_items.lot_work_line_id: the lot work line an invoice item bills (such an item is read-only on the draft).
--  1. development_agreements: links ONE signature request (the existing send-any-PDF engine) to a builder + development.
--     Status is never stored: it is read from the request (completed = signed, pending = sent, otherwise needed).
--  2. lot_work_lines: the priced work added to a lot's job as it progresses (price-book item, quantity, price from the
--     customer's price list, line date, who added it). invoice_id is set when a job invoice picks the line up; a void invoice
--     frees its lines again (voidInvoice clears it). Lines are never hard-deleted (removed_at).
-- Both: RLS on, no policies, no grants (service role only).
-- Rollback (nothing depends on them): ALTER TABLE public.job_invoice_items DROP COLUMN lot_work_line_id; DROP TABLE public.lot_work_lines; DROP TABLE public.development_agreements;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.development_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  community text NOT NULL CHECK (char_length(community) BETWEEN 1 AND 120),
  community_key text NOT NULL CHECK (char_length(community_key) BETWEEN 1 AND 120),
  signature_request_id uuid NOT NULL UNIQUE REFERENCES public.signature_requests(id) ON DELETE RESTRICT,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS development_agreements_lookup ON public.development_agreements (org_id, customer_id, community_key);
ALTER TABLE public.development_agreements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.development_agreements FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.lot_work_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.production_jobs(id) ON DELETE CASCADE,
  item_id uuid NULL REFERENCES public.pricebook_items(id) ON DELETE SET NULL,
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 200),
  unit text NULL,
  qty numeric(10,2) NOT NULL CHECK (qty > 0),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  list_price_cents integer NULL CHECK (list_price_cents >= 0),
  taxable boolean NOT NULL DEFAULT false,
  line_date date NOT NULL,
  price_reason text NULL CHECK (price_reason IS NULL OR char_length(price_reason) <= 300),
  added_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  invoice_id uuid NULL REFERENCES public.job_invoices(id) ON DELETE SET NULL,
  removed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lot_work_lines_job ON public.lot_work_lines (org_id, job_id) WHERE removed_at IS NULL;
ALTER TABLE public.lot_work_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lot_work_lines FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS lot_work_lines_invoice ON public.lot_work_lines (invoice_id) WHERE invoice_id IS NOT NULL;

ALTER TABLE public.job_invoice_items ADD COLUMN IF NOT EXISTS lot_work_line_id uuid NULL REFERENCES public.lot_work_lines(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS job_invoice_items_lot_line ON public.job_invoice_items (lot_work_line_id) WHERE lot_work_line_id IS NOT NULL;
