-- rpt_recurring_sales: a membership package's estimate is its TERM total (term months x monthly price), not a first season.
-- Same columns, same order, same rows as 202611300120 (checked against the live pg_get_viewdef on 2026-12-05); the ONLY change is
-- agreement_type, which reads 'Membership, term total' when the approval's snapshot has a chosen package line (snapshot.recurring[].package,
-- written by the app from this deploy on). Older approvals keep 'Recurring, est. first season'. Additive; rollback = re-run 202611300120's view.
--
-- LIVE definition compared against (SELECT pg_get_viewdef('public.rpt_recurring_sales'::regclass, true), prod, 2026-12-05),
-- sha256 of the exact text = 18df13a65de2189024d5f151731c99efb5bb8d810500fbe8c3858b95fe6d2013 ; it matches 202611300120 column for column:
--    SELECT a.org_id,
--       a.id AS approval_id,
--       'recurring_estimate'::text AS sale_kind,
--       'Recurring, est. first season'::text AS agreement_type,
--       a.approved_at AS signed_at,
--       p.customer_address AS address,
--       a.recurring_estimate_cents::numeric / 100.0 AS amount,
--       a.opportunity_id,
--       o.owner_user_id AS closer_user_id,
--       cl.full_name AS closer,
--       o.setter_user_id,
--       st.full_name AS setter,
--       o.job_source,
--       COALESCE(o.is_self_generated, false) AS is_self_generated
--      FROM quote_approvals a
--        JOIN proposals p ON p.id = a.proposal_id
--        LEFT JOIN opportunities o ON o.id = a.opportunity_id
--        LEFT JOIN users cl ON cl.id = o.owner_user_id
--        LEFT JOIN users st ON st.id = o.setter_user_id
--     WHERE COALESCE(a.recurring_estimate_cents, 0) > 0 AND a.finalized_at IS NOT NULL AND (EXISTS ( SELECT 1
--              FROM service_plans sp
--             WHERE sp.quote_approval_id = a.id AND sp.org_id = a.org_id AND sp.status <> 'ended'::text));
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
  AND EXISTS (SELECT 1 FROM public.service_plans sp WHERE sp.quote_approval_id = a.id AND sp.org_id = a.org_id AND sp.status <> 'ended');

REVOKE ALL ON public.rpt_recurring_sales FROM anon, authenticated;
COMMENT ON VIEW public.rpt_recurring_sales IS 'Approved recurring service sales: first-season estimate for plans, term total for membership packages (agreement_type says which). One per quote approval with a live plan. Not part of rpt_sales / signed sales.';
