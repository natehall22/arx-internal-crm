-- 202612220200_sub_portal_server_reads.sql — NOT APPLIED (the owner applies migrations)
--
-- 2026-12-22, Nathan: "For security, once a job is done the sub shouldn't be able to access their links to that job."
--
-- The sub portal's database rules let a signed-in sub read its jobs' rows straight from the REST API with its own token, whatever the
-- job's status (finished and cancelled included): production_jobs, customers, files, job_files, production_job_notes, projects,
-- proposals, proposal_line_items, work_orders, work_order_photos. A sub could also UPDATE its own service work orders with no column
-- limit (status back, completed_at moved).
--
-- The app no longer needs any of them: every sub portal read goes through lib/sub-portal.ts (service client, the sub's own company,
-- assigned to this sub, and the finished rule lib/crew-link.ts crewAccessClosed with the company's grace hours), and every sub write
-- (work order completion, its photos) was already made by the service client in POST /api/subs/work-orders/[id]/complete.
-- So the rules are dropped rather than taught the finished rule in SQL (one definition, in TypeScript, no SQL mirror to drift).
--
-- Deploy order: ship the code first (it reads through the service client and works with or without these rules), then apply this.
-- Live check before applying: no sub has a login today (`select count(*) from sub_contractors where user_id is not null` = 0 on
-- 2026-12-22), so nothing a real person uses changes.
--
-- Part 2, the sub deny: a sub login is also a `users` row of the company, so the company-wide member rules ("Users can view
-- production jobs in their org" and the like) would still show it every job of the company. `public.is_sub_user_self()` is true ONLY
-- for a signed-in person linked as a sub (`sub_contractors.user_id = auth.uid()`; false for everyone else, including anon), and one
-- RESTRICTIVE policy `sub_user_deny` FOR ALL TO authenticated (reads and writes; anon is untouched) on each table refuses those people whatever the member rules grant.
-- Restrictive policies only ever narrow: for a non-sub the function is false, so `NOT false` changes nothing. The portal reads and
-- writes through the service client, which skips RLS, so it keeps working for open work.

BEGIN;

DROP POLICY IF EXISTS "Subs can view assigned jobs" ON public.production_jobs;
DROP POLICY IF EXISTS "Subs can view customers for assigned jobs" ON public.customers;
DROP POLICY IF EXISTS "Subs can view shared files" ON public.files;
DROP POLICY IF EXISTS "Subs can view shared job files" ON public.job_files;
DROP POLICY IF EXISTS "Subs can view shared notes" ON public.production_job_notes;
DROP POLICY IF EXISTS "Subs can view projects for assigned jobs" ON public.projects;
DROP POLICY IF EXISTS "Subs can view accepted proposals for assigned jobs" ON public.proposals;
DROP POLICY IF EXISTS "Subs can view proposal line items for assigned jobs" ON public.proposal_line_items;
DROP POLICY IF EXISTS "Subs can view assigned work orders" ON public.work_orders;
DROP POLICY IF EXISTS "Subs can update assigned work orders" ON public.work_orders;
DROP POLICY IF EXISTS "Subs can view their work order photos" ON public.work_order_photos;
DROP POLICY IF EXISTS "Subs can insert photos for their work orders" ON public.work_order_photos;

-- Part 2: the sub deny ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_sub_user_self()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.sub_contractors s WHERE s.user_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.is_sub_user_self() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_sub_user_self() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_sub_user_self() TO authenticated, service_role;
COMMENT ON FUNCTION public.is_sub_user_self() IS 'True only for a signed-in person linked as a subcontractor login (sub_contractors.user_id). Used by the restrictive sub_user_deny policies (migration 202612220200).';

DROP POLICY IF EXISTS sub_user_deny ON public.production_jobs;
CREATE POLICY sub_user_deny ON public.production_jobs AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.customers;
CREATE POLICY sub_user_deny ON public.customers AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.files;
CREATE POLICY sub_user_deny ON public.files AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.job_files;
CREATE POLICY sub_user_deny ON public.job_files AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.projects;
CREATE POLICY sub_user_deny ON public.projects AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.proposals;
CREATE POLICY sub_user_deny ON public.proposals AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.proposal_line_items;
CREATE POLICY sub_user_deny ON public.proposal_line_items AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.production_job_notes;
CREATE POLICY sub_user_deny ON public.production_job_notes AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.work_orders;
CREATE POLICY sub_user_deny ON public.work_orders AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));
DROP POLICY IF EXISTS sub_user_deny ON public.work_order_photos;
CREATE POLICY sub_user_deny ON public.work_order_photos AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));

COMMIT;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- ROLLBACK (exact: the live definitions read from pg_policies on 2026-12-22). Run as one block.
-- ---------------------------------------------------------------------------------------------------------------------------------
-- BEGIN;
-- DROP POLICY IF EXISTS sub_user_deny ON public.production_jobs;
-- DROP POLICY IF EXISTS sub_user_deny ON public.customers;
-- DROP POLICY IF EXISTS sub_user_deny ON public.files;
-- DROP POLICY IF EXISTS sub_user_deny ON public.job_files;
-- DROP POLICY IF EXISTS sub_user_deny ON public.projects;
-- DROP POLICY IF EXISTS sub_user_deny ON public.proposals;
-- DROP POLICY IF EXISTS sub_user_deny ON public.proposal_line_items;
-- DROP POLICY IF EXISTS sub_user_deny ON public.production_job_notes;
-- DROP POLICY IF EXISTS sub_user_deny ON public.work_orders;
-- DROP POLICY IF EXISTS sub_user_deny ON public.work_order_photos;
-- DROP FUNCTION IF EXISTS public.is_sub_user_self();
-- CREATE POLICY "Subs can view assigned jobs" ON public.production_jobs FOR SELECT TO public
--   USING ((assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (assigned_sub_id IS NOT NULL));
-- CREATE POLICY "Subs can view customers for assigned jobs" ON public.customers FOR SELECT TO public
--   USING (id IN (SELECT production_jobs.customer_id FROM production_jobs
--                 WHERE ((production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (production_jobs.customer_id IS NOT NULL))));
-- CREATE POLICY "Subs can view shared files" ON public.files FOR SELECT TO public
--   USING (((share_with_sub = true) OR (photo_tag ~~ 'final_%'::text))
--          AND ((job_id IN (SELECT production_jobs.id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid()))))
--               OR (project_id IN (SELECT production_jobs.project_id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))))));
-- CREATE POLICY "Subs can view shared job files" ON public.job_files FOR SELECT TO public
--   USING ((share_with_sub = true) AND (job_id IN (SELECT production_jobs.id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))));
-- CREATE POLICY "Subs can view shared notes" ON public.production_job_notes FOR SELECT TO public
--   USING ((share_with_sub = true) AND (job_id IN (SELECT production_jobs.id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))));
-- CREATE POLICY "Subs can view projects for assigned jobs" ON public.projects FOR SELECT TO public
--   USING (id IN (SELECT production_jobs.project_id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid()))));
-- CREATE POLICY "Subs can view accepted proposals for assigned jobs" ON public.proposals FOR SELECT TO public
--   USING ((accepted_at IS NOT NULL) AND (project_id IN (SELECT production_jobs.project_id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))));
-- CREATE POLICY "Subs can view proposal line items for assigned jobs" ON public.proposal_line_items FOR SELECT TO public
--   USING (proposal_id IN (SELECT p.id FROM (proposals p JOIN production_jobs pj ON ((pj.project_id = p.project_id)))
--                          WHERE ((p.accepted_at IS NOT NULL) AND (pj.assigned_sub_id = get_sub_id_for_user(auth.uid())))));
-- CREATE POLICY "Subs can view assigned work orders" ON public.work_orders FOR SELECT TO public
--   USING (assigned_sub_id = get_sub_id_for_user(auth.uid()));
-- CREATE POLICY "Subs can update assigned work orders" ON public.work_orders FOR UPDATE TO public
--   USING ((assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (trade IS NULL))
--   WITH CHECK ((assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (trade IS NULL) AND (crew_link_token IS NULL));
-- CREATE POLICY "Subs can view their work order photos" ON public.work_order_photos FOR SELECT TO public
--   USING (work_order_id IN (SELECT work_orders.id FROM work_orders WHERE (work_orders.assigned_sub_id = get_sub_id_for_user(auth.uid()))));
-- CREATE POLICY "Subs can insert photos for their work orders" ON public.work_order_photos FOR INSERT TO public
--   WITH CHECK (work_order_id IN (SELECT work_orders.id FROM work_orders WHERE (work_orders.assigned_sub_id = get_sub_id_for_user(auth.uid()))));
-- COMMIT;
