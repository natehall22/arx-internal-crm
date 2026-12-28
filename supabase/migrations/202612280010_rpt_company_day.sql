-- Reports by the company's own day (2026-12-28). NOT APPLIED: waits for Nathan. The code works the same before and after it.
-- Two views still ask the database server's clock (UTC) which day it is; everything else is cut in code (lib/reporting/run.ts):
--   * rpt_jobs.days_since_sale / aging_bucket used CURRENT_DATE, so a sale aged a day at 7 or 8 in the evening;
--   * rpt_invoices.invoice_date fell back to created_at's UTC day when an invoice has no issue date.
-- Same columns, same order, same types; only those two expressions change. Both helpers exist (202611140010, 202611230010).
-- Bodies: rpt_jobs from 202612160130 (the live definition), rpt_invoices from 202611240020. Compare with
-- pg_get_viewdef before applying: if a later migration replaced either view, start from that one.
-- Rollback: re-run the two CREATE OR REPLACE VIEW statements from those files.

SET LOCAL lock_timeout = '5s';

-- The app reads the report views as service_role (security_invoker), so it must be allowed to run what they call. org_today was
-- revoked from everyone when it was made (202611140010) and never granted: rpt_invoices already calls it, and rpt_jobs will.
grant execute on function arx_private.org_today(uuid) to service_role;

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
            ELSE t.today - j.sale_date
        END AS days_since_sale,
        CASE
            WHEN j.sale_date IS NULL THEN 'no sale date'::text
            WHEN (t.today - j.sale_date) <= 30 THEN '0-30 days'::text
            WHEN (t.today - j.sale_date) <= 60 THEN '31-60 days'::text
            WHEN (t.today - j.sale_date) <= 90 THEN '61-90 days'::text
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
                  WHERE l.invoice_id = i.id AND l.removed_at IS NULL))) lx ON true
     -- The company's own day, not the database server's (UTC): the age of a sale used to turn over at 7 or 8 in the evening.
     LEFT JOIN LATERAL ( SELECT arx_private.org_today(j.org_id) AS today) t ON true;

create or replace view public.rpt_invoices with (security_invoker = true) as
select i.org_id,
       i.id                                         as invoice_id,
       i.invoice_number,
       i.customer_id,
       cu.name                                      as customer,
       i.property_id,
       pr.address_text                              as property,
       i.status,
       coalesce(i.issued_at, arx_private.org_date(i.org_id, i.created_at))    as invoice_date,
       i.due_at,
       i.subtotal_cents / 100.0                     as subtotal,
       coalesce(i.tax_cents, 0) / 100.0             as tax,
       i.total_cents / 100.0                        as total,
       (coalesce(a.applied_cents, 0) + coalesce(i.paid_outside_cents, 0)) / 100.0 as paid,
       greatest(i.total_cents - coalesce(a.applied_cents, 0) - coalesce(i.paid_outside_cents, 0), 0) / 100.0 as balance_due,
       case when i.total_cents - coalesce(a.applied_cents, 0) - coalesce(i.paid_outside_cents, 0) > 0
                 and i.due_at is not null and i.due_at < t.today then (t.today - i.due_at) else null end as days_overdue,
       case when i.total_cents - coalesce(a.applied_cents, 0) - coalesce(i.paid_outside_cents, 0) <= 0 then 'paid'
            when i.due_at is null or i.due_at >= t.today then 'not due yet'
            when t.today - i.due_at <= 30 then '1-30 days late'
            when t.today - i.due_at <= 60 then '31-60 days late'
            when t.today - i.due_at <= 90 then '61-90 days late'
            else 'over 90 days late' end              as aging_bucket,
       -- Service invoices follow the customer's work category (appended last).
       arx_private.org_category_label(i.org_id, nullif(cu.category, '')) as category
from public.job_invoices i
left join public.customers cu on cu.id = i.customer_id and cu.org_id = i.org_id
left join public.properties pr on pr.id = i.property_id and pr.org_id = i.org_id
left join lateral (select arx_private.org_today(i.org_id) as today) t on true
left join lateral (
  select sum(ip.applied_cents) as applied_cents from public.invoice_payments ip where ip.invoice_id = i.id
) a on true
where i.job_id is null
  and i.customer_id is not null
  and i.status in ('sent', 'partially_paid', 'paid');
