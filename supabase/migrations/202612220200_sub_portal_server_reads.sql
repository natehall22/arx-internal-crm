-- 202612220200_sub_portal_server_reads.sql — APPLIED to production 2026-12-22 (owner approved)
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
-- Part 2, the sub deny, at the root: a sub login is also a `users` row of the company, so ~270 company-member rules would show it the
-- whole company. A "sub-only login" (`arx_private.is_sub_only_login`: users.role = 'sub', not a super admin) now
--   * gets NULL from get_user_org_id(), which 222 member rules call, so every one of them refuses it in one place;
--   * reads no `users` row (restrictive sub_user_deny on users), so the 48 rules that read the company through
--     `org_id IN (SELECT users.org_id FROM users WHERE users.id = auth.uid())` refuse it too;
--   * is refused outright on the ten job tables (restrictive sub_user_deny FOR ALL TO authenticated).
-- A staff login that is ALSO linked as a sub contact keeps its staff role and is NOT affected. Everyone else: unchanged (the helper is
-- false for them). The portal runs on the service client, which skips RLS. A guard trigger refuses linking a login to a sub company or
-- handing out the sub role from a browser token; the app refuses the sub role too (lib/role-presets.ts SUB_LOGIN_ROLE).
-- DB test: supabase/tests/run-sub-login-deny.sh (prod baseline + every pending migration; staff unaffected, subs denied, rollback exact).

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
-- A "sub-only login" is a users row with role 'sub' (and not a super admin). A staff login that is ALSO linked as a sub contact
-- (sub_contractors.user_id) keeps its staff role and is NOT affected: the link alone never denies. No row has role 'sub' today, and
-- nothing in the app can give it (createTeamMember / PUT /api/admin/users refuse it; the guard below refuses it from a browser token).
CREATE OR REPLACE FUNCTION arx_private.is_sub_only_login(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.users u WHERE u.id = p_user AND u.role::text = 'sub' AND NOT coalesce(u.is_super_admin, false)
  );
$$;
REVOKE ALL ON FUNCTION arx_private.is_sub_only_login(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION arx_private.is_sub_only_login(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION arx_private.is_sub_only_login(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_sub_user_self()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT auth.uid() IS NOT NULL AND arx_private.is_sub_only_login(auth.uid());
$$;
REVOKE ALL ON FUNCTION public.is_sub_user_self() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_sub_user_self() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_sub_user_self() TO authenticated, service_role;
COMMENT ON FUNCTION public.is_sub_user_self() IS 'True only for a signed-in sub-only login (users.role = sub, not a super admin; a staff login linked as a sub contact is false). Used by the restrictive sub_user_deny policies (migration 202612220200).';

-- The root: 222 company-member policies call get_user_org_id(auth.uid()). A sub-only login gets NULL (no company), so every one of
-- them refuses it in one place (org_id = NULL is never true). Everyone else: the same org_id as before. Search path pinned.
CREATE OR REPLACE FUNCTION public.get_user_org_id(user_uuid uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT u.org_id FROM public.users u WHERE u.id = user_uuid AND (u.role::text <> 'sub' OR coalesce(u.is_super_admin, false));
$$;

-- The other 48 member policies read the company through `org_id IN (SELECT users.org_id FROM users WHERE users.id = auth.uid())`,
-- which goes through the users table's own rules: a sub-only login reads no users row (not even its own), so those refuse it too.
-- The app reads profiles with the service client (lib/auth.ts), so sign-in is unaffected.

-- Nobody links a login to a sub company or hands out the sub role from a browser token (server only, like guard_users_category_limit).
CREATE OR REPLACE FUNCTION public.guard_sub_login_links()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                          (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
                          '');
begin
  if v_role in ('service_role', '') then
    return new;
  end if;
  if tg_table_name = 'sub_contractors' then
    if (tg_op = 'INSERT' and new.user_id is not null) or (tg_op = 'UPDATE' and new.user_id is distinct from old.user_id) then
      raise exception 'A sub company login can only be linked by the server' using errcode = '42501';
    end if;
  elsif tg_table_name = 'users' then
    if new.role::text = 'sub' and (tg_op = 'INSERT' or old.role::text is distinct from 'sub') then
      raise exception 'The sub role can only be set by the server' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
DROP TRIGGER IF EXISTS guard_sub_login_links ON public.sub_contractors;
CREATE TRIGGER guard_sub_login_links BEFORE INSERT OR UPDATE OF user_id ON public.sub_contractors FOR EACH ROW EXECUTE FUNCTION public.guard_sub_login_links();
DROP TRIGGER IF EXISTS guard_sub_login_links ON public.users;
CREATE TRIGGER guard_sub_login_links BEFORE INSERT OR UPDATE OF role ON public.users FOR EACH ROW EXECUTE FUNCTION public.guard_sub_login_links();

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
DROP POLICY IF EXISTS sub_user_deny ON public.users;
CREATE POLICY sub_user_deny ON public.users AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));

COMMIT;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- ROLLBACK (exact: the live definitions read from pg_policies on 2026-12-22). Run as one block.
-- ORDER: run 202612220300's ROLLBACK FIRST. 0300 (applied after this) redefines get_user_org_id with this file's sub guard plus an
-- active guard; its rollback restores this file's body. Running this one first and then 0300's would leave the sub guard in place.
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
-- DROP POLICY IF EXISTS sub_user_deny ON public.users;
-- DROP TRIGGER IF EXISTS guard_sub_login_links ON public.sub_contractors;
-- DROP TRIGGER IF EXISTS guard_sub_login_links ON public.users;
-- DROP FUNCTION IF EXISTS public.guard_sub_login_links();
-- DROP FUNCTION IF EXISTS public.is_sub_user_self();
-- DROP FUNCTION IF EXISTS arx_private.is_sub_only_login(uuid);
-- CREATE OR REPLACE FUNCTION public.get_user_org_id(user_uuid uuid)
--  RETURNS uuid
--  LANGUAGE sql
--  SECURITY DEFINER
-- AS $function$
--   SELECT org_id FROM users WHERE id = user_uuid;
-- $function$;
-- ALTER FUNCTION public.get_user_org_id(uuid) VOLATILE;
-- ALTER FUNCTION public.get_user_org_id(uuid) RESET search_path;
-- CREATE POLICY "Subs can view assigned jobs" ON public.production_jobs FOR SELECT TO public
--   USING ((assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (assigned_sub_id IS NOT NULL));
-- CREATE POLICY "Subs can view customers for assigned jobs" ON public.customers FOR SELECT TO public
--   USING (id IN (SELECT production_jobs.customer_id FROM production_jobs
--                 WHERE ((production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())) AND (production_jobs.customer_id IS NOT NULL))));
-- CREATE POLICY "Subs can view shared files" ON public.files FOR SELECT TO public
--   USING ((((share_with_sub = true) OR (photo_tag ~~ 'final_%'::text)) AND ((job_id IN (SELECT production_jobs.id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))) OR (project_id IN (SELECT production_jobs.project_id FROM production_jobs WHERE (production_jobs.assigned_sub_id = get_sub_id_for_user(auth.uid())))))));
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
