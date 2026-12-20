-- (1) "Start on several lots" (2026-12-19, owner ask, Precision call): a sod crew works 2–3 adjacent lots side by side and
--     the crew lead starts the clock on all of them at once. Still ONE open work entry per person (the partial unique index
--     time_entries_one_open_work is untouched): the entry carries the whole set of lots in two positional arrays (element i of
--     each = lot i: its work order and its job; element 1 = the entry's own work_order_id / production_job_id). Job time is
--     split EVENLY over the lots by the app's one job-time rule (lib/time-tracking.ts entryStops / stopShareSeconds); payroll
--     pays the entry once, as before. NULL = an ordinary one-stop entry (every existing row).
-- (2) rpt_time (report runner): a shared stretch is one row PER LOT with its even share of the hours (columns unchanged; a
--     stable id per lot row for paging; the lots' hours add up to the stretch's).
-- (3) Global search (Cmd-K): a lot job is also found by its lot number and development ("lot 166", "166 wesley": 3+ characters,
--     matched from the start of a word, so "66" or "ot 1" never hit a lot); the
--     subtitle of a job on a lot starts with "Lot 166, Wesley Farms". Same signature, same org scope; jobs with no lot are
--     returned exactly as before. Category limits are applied after the search in the app (lib/global-search.ts), unchanged.
--
-- Additive / nullable only. Deploy: the code runs before this is applied (it reads the columns only when they exist and
-- refuses a several-lots tap with a plain sentence until then).
-- Rollback: DROP INDEX time_entries_shared_job_ids_gin, time_entries_shared_wo_ids_gin;
--           ALTER TABLE public.time_entries DROP CONSTRAINT time_entries_shared_stops_shape, DROP COLUMN shared_work_order_ids, DROP COLUMN shared_job_ids;
--           re-run the rpt_time view of 202611300070 and search_all of 202610240050.

ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS shared_work_order_ids uuid[] NULL;
ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS shared_job_ids uuid[] NULL;

-- Both or neither; same length; 2–6 lots; only on work entries. Every existing row is NULL/NULL, so this validates instantly.
ALTER TABLE public.time_entries DROP CONSTRAINT IF EXISTS time_entries_shared_stops_shape;
ALTER TABLE public.time_entries ADD CONSTRAINT time_entries_shared_stops_shape CHECK (
  (shared_work_order_ids IS NULL AND shared_job_ids IS NULL)
  OR (
    shared_work_order_ids IS NOT NULL AND shared_job_ids IS NOT NULL
    AND cardinality(shared_work_order_ids) = cardinality(shared_job_ids)
    AND cardinality(shared_work_order_ids) BETWEEN 2 AND 6
    AND kind = 'work'
  )
);

-- Readers find a lot's shared entries with `shared_job_ids && {ids}` / `shared_work_order_ids && {ids}` (PostgREST `ov`).
CREATE INDEX IF NOT EXISTS time_entries_shared_job_ids_gin ON public.time_entries USING gin (shared_job_ids) WHERE shared_job_ids IS NOT NULL;
CREATE INDEX IF NOT EXISTS time_entries_shared_wo_ids_gin ON public.time_entries USING gin (shared_work_order_ids) WHERE shared_work_order_ids IS NOT NULL;

-- (2) rpt_time: same columns, same order, same types. A one-stop entry: one row, exactly as before. A shared entry: one row
-- per lot. Its `entry_id` is a stable id of its own (md5 of entry + lot, as a uuid) so the report runner's paging order
-- (work_date, entry_id) never repeats or skips a lot; its hours are the stretch's hundredths split by largest remainder, so
-- the lots of one stretch add up to exactly the stretch's rounded hours.
CREATE OR REPLACE VIEW public.rpt_time WITH (security_invoker = true) AS
SELECT
  CASE WHEN s.n = 1 THEN t.id ELSE md5(t.id::text || ':' || s.ord::text)::uuid END AS entry_id,
  t.org_id,
  arx_private.org_date(t.org_id, t.started_at) AS work_date,
  coalesce(u.full_name, 'Unnamed') AS person,
  coalesce(sc.company_name, 'No crew') AS crew,
  j.job_number,
  w.work_order_number AS visit_number,
  CASE WHEN s.n = 1 THEN round((extract(epoch FROM (t.ended_at - t.started_at)) / 3600.0)::numeric, 2)
       ELSE round(((h.c / s.n) + CASE WHEN s.ord <= h.c % s.n THEN 1 ELSE 0 END)::numeric / 100, 2)
  END AS hours
FROM public.time_entries t
CROSS JOIN LATERAL (SELECT round(extract(epoch FROM (t.ended_at - t.started_at)) / 36.0)::bigint AS c) h
CROSS JOIN LATERAL (
  SELECT t.work_order_id AS wo_id, t.production_job_id AS job_id, 1::bigint AS ord, 1::bigint AS n
  WHERE t.shared_work_order_ids IS NULL
  UNION ALL
  SELECT x.wo_id, x.job_id, x.ord, cardinality(t.shared_work_order_ids)::bigint
  FROM unnest(t.shared_work_order_ids, t.shared_job_ids) WITH ORDINALITY AS x(wo_id, job_id, ord)
  WHERE t.shared_work_order_ids IS NOT NULL
) s
LEFT JOIN public.users u ON u.id = t.user_id
LEFT JOIN public.sub_contractors sc ON sc.id = t.sub_id
LEFT JOIN public.production_jobs j ON j.id = s.job_id
LEFT JOIN public.work_orders w ON w.id = s.wo_id
WHERE t.kind = 'work' AND t.removed_at IS NULL AND t.ended_at IS NOT NULL;

REVOKE ALL ON public.rpt_time FROM anon, authenticated;

-- (3) search_all: the job leg also matches the job's lot ("lot <lot> <development>", the properties row the development board
-- reads: production_jobs.property_id → properties.lot / community). Everything else is copied from 202610240050 unchanged.
CREATE OR REPLACE FUNCTION search_all(
  p_org   uuid,
  p_q     text,
  p_kinds text[],
  p_owner uuid DEFAULT NULL,   -- non-null: only records this user owns (rep-scoped roles)
  p_limit int  DEFAULT 20
)
RETURNS TABLE (kind text, id uuid, title text, subtitle text, score real)
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  WITH q AS (
    SELECT lower(btrim(p_q)) AS t,
           regexp_replace(p_q, '\D', '', 'g') AS digits,
           '%' || replace(replace(replace(lower(btrim(p_q)), '\', '\\'), '%', '\%'), '_', '\_') || '%' AS pat,
           -- lot leg only: the search text as a WORD-START regex (regex characters escaped), so "66" never matches lot 166
           '\m' || regexp_replace(lower(btrim(p_q)), '([.^$*+?(){}|\\\[\]-])', '\\\1', 'g') AS word_re
  ),
  hits AS (
    -- customers
    SELECT 'customer'::text AS kind, c.id, c.name AS title,
           concat_ws(' · ', c.address_text, c.phone) AS subtitle,
           greatest(similarity(lower(c.name), q.t), word_similarity(q.t, lower(coalesce(c.address_text, ''))),
                    CASE WHEN length(q.digits) >= 4 AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') LIKE '%' || q.digits || '%' THEN 1 ELSE 0 END,
                    CASE WHEN lower(coalesce(c.email, '')) LIKE q.pat THEN 0.9 ELSE 0 END) AS score
    FROM customers c, q
    WHERE 'customer' = ANY (p_kinds) AND c.org_id = p_org
      AND (p_owner IS NULL OR c.id IN (SELECT pr.customer_id FROM projects pr WHERE pr.org_id = p_org AND pr.owner_user_id = p_owner AND pr.customer_id IS NOT NULL))
      AND (lower(c.name) LIKE q.pat OR lower(coalesce(c.address_text, '')) LIKE q.pat OR lower(coalesce(c.email, '')) LIKE q.pat
           OR (length(q.digits) >= 4 AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') LIKE '%' || q.digits || '%')
           OR (length(q.t) >= 3 AND word_similarity(q.t, lower(c.name)) >= 0.4) OR (length(q.t) >= 3 AND word_similarity(q.t, lower(coalesce(c.address_text, ''))) >= 0.4))
    UNION ALL
    -- jobs (+ the lot: "lot 166 wesley farms" when the job's property has a lot number)
    SELECT 'job', j.id, 'Job ' || j.job_number,
           concat_ws(' · ', CASE WHEN nullif(btrim(lp.lot), '') IS NOT NULL THEN concat_ws(', ', 'Lot ' || btrim(lp.lot), nullif(btrim(lp.community), '')) END, j.address_text, j.status),
           greatest(similarity(lower(j.job_number), q.t), word_similarity(q.t, lower(coalesce(j.address_text, ''))),
                    CASE WHEN lower(j.job_number) LIKE q.pat THEN 0.95 ELSE 0 END,
                    -- whole words rank first: "lot 1" puts Lot 1 above Lot 10 / Lot 11
                    CASE WHEN lp.lot_text IS NULL OR length(q.t) < 3 THEN 0
                         WHEN position(' ' || q.t || ' ' IN ' ' || lp.lot_text || ' ') > 0 THEN 0.93
                         WHEN lp.lot_text ~ q.word_re THEN 0.9 ELSE 0 END)
    FROM production_jobs j
    CROSS JOIN q
    LEFT JOIN LATERAL (
      SELECT p.lot, p.community,
             CASE WHEN nullif(btrim(p.lot), '') IS NOT NULL THEN lower(concat_ws(' ', 'lot', btrim(p.lot), btrim(p.community))) END AS lot_text
      FROM properties p WHERE p.id = j.property_id AND p.org_id = p_org
    ) lp ON true
    WHERE 'job' = ANY (p_kinds) AND j.org_id = p_org AND j.status <> 'cancelled'
      AND (p_owner IS NULL OR j.salesperson_id = p_owner)
      AND (lower(j.job_number) LIKE q.pat OR lower(coalesce(j.address_text, '')) LIKE q.pat OR (length(q.t) >= 3 AND word_similarity(q.t, lower(coalesce(j.address_text, ''))) >= 0.4)
           OR (lp.lot_text IS NOT NULL AND length(q.t) >= 3 AND lp.lot_text ~ q.word_re))
    UNION ALL
    -- proposals
    SELECT 'proposal', p.id, coalesce(p.customer_name, 'Proposal') || coalesce(' · #' || p.proposal_number::text, ''), concat_ws(' · ', p.customer_phone, p.status),
           greatest(similarity(lower(coalesce(p.customer_name, '')), q.t),
                    CASE WHEN lower(coalesce(p.proposal_number::text, '')) LIKE q.pat THEN 0.95 ELSE 0 END,
                    CASE WHEN length(q.digits) >= 4 AND regexp_replace(coalesce(p.customer_phone, ''), '\D', '', 'g') LIKE '%' || q.digits || '%' THEN 1 ELSE 0 END)
    FROM proposals p, q
    WHERE 'proposal' = ANY (p_kinds) AND p.org_id = p_org
      AND (p_owner IS NULL OR p.created_by = p_owner)
      AND (lower(coalesce(p.customer_name, '')) LIKE q.pat OR lower(coalesce(p.proposal_number::text, '')) LIKE q.pat
           OR (length(q.digits) >= 4 AND regexp_replace(coalesce(p.customer_phone, ''), '\D', '', 'g') LIKE '%' || q.digits || '%')
           OR (length(q.t) >= 3 AND word_similarity(q.t, lower(coalesce(p.customer_name, ''))) >= 0.4))
    UNION ALL
    -- opportunities (by address)
    SELECT 'opportunity', o.id, coalesce(o.address_text, 'Opportunity'), o.status::text,
           word_similarity(q.t, lower(coalesce(o.address_text, '')))
    FROM opportunities o, q
    WHERE 'opportunity' = ANY (p_kinds) AND o.org_id = p_org
      AND (p_owner IS NULL OR o.owner_user_id = p_owner OR o.setter_user_id = p_owner)
      AND (lower(coalesce(o.address_text, '')) LIKE q.pat OR (length(q.t) >= 3 AND word_similarity(q.t, lower(coalesce(o.address_text, ''))) >= 0.4))
  )
  SELECT kind, id, title, subtitle, score::real FROM hits ORDER BY score DESC, title LIMIT greatest(1, least(p_limit, 50));
$$;

REVOKE ALL ON FUNCTION search_all(uuid, text, text[], uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_all(uuid, text, text[], uuid, int) TO service_role;
