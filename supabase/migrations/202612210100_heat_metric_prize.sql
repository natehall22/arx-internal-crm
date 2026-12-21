-- Heats: a "Soft wash sales" metric and a "Prize" reward; a door soft wash sale counts as a full sale (owner, Nathan 2026-12-20).
-- Additive. NOT applied by the builder: the app hides / refuses the new heat options until this runs (probe: the
-- `sisu_prize_redemptions.source_key` column), and sales metrics simply show no soft wash rows before it.
--
-- 1. Enum values (ALTER TYPE ... ADD VALUE is allowed in a transaction as long as the value is not used in it).
ALTER TYPE public.spiff_trigger_metric ADD VALUE IF NOT EXISTS 'soft_wash_sales';
ALTER TYPE public.spiff_reward_type ADD VALUE IF NOT EXISTS 'prize';

-- 2. A heat prize won flows into the prize store's existing requests (requested -> approved -> handed_out, owner only).
--    It costs no points (points = 0; hand-out writes no ledger row) and is made once per (heat, person): source_key
--    'sisu:heat-prize:<heat>:<person>', unique per company over the rows that have one.
ALTER TABLE public.sisu_prize_redemptions ADD COLUMN IF NOT EXISTS source_key text NULL;
ALTER TABLE public.sisu_prize_redemptions DROP CONSTRAINT IF EXISTS sisu_prize_redemptions_points_check;
ALTER TABLE public.sisu_prize_redemptions ADD CONSTRAINT sisu_prize_redemptions_points_check
  CHECK (points > 0 OR (points = 0 AND source_key IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS sisu_prize_redemptions_source_key_uniq
  ON public.sisu_prize_redemptions (org_id, source_key) WHERE source_key IS NOT NULL;

-- 3. rpt_sales: the ONE definition of a sale. Signed installation / repair agreements (unchanged, word for word from
--    202610220010 and the live pg_get_viewdef of 2026-12-20) PLUS door soft wash sales: one row per approval of a
--    'softwash:' quote, at approval time, at the plan's price (before tax), credited to the deal's closer (the soft wash
--    sale credit, lib/deal-sale-credit.ts; the plan's seller when there is no deal); no setter (no setter share).
--    A soft wash sale is off the board when its one visit was cancelled, or its plan ended before any visit was made.
--    agreement_type 'soft_wash' tells the two apart (lib/reporting/period-metrics.ts keys sales by it), and the new last
--    column `is_soft_wash` is the ONE field reports filter / group / export on (All, Soft wash, Everything but soft wash).
CREATE OR REPLACE VIEW public.rpt_sales WITH (security_invoker = true) AS
SELECT c.org_id,
       c.id                       AS contract_id,
       c.agreement_type,
       c.customer_signed_at       AS signed_at,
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
WHERE c.status = 'completed' AND c.agreement_type IN ('installation', 'repair') AND c.customer_signed_at IS NOT NULL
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
    EXISTS (SELECT 1 FROM public.work_orders w WHERE w.service_plan_id = sp.id AND w.org_id = a.org_id AND w.status IS DISTINCT FROM 'cancelled')
    OR (NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.service_plan_id = sp.id AND w.org_id = a.org_id) AND sp.status <> 'ended')
  );

COMMENT ON VIEW public.rpt_sales IS 'Sales: signed installation / repair agreements plus door soft wash sales (agreement_type soft_wash, one per approval). Credited to the deal''s closer (and setter for agreements). is_soft_wash splits them.';

-- 4. rpt_recurring_sales: a soft wash sale is now a full sale, so it leaves the recurring estimate (counted once).
--    Same columns and rows as 202612050041 (matches the live pg_get_viewdef of 2026-12-20) plus the soft wash exclusion.
CREATE OR REPLACE VIEW public.rpt_recurring_sales WITH (security_invoker = true) AS
SELECT a.org_id,
       a.id                       AS approval_id,
       'recurring_estimate'::text AS sale_kind,
       (CASE WHEN EXISTS (
                SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.snapshot -> 'recurring') = 'array' THEN a.snapshot -> 'recurring' ELSE '[]'::jsonb END) r
                 WHERE COALESCE((r ->> 'chosen')::boolean, false) AND jsonb_typeof(r -> 'package') = 'object')
             THEN 'Membership, term total'
             ELSE 'Recurring, est. first season' END)::text AS agreement_type,
       a.approved_at              AS signed_at,
       p.customer_address         AS address,
       (a.recurring_estimate_cents / 100.0)::numeric AS amount,
       a.opportunity_id,
       o.owner_user_id            AS closer_user_id,
       cl.full_name               AS closer,
       o.setter_user_id           AS setter_user_id,
       st.full_name               AS setter,
       o.job_source,
       COALESCE(o.is_self_generated, false) AS is_self_generated
FROM public.quote_approvals a
JOIN public.proposals p ON p.id = a.proposal_id
LEFT JOIN public.opportunities o ON o.id = a.opportunity_id
LEFT JOIN public.users cl ON cl.id = o.owner_user_id
LEFT JOIN public.users st ON st.id = o.setter_user_id
WHERE COALESCE(a.recurring_estimate_cents, 0) > 0
  AND a.finalized_at IS NOT NULL
  AND COALESCE(p.estimate_source_key, '') NOT LIKE 'softwash:%'
  AND EXISTS (SELECT 1 FROM public.service_plans sp WHERE sp.quote_approval_id = a.id AND sp.org_id = a.org_id AND sp.status <> 'ended');

-- 5. rpt_opportunities.is_sold (close rate's "sold"): a deal is sold when it has a sale in rpt_sales, the ONE definition, so a
--    door soft wash deal counts as sold too. Same columns as the live pg_get_viewdef of 2026-12-21; only is_sold changes.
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
REVOKE ALL ON public.rpt_recurring_sales FROM anon, authenticated;
REVOKE ALL ON public.rpt_sales FROM anon, authenticated;
