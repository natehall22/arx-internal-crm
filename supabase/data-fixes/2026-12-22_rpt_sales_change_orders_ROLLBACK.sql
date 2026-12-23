-- ROLLBACK for supabase/migrations/202612220700_rpt_sales_change_orders.sql: rpt_sales back to EXACTLY its 202612210100 shape
-- (no change-order rows, no is_change_order column) and removes rpt_signed_change_orders (the commission base falls back to
-- job_change_orders, the same rows). A view cannot lose a column through CREATE OR REPLACE, so this drops
-- rpt_sales and its one dependent view rpt_opportunities (checked on prod 2026-12-22: pg_depend lists only rpt_opportunities)
-- and recreates both, text copied from 202612210100, in ONE transaction. Grants as before: service_role / postgres
-- (Supabase default privileges), anon and authenticated revoked. Run only if the owner asks to undo the change.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP VIEW public.rpt_opportunities;
DROP VIEW public.rpt_sales;
DROP VIEW public.rpt_signed_change_orders;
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
       false                      AS is_soft_wash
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
       true                       AS is_soft_wash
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
  );
COMMENT ON VIEW public.rpt_sales IS 'Sales: signed installation / repair agreements plus door soft wash sales (agreement_type soft_wash, one per approval). Credited to the deal''s closer (and setter for agreements). is_soft_wash splits them.';
CREATE OR REPLACE VIEW public.rpt_opportunities WITH (security_invoker = true) AS
SELECT o.org_id,
       o.id                       AS opportunity_id,
       o.created_at,
       o.status,
       o.pipeline_stage,
       o.inspection_outcome,
       o.inspection_outcome_at,
       o.job_source,
       o.owner_user_id            AS closer_user_id,
       cl.full_name               AS closer,
       o.setter_user_id,
       st.full_name               AS setter,
       COALESCE(o.estimated_value, 0::numeric) AS estimated_value,
       EXISTS (SELECT 1 FROM public.rpt_sales s WHERE s.opportunity_id = o.id AND s.org_id = o.org_id) AS is_sold
FROM public.opportunities o
LEFT JOIN public.users cl ON cl.id = o.owner_user_id
LEFT JOIN public.users st ON st.id = o.setter_user_id;
REVOKE ALL ON public.rpt_opportunities FROM anon, authenticated;
REVOKE ALL ON public.rpt_sales FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.rpt_sales, public.rpt_opportunities TO service_role;
COMMIT;
