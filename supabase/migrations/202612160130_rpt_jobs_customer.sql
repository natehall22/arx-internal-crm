-- Profit by builder (2026-12-16, Precision Maintenance): rpt_jobs gains ONE column at the END, `customer` (the job's customer name),
-- so Reports can group finished jobs by builder. Nothing else changes: the body below is the LIVE definition read from prod with
-- pg_get_viewdef('public.rpt_jobs', true) on 2026-12-16 (latest prior writer: 202612010080_lot_work_reports.sql), plus `cu.name AS
-- customer`, which reads the customers join the view already has (company-scoped by cu.org_id = j.org_id). No profit formula changes.
-- ADDITIVE ONLY (CREATE OR REPLACE may only append columns). Apply any time: until then the catalog marks the column pendingMigration
-- and the report reads it as blank (lib/reporting/run.ts).
-- Rollback: re-run the CREATE OR REPLACE from 202612010080 (Postgres cannot drop a view column by replace: DROP VIEW + recreate instead).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW public.rpt_jobs WITH (security_invoker = true) AS
 SELECT j.org_id,
    j.id AS job_id,
    j.job_number,
    j.status,
    j.job_type,
    j.address_text AS address,
    j.job_source,
    j.sale_date,
    j.completed_at,
    j.cancelled_at,
    j.scheduled_date,
    j.materials_status,
    j.permit_status,
    j.salesperson_id,
    u.full_name AS salesperson,
        CASE
            WHEN j.status = 'cancelled'::text THEN 0::numeric
            ELSE COALESCE(j.sale_amount, 0::numeric)
        END AS sale_amount,
    COALESCE(j.dealer_fee_amount, 0::numeric) AS dealer_fee,
    COALESCE(c.cost, 0::numeric) + COALESCE(j.dealer_fee_amount, 0::numeric) AS cost_total,
    COALESCE(p.collected, 0::numeric) AS collected,
        CASE
            WHEN j.status = 'cancelled'::text THEN 0::numeric
            ELSE COALESCE(j.sale_amount, 0::numeric) - COALESCE(j.dealer_fee_amount, 0::numeric) - COALESCE(c.cost, 0::numeric)
        END AS profit_before_commission,
        CASE
            WHEN j.status = 'cancelled'::text THEN 0::numeric
            ELSE GREATEST(
            CASE
                WHEN j.billing_mode = 'time_materials'::text OR COALESCE(j.sale_amount, 0::numeric) = 0::numeric THEN COALESCE(iv.issued_total, 0::bigint)::numeric / 100.0
                ELSE COALESCE(j.sale_amount, 0::numeric) + COALESCE(iv.issued_tax, 0::bigint)::numeric / 100.0 + COALESCE(lx.lot_extra, 0::bigint)::numeric / 100.0
            END - COALESCE(p.collected, 0::numeric), 0::numeric)
        END AS balance_due,
        CASE
            WHEN j.sale_date IS NULL THEN NULL::integer
            ELSE CURRENT_DATE - j.sale_date
        END AS days_since_sale,
        CASE
            WHEN j.sale_date IS NULL THEN 'no sale date'::text
            WHEN (CURRENT_DATE - j.sale_date) <= 30 THEN '0-30 days'::text
            WHEN (CURRENT_DATE - j.sale_date) <= 60 THEN '31-60 days'::text
            WHEN (CURRENT_DATE - j.sale_date) <= 90 THEN '61-90 days'::text
            ELSE 'over 90 days'::text
        END AS aging_bucket,
    arx_private.org_category_label(j.org_id, COALESCE(NULLIF(j.category, ''::text), NULLIF(cu.category, ''::text))) AS category,
    cu.name AS customer
   FROM production_jobs j
     LEFT JOIN users u ON u.id = j.salesperson_id
     LEFT JOIN customers cu ON cu.id = j.customer_id AND cu.org_id = j.org_id
     LEFT JOIN LATERAL ( SELECT sum(l.amount) AS cost
           FROM job_cost_lines l
          WHERE l.job_id = j.id AND l.status = 'active'::text AND l.deleted_at IS NULL AND l.description IS DISTINCT FROM 'Lender / dealer fee'::text) c ON true
     LEFT JOIN LATERAL ( SELECT sum(pm.amount_cents)::numeric / 100.0 AS collected
           FROM job_payments pm
          WHERE pm.job_id = j.id AND pm.funding_status IS DISTINCT FROM 'pending'::text) p ON true
     LEFT JOIN LATERAL ( SELECT sum(i.total_cents) AS issued_total,
            sum(COALESCE(i.tax_cents, 0)) AS issued_tax
           FROM job_invoices i
          WHERE i.job_id = j.id AND (i.status <> ALL (ARRAY['draft'::invoice_status, 'void'::invoice_status]))) iv ON true
     LEFT JOIN LATERAL ( SELECT sum(i.total_cents - COALESCE(i.tax_cents, 0)) AS lot_extra
           FROM job_invoices i
          WHERE i.job_id = j.id AND (i.status <> ALL (ARRAY['draft'::invoice_status, 'void'::invoice_status])) AND (EXISTS ( SELECT 1
                   FROM lot_work_lines l
                  WHERE l.invoice_id = i.id AND l.removed_at IS NULL))) lx ON true;
