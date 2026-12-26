-- Two-step sign-in enforced by the DATABASE too (security batch S6, branch sec/s6-mfa). NOT APPLIED — the owner applies it.
-- DB test: supabase/tests/run-two-step-rls.sh (applies this file and runs signed-in queries as a no-app role, an enrolled owner at
-- aal2, and an enrolled owner at aal1 — with authenticated having NO usage on arx_private, like live).
--
-- Why: the app checks two-step in resolveAuthUncached (lib/auth.ts), but a password-only (aal1) Supabase token could be used
-- straight against the Supabase REST API, which never runs that code. This adds, on EVERY public table that has row-level
-- security on (289 in live on 2026-12-22) and on storage.objects, one RESTRICTIVE policy for the `authenticated` role (Supabase's
-- documented MFA pattern): the request's token must be aal2, OR the person has no verified authenticator app. Restrictive = ANDed
-- with the table's existing permissive policies, so it can only take access away, never add it.
--   * service_role (every server route) bypasses RLS: unaffected. anon (public pages, signed upload / download URLs): the
--     policy is only `to authenticated`: unaffected.
--   * people with no app (field roles, and anyone who has not turned it on): NOT EXISTS → true: unaffected.
--   * a required role in the grace window with no app: still reaches REST with a password alone (accepted for the grace window;
--     the app forces set-up when it ends). Documented in docs/rules/access-and-permissions.md.
--   * users table: its update (and every other) policy is covered by the same restrictive policy.
-- A table that turns RLS on LATER does not get the policy by itself: re-run section 4 (idempotent) in that migration.

-- 1. The check. In PUBLIC on purpose: in live, `authenticated` has no USAGE on arx_private, and a policy calling a function in a
--    schema it cannot use fails every query ("permission denied for schema"). SECURITY DEFINER because auth.mfa_factors is not
--    readable by `authenticated`. Service role: no JWT → aal null, auth.uid() null → NOT EXISTS → true.
create or replace function public.mfa_level_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;
revoke all on function public.mfa_level_ok() from public;
revoke all on function public.mfa_level_ok() from anon;
grant execute on function public.mfa_level_ok() to authenticated, service_role;

-- 2. Backup codes (service role only: RLS on, no permissive policies).
create table if not exists public.user_mfa_backup_codes (
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  primary key (user_id, code_hash)
);
alter table public.user_mfa_backup_codes enable row level security;
revoke all on public.user_mfa_backup_codes from anon, authenticated;

-- 3. SECURITY DEFINER functions `authenticated` may call (52 in live, listed 2026-12-22 by a read-only query on pg_proc):
--    they skip RLS, so the restrictive policy does not reach them.
--    Guarded below (they hand back another person's role / sub-contractor id / visible user ids to any caller):
--      get_user_role, get_sub_id_for_user, get_canvass_visible_user_ids.
--    NOT redefined here: get_user_org_id. Migration 202612220200 (sub links) owns its body (sub-login guard); a second writer
--      here would wipe that guard in filename order. It returns only a company id (no row, no value, no write), and every table
--      read that uses it is already refused at aal1 by the restrictive policy below. It is also called per row by ~224 policies,
--      so adding the check inside it would cost a factor lookup per row (supabase/tests/two_step_rls.test.sql times it).
--    Exempt, argued:
--      * 27 trigger functions (area_measurements_check, area_measurements_parent_deleted, create_inspection_status_prompt,
--        crew_day_links_same_org, generate_work_order_number, job_invoices_batch_guard, log_insurance_stage_change,
--        opportunity_referral_partner_source, orgs_seed_trades, orgs_subdomain_alias_guard, orgs_subdomain_keep_alias,
--        production_job_partner_owner_trigger, properties_before_write, property_fill_row, proposal_snapshots_guard,
--        record_user_payroll_active_history, referral_partner_log_assignment, referral_partner_touch_from_activity,
--        referral_partners_release_for_deleted_user, referrals_apply_link_side_effects, referrals_mark_installed_from_job,
--        service_plans_before_write, sync_pending_prompt_closer_on_reassignment, time_tracking_same_org,
--        vendors_one_default_per_trade, visit_collections_guard, work_orders_service_plan_guard): RETURNS trigger, so they cannot
--        be called through the API ("trigger functions can only be called as triggers"); they run only inside a write that the
--        restrictive policy has already allowed or refused.
--      * Boolean access helpers used by policies (can_view_job_board x2, comp_plan_is_mine_self, invoice_is_mine_self,
--        is_admin_or_manager, is_closer_self, is_field_role_self, is_payroll_admin, is_setter_canvasser_self, job_is_mine_self,
--        lead_in_pipeline, lead_is_mine_self, message_visible_to x2, opp_is_mine_self, project_is_mine_self, proposal_is_mine_self,
--        sisu_is_org_admin, user_has_permission): return only true/false about an access rule, never a row, a value or a write.
--      * company_subdomain_for_alias, org_id_for_subdomain: the public company-address lookup (also called with no session).
-- Settings match live exactly (pg_get_functiondef / proconfig, 2026-12-22, after 202612220237 section 5): VOLATILE, SECURITY DEFINER,
-- search_path = public, extensions, pg_temp. CREATE OR REPLACE without a SET clause would drop 0237's pinned search_path.
-- get_canvass_visible_user_ids is rebuilt from its own pg_get_functiondef, so its SET clause is carried over as is.
-- Both also answer only about the person asking (2026-12-26), the same check migration 202612260110 writes: the two files may be
-- applied in either order and neither takes the other's check away (supabase/tests/run-own-id-both-orders.sh).
do $role$
begin
  -- live returns text (`SELECT role::TEXT ...`); an older copy whose return type differs is left alone with a notice.
  if (select prorettype::regtype::text from pg_proc where oid = 'public.get_user_role(uuid)'::regprocedure) = 'text' then
    execute $f$create or replace function public.get_user_role(user_uuid uuid)
      returns text language sql volatile security definer
      set search_path to 'public', 'extensions', 'pg_temp'
      as $b$ select role::text from users where id = user_uuid and (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid()) and public.mfa_level_ok(); $b$$f$;
  else
    raise notice 'get_user_role does not return text here: not guarded';
  end if;
end
$role$;

create or replace function public.get_sub_id_for_user(user_uuid uuid)
returns uuid language sql volatile security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$ select id from sub_contractors where user_id = user_uuid and (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid()) and public.mfa_level_ok() limit 1; $$;

do $guard$
declare def text;
begin
  -- get_canvass_visible_user_ids: same body as live, with the check as its first statement.
  select pg_get_functiondef('public.get_canvass_visible_user_ids(uuid)'::regprocedure) into def;
  if def is not null and position('mfa_level_ok' in def) = 0 then
    def := regexp_replace(def, 'BEGIN', E'BEGIN\n  IF NOT public.mfa_level_ok() THEN\n    RETURN;\n  END IF;', '');
    execute def;
  end if;
exception when undefined_function then
  raise notice 'get_canvass_visible_user_ids not present: skipped';
end
$guard$;

-- 4. The restrictive policy on every public table with RLS on (idempotent). `(select …)` = evaluated once per statement.
do $$
declare r record;
begin
  for r in
    select n.nspname as s, c.relname as t
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity and not c.relispartition
  loop
    execute format('drop policy if exists two_step_required on %I.%I', r.s, r.t);
    execute format(
      'create policy two_step_required on %I.%I as restrictive for all to authenticated using ((select public.mfa_level_ok())) with check ((select public.mfa_level_ok()))',
      r.s, r.t
    );
  end loop;
end $$;

-- 5. storage.objects: same policy, `authenticated` only (the service client and signed upload / download URLs do not run as
--    authenticated). storage.objects belongs to supabase_storage_admin: if this role may not add a policy there, the notice says so
--    and the owner adds it in Storage → Policies with the same expression (nothing else in this file depends on it).
do $st$
begin
  execute 'drop policy if exists two_step_required on storage.objects';
  execute 'create policy two_step_required on storage.objects as restrictive for all to authenticated using ((select public.mfa_level_ok())) with check ((select public.mfa_level_ok()))';
exception when insufficient_privilege then
  raise notice 'storage.objects: not allowed to add two_step_required here; add it in Storage → Policies (restrictive, authenticated, (select public.mfa_level_ok()))';
end
$st$;

-- ROLLBACK (exact):
-- do $$ declare r record; begin
--   for r in select schemaname, tablename from pg_policies where policyname = 'two_step_required' loop
--     execute format('drop policy if exists two_step_required on %I.%I', r.schemaname, r.tablename);
--   end loop;
-- end $$;
-- -- get_user_role / get_sub_id_for_user: the two-step check goes, "only about the person asking" stays (nothing calls them about
-- -- anyone else). To take that off too, and get the exact live bodies of 2026-12-22 back, run AFTER this one:
-- --   supabase/rollbacks/202612260110_user_helpers_own_id_only.rollback.sql
-- create or replace function public.get_user_role(user_uuid uuid) returns text language sql volatile security definer set search_path to 'public', 'extensions', 'pg_temp' as $$ SELECT role::TEXT FROM users WHERE id = user_uuid AND (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid()); $$;
-- create or replace function public.get_sub_id_for_user(user_uuid uuid) returns uuid language sql volatile security definer set search_path to 'public', 'extensions', 'pg_temp' as $$ SELECT id FROM sub_contractors WHERE user_id = user_uuid AND (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid()) LIMIT 1; $$;
-- do $$ declare def text; begin
--   select pg_get_functiondef('public.get_canvass_visible_user_ids(uuid)'::regprocedure) into def;
--   def := regexp_replace(def, E'\n  IF NOT public\\.mfa_level_ok\\(\\) THEN\n    RETURN;\n  END IF;', '', '');
--   execute def;
-- end $$;
-- drop table if exists public.user_mfa_backup_codes;
-- drop function if exists public.mfa_level_ok();
