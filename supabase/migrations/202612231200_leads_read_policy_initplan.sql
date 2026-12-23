-- NOT APPLIED. Needs the owner's OK (changes how a row-level security policy is written, not who can read).
--
-- "Users can read leads" calls get_user_org_id(auth.uid()) once per lead row. Wrapping it in a sub-select makes Postgres
-- evaluate it once per query. Same function, same argument, same rows.
--
-- Evidence (production, read only, 2026-12-23, largest company, 18.5k leads, signed in as an owner/admin):
--   count(*) under RLS ................ 703 ms, 37,934 buffers (function in the per-row Filter)
--   same count, function run once ..... 7 ms
--   pg_stat_statements lead counts: 155 to 373 ms average.
-- No index is missing: the plan already uses idx_leads_org_id.
-- setter_own_work is left as is (lead_is_mine_self(id) depends on the row).
--
-- Undo: ALTER POLICY "Users can read leads" ON public.leads USING (org_id = get_user_org_id(auth.uid()));
ALTER POLICY "Users can read leads" ON public.leads
  USING (org_id = (SELECT public.get_user_org_id((SELECT auth.uid()))));
