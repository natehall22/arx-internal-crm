-- "Sold" includes signed change orders (owner, Nathan 2026-12-22): counted in the month each change order is SIGNED; the
-- original agreement's month is never restated. Before this, rpt_sales summed signed agreements only, so on ARX job 26-0052 a
-- signed CO-001 (Dec 15) cut $24,658.32 to $24,600 and Today's "Billed this month" did not match "Sold".
--
-- Additive: CREATE OR REPLACE VIEW keeps every column, its order and its type; ONE new last column `is_change_order`
-- (false on agreements and soft wash rows). A change-order row carries agreement_type 'change_order'; lib/reporting/period-metrics.ts
-- (`saleKeyOf`) and the report runner (`Dataset.adjustment`) read that, so a change order adds DOLLARS and never adds a sale to
-- any count (sales this week, goals in sales, rankings by count, close rate, contests, heats). The app works before this runs
-- (no change-order rows exist; it logs a loud warning that Sold still leaves them out).
--
-- Sales tax: the same as agreements. `order_form_contracts.project_cost` is the signed total WITH tax, and a CO's
-- original_amount / updated_total are signed totals with tax too (the job's sale_amount = contract + CO deltas, tax included).
-- The commission base (lib/job-commission-base.ts) takes tax off both; Sold, like before, does not.
-- Non-commissionable change orders (is_commissionable = false) still count here: Sold follows sale_amount, not the commission base.
--
-- New view rpt_signed_change_orders (the ONE signed-CO rule) is read by rpt_sales and by the commission base.
-- NOT applied by the builder. Grants: unchanged by CREATE OR REPLACE (service_role / postgres; anon and authenticated revoked again below).
-- Rollback (exact old shape; drops rpt_opportunities, rpt_sales, rpt_signed_change_orders and recreates the first two, one transaction):
--   supabase/data-fixes/2026-12-22_rpt_sales_change_orders_ROLLBACK.sql
-- DB test: supabase/tests/run-sold-change-orders.sh (prod baseline schema + every pending migration, then assertions, rolled back).

SET LOCAL lock_timeout = '5s';

-- 1. rpt_signed_change_orders: THE signed change order (KR-134 closed). One row per change order the customer signed (status
--    'completed'), with its dollar effect `delta` = updated_total - original_amount (each CO stores the running total signed,
--    so summing deltas never double counts) and the day signed (customer signature, else rep, else creation). Read by
--    rpt_sales (below) and by the commission base (lib/job-commission-base.ts loadSignedSaleInputs; it falls back to
--    job_change_orders with the same filter until this runs, so payroll is identical before and after).
CREATE OR REPLACE VIEW public.rpt_signed_change_orders WITH (security_invoker = true) AS
SELECT co.id,
       co.org_id,
       co.job_id,
       co.project_id,
       co.original_contract_id,
       co.co_number,
       co.original_amount,
       co.updated_total,
       (COALESCE(co.updated_total, 0) - COALESCE(co.original_amount, 0))::numeric AS delta,
       co.is_commissionable,
       COALESCE(co.customer_signed_at, co.signed_at, co.created_at) AS signed_at,
       co.created_at
FROM public.job_change_orders co
WHERE co.status = 'completed';
COMMENT ON VIEW public.rpt_signed_change_orders IS 'Signed change orders (status completed): delta = updated_total - original_amount, signed_at = the day signed. The ONE definition, read by rpt_sales and the commission base.';
REVOKE ALL ON public.rpt_signed_change_orders FROM anon, authenticated;

-- 2. rpt_sales
CREATE OR REPLACE VIEW public.rpt_sales WITH (security_invoker = true) AS
SELECT c.org_id,
       c.id                       AS contract_id,
       c.agreement_type,
       COALESCE(c.customer_signed_at, c.rep_signed_at, c.created_at) AS signed_at,
       c.project_address          AS address,
       COALESCE(c.project_cost, 0) AS amount,
       c.payment_method,
       c.opportunity_id,
       o.owner_user_id            AS closer_user_id,
       cl.full_name               AS closer,
       o.setter_user_id           AS setter_user_id,
       st.full_name               AS setter,
       o.job_source,
       COALESCE(o.is_self_generated, false) AS is_self_generated,
       false                      AS is_soft_wash,
       false                      AS is_change_order
FROM public.order_form_contracts c
LEFT JOIN public.opportunities o ON o.id = c.opportunity_id
LEFT JOIN public.users cl ON cl.id = o.owner_user_id
LEFT JOIN public.users st ON st.id = o.setter_user_id
WHERE c.status = 'completed' AND c.agreement_type IN ('installation', 'repair')
UNION ALL
SELECT a.org_id,
       a.id                       AS contract_id,
       'soft_wash'::text          AS agreement_type,
       a.approved_at              AS signed_at,
       p.customer_address         AS address,
       COALESCE(sp.price, 0)::numeric AS amount,
       NULL::public.contract_payment_method AS payment_method,
       COALESCE(p.opportunity_id, a.opportunity_id) AS opportunity_id,
       COALESCE(o.owner_user_id, sp.sold_by_user_id) AS closer_user_id,
       cl.full_name               AS closer,
       NULL::uuid                 AS setter_user_id,
       NULL::text                 AS setter,
       o.job_source,
       false                      AS is_self_generated,
       true                       AS is_soft_wash,
       false                      AS is_change_order
FROM public.quote_approvals a
JOIN public.proposals p ON p.id = a.proposal_id AND p.org_id = a.org_id
JOIN LATERAL (
  SELECT s.id, s.price, s.status, s.sold_by_user_id
  FROM public.service_plans s
  WHERE s.quote_approval_id = a.id AND s.org_id = a.org_id
  ORDER BY s.created_at ASC, s.id ASC
  LIMIT 1
) sp ON true
LEFT JOIN public.opportunities o ON o.id = COALESCE(p.opportunity_id, a.opportunity_id)
LEFT JOIN public.users cl ON cl.id = COALESCE(o.owner_user_id, sp.sold_by_user_id)
WHERE p.estimate_source_key LIKE 'softwash:%'
  AND a.approved_at IS NOT NULL
  AND (
    EXISTS (SELECT 1 FROM public.work_orders w WHERE w.service_plan_id = sp.id AND w.org_id = a.org_id AND COALESCE(w.status, '') NOT IN ('cancelled', 'skipped'))
    OR (NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.service_plan_id = sp.id AND w.org_id = a.org_id) AND sp.status <> 'ended')
  )
  -- Counted once: an edited soft wash quote that made a signed installation / repair agreement is that agreement's sale.
  AND NOT EXISTS (
    SELECT 1 FROM public.order_form_contracts c2
    WHERE c2.id = a.contract_id AND c2.org_id = a.org_id AND c2.status = 'completed' AND c2.agreement_type IN ('installation', 'repair')
  )
  -- Refunded = no sale, the same event that claws back the rep's soft wash pay (lib/payroll-recurring-commission.ts
  -- invoicePaidState: refunds are negative applications on the plan's job-less invoice, pending payments ignored): an
  -- invoice for this plan with a refund on it that is no longer paid in full.
  AND NOT EXISTS (
    SELECT 1
    FROM public.job_invoice_items ii
    JOIN public.job_invoices ji ON ji.id = ii.invoice_id AND ji.org_id = a.org_id AND ji.job_id IS NULL
    WHERE ii.service_plan_id = sp.id
      AND EXISTS (
        SELECT 1 FROM public.invoice_payments ip
        JOIN public.job_payments jp ON jp.id = ip.job_payment_id AND jp.funding_status IS DISTINCT FROM 'pending'
        WHERE ip.invoice_id = ji.id AND ip.applied_cents < 0
      )
      AND COALESCE((
        SELECT SUM(ip.applied_cents) FROM public.invoice_payments ip
        JOIN public.job_payments jp ON jp.id = ip.job_payment_id AND jp.funding_status IS DISTINCT FROM 'pending'
        WHERE ip.invoice_id = ji.id
      ), 0) < COALESCE(ji.total_cents, 0)
  )

UNION ALL
-- Signed change orders (owner, Nathan 2026-12-22), read from rpt_signed_change_orders (the ONE signed-CO rule, below): the
-- signed delta on the day the customer signed it, credited like the deal's agreement (closer / setter = the deal's sale credit,
-- lib/deal-sale-credit.ts). Sold-only filters on top: only on a deal that still has a live signed installation / repair
-- agreement (a change order never makes a sale on its own, and close rate / contests are unchanged); never on a cancelled job;
-- a project CO with no job yet not when that project's jobs are all cancelled; never when the agreement it amends was voided
-- (even if the deal has another live agreement).
SELECT sco.org_id,
       sco.id                     AS contract_id,
       'change_order'::text       AS agreement_type,
       sco.signed_at,
       sale.project_address       AS address,
       sco.delta                  AS amount,
       NULL::public.contract_payment_method AS payment_method,
       pr.opportunity_id,
       o.owner_user_id            AS closer_user_id,
       cl.full_name               AS closer,
       o.setter_user_id           AS setter_user_id,
       st.full_name               AS setter,
       o.job_source,
       COALESCE(o.is_self_generated, false) AS is_self_generated,
       false                      AS is_soft_wash,
       true                       AS is_change_order
FROM public.rpt_signed_change_orders sco
LEFT JOIN public.production_jobs pj ON pj.id = sco.job_id AND pj.org_id = sco.org_id
JOIN public.projects pr ON pr.id = COALESCE(pj.project_id, sco.project_id) AND pr.org_id = sco.org_id
JOIN LATERAL (
  SELECT c.project_address
  FROM public.order_form_contracts c
  WHERE c.org_id = sco.org_id AND c.opportunity_id = pr.opportunity_id
    AND c.status = 'completed' AND c.agreement_type IN ('installation', 'repair')
  ORDER BY COALESCE(c.customer_signed_at, c.rep_signed_at, c.created_at) ASC, c.id ASC
  LIMIT 1
) sale ON true
LEFT JOIN public.opportunities o ON o.id = pr.opportunity_id
LEFT JOIN public.users cl ON cl.id = o.owner_user_id
LEFT JOIN public.users st ON st.id = o.setter_user_id
WHERE (pj.id IS NULL OR pj.status::text <> 'cancelled')
  AND (
    sco.job_id IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM public.production_jobs cj WHERE cj.project_id = pr.id AND cj.org_id = sco.org_id AND cj.status::text = 'cancelled')
    OR EXISTS (SELECT 1 FROM public.production_jobs lj WHERE lj.project_id = pr.id AND lj.org_id = sco.org_id AND lj.status::text <> 'cancelled')
  )
  AND (
    sco.original_contract_id IS NULL
    OR EXISTS (SELECT 1 FROM public.order_form_contracts oc WHERE oc.id = sco.original_contract_id AND oc.org_id = sco.org_id AND oc.status = 'completed')
  );

COMMENT ON VIEW public.rpt_sales IS 'Sales: signed installation / repair agreements plus door soft wash sales (agreement_type soft_wash, one per approval), plus signed change orders as dollar adjustments (agreement_type change_order, is_change_order: the signed delta on the day signed; never a sale in counts). Credited to the deal''s closer (and setter for agreements and change orders).';
REVOKE ALL ON public.rpt_sales FROM anon, authenticated;
