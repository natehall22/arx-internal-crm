-- Security batch S3: database rules (audit 2026-12-22, findings H3, H4, M1-M6, L1, L4). NOT APPLIED. Needs Nathan's click.
--
-- THREAT: a signed-in user takes their own Supabase token and calls /rest/v1 directly, skipping the app. Principle (house rule
-- "signed-in users never write money, sales or people tables through a user-token client"): writes to credit, money, payroll and other
-- people's data go only through the app's server routes (service client inside the route that gates them). So the member write
-- policies below are dropped, not narrowed. Reads are unchanged except where noted (M1 closers, M6 lead source token).
--
-- APPLY ORDER: deploy the code on branch sec/s3-rls FIRST (it moves the last user-token writers of these tables to the service client and
-- calls the host lookup RPCs with the service key), THEN apply this file. Applied before the code: the inspection "schedule a close"
-- notification/calendar-id writes, the lead sources screen and the company-host lookup would fail until the deploy.
--
-- APP EVIDENCE (branch sec/s3-rls, 2026-12-22; guard: lib/__tests__/rls-s3-user-token-writes.test.ts fails on any new one):
--   every file that makes a user-token client (lib/supabase/server|client|request-client, @supabase/ssr, or createClient with the anon
--   key) was scanned for insert/update/upsert/delete on each table below, and every lib helper handed such a client was traced. Writers
--   found and moved in this branch: app/api/inspections/schedule-close (scheduled_appointments update, close_appointments insert,
--   notifications insert -> service client), app/api/lead-sources + app/admin/campaigns (lead_sources -> service client; token made on
--   the server), components/ops/SoldScopeCard (browser update of production_jobs.linked_proposal_id -> now opens the Financials
--   "Edit source" picker, PATCH /api/ops/jobs/[id]/financial-source, the one writer), app/work-orders/new (two browser notification
--   inserts that named a non-existent column and never worked -> deleted). Not moved: app/api/subs/jobs/[id] PATCH (sub portal, owned
--   by feat/sub-links-close-on-done; it never had an UPDATE policy on production_jobs and subs cannot sign in today). The iPhone app
--   only reads its own users row. No SECURITY INVOKER trigger writes these tables from a table members still write (checked pg_trigger).
--
-- WHAT STILL WORKS, per dropped policy (all through server routes that use the service client):
--   leads UPDATE/DELETE ............ lead edits PATCH /api/leads/[id], canvass pins /api/canvass/*, viewport, inspections/status,
--                                    appointments/[id] reassign, lead delete DELETE /api/leads/[id]. INSERT kept (canvass CSV import).
--   scheduled_appointments ALL x2,
--     UPDATE ....................... /api/appointments/[id] (edit/cancel/delete), inside-sales follow-up, inspections/status,
--                                    close-appointments/submit, leads/[id]/opportunity, schedule-close. SELECT + INSERT policies kept.
--   projects UPDATE/DELETE ......... /api/projects/[id] PATCH, proposals create-project, job routes. INSERT kept.
--   close_appointments UPDATE ...... /api/close-appointments/submit. inspection_results UPDATE: no writer outside service routes.
--   payroll_bonus_lines writes ..... /api/admin/payroll/bonus-lines/[id]/status (owner approval gate), crew incentives placeLines.
--   commissions ALL ................ table unused (0 rows, no writer); "Users can view their own commissions" kept.
--   production_jobs ALL ............ every job writer is a server route (cancel, financial-source, job-commission-base, packets...).
--                                    Reads: "Users can view production jobs in their org" + restrictive policies unchanged.
--   customers INSERT/UPDATE/DELETE . customer create/edit/tax-exempt/terms/price-list routes (all service client, role-gated in TS).
--   pricebooks / pricebook_items ... /api/admin/pricing, /api/admin/proposals, AI price book tools (service client).
--   referrals INSERT + manage ALL .. /api/referrals (service client). Reads kept.
--   notifications INSERT ........... every notifier is server-side. Recipient SELECT/UPDATE (mark read) kept.
--   lead_sources ................... /api/lead-sources (service client; token only to admins/owners). Admin/owner read policy added.
--   "view" ALL policies (M3) ....... re-created as SELECT; writes for these tables are all /api/admin/* service routes.
--   closer_own_records (M1, read) .. company-wide calendar labels: POST /api/calendar/deal-names (service, name only, calendar access);
--                                    dashboard team deal counts: service client (app/dashboard/page.tsx). Job pages: job_mine covered.
--
-- ROLLBACK (exact prod definitions from pg_policies, 2026-12-22; roles {public} unless noted):
--   create policy "Users can update leads" on public.leads for update using (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins can delete leads" on public.leads for delete using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Users can manage their appointments" on public.scheduled_appointments for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view appointments in their org" on public.scheduled_appointments for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can update appointments" on public.scheduled_appointments for update using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can update jobs" on public.projects for update using (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins can delete jobs" on public.projects for delete using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Users can update close_appointments in org" on public.close_appointments for update using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can update inspection_results in org" on public.inspection_results for update using (org_id = get_user_org_id(auth.uid()));
--   create policy payroll_admin_insert on public.payroll_bonus_lines for insert to authenticated with check ((org_id = get_user_org_id(auth.uid())) and is_payroll_admin());
--   create policy payroll_admin_update on public.payroll_bonus_lines for update to authenticated using ((org_id = get_user_org_id(auth.uid())) and is_payroll_admin()) with check ((org_id = get_user_org_id(auth.uid())) and is_payroll_admin());
--   create policy payroll_admin_delete on public.payroll_bonus_lines for delete to authenticated using ((org_id = get_user_org_id(auth.uid())) and is_payroll_admin());
--   create policy "Admins can manage commissions" on public.commissions for all using (org_id in (select users.org_id from users where users.id = auth.uid() and users.role = 'admin'::user_role));
--   create policy "Admins and managers can manage production jobs" on public.production_jobs for all using (org_id in (select users.org_id from users where users.id = auth.uid() and (users.role)::text = any (array['admin'::text, 'manager'::text])));
--   create policy "Users can insert customers" on public.customers for insert with check (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can update customers" on public.customers for update using (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins can delete customers" on public.customers for delete using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can insert pricebooks" on public.pricebooks for insert with check ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can update pricebooks" on public.pricebooks for update using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can delete pricebooks" on public.pricebooks for delete using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can insert pricebook items" on public.pricebook_items for insert with check ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can update pricebook items" on public.pricebook_items for update using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Admins can delete pricebook items" on public.pricebook_items for delete using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Users can view regions in their org" on public.regions for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view teams in their org" on public.teams for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view dashboard settings" on public.dashboard_settings for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins and managers can manage dashboard settings" on public.dashboard_settings for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view appointment types" on public.appointment_types for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view adder categories" on public.adder_categories for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view reports" on public.custom_reports for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Users can view inspection updates" on public.inspection_status_updates for all using (org_id = get_user_org_id(auth.uid()));
--   create policy "Sales reps can create referrals" on public.referrals for insert with check (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins can manage referrals" on public.referrals for all using ((org_id = get_user_org_id(auth.uid())) and (get_user_role(auth.uid()) = any (array['admin'::text, 'regional_manager'::text, 'sales_manager'::text, 'operations'::text])));
--   create policy "Users can insert notifications" on public.notifications for insert with check (org_id = get_user_org_id(auth.uid()));
--   create policy "Admins can manage lead sources" on public.lead_sources for all using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));
--   create policy "Users can view lead sources" on public.lead_sources for select using (org_id = get_user_org_id(auth.uid()));
--   then drop the policies this file creates: every "... (read)" SELECT copy it printed (prod: dashboard_settings, appointment_types,
--   adder_categories, custom_reports: their ALL policy was the only read; commissions / production_jobs / referrals get no copy, a broader
--   SELECT already covers them); "Admins and managers can write dashboard settings"; "Owners and admins can read lead sources"; closer_own_records
--   on customers and opportunities; then drop function public.customer_is_mine_self(uuid), public.deal_is_mine_self(uuid),
--   arx_private.customer_mine(uuid,uuid), arx_private.deal_mine(uuid,uuid).
--   grant execute on function public.org_id_for_subdomain(text), public.company_subdomain_for_alias(text) to anon, authenticated;
--   search_path: run section 5 again with `reset search_path` in place of `set search_path = public, extensions, pg_temp`.
--
-- NOT IN THIS FILE (other branches own them): sub-portal policies (feat/sub-links-close-on-done), stored file-path policies (the H1
-- batch; note "Users can update jobs" on projects is dropped here, so the H1 batch's own drop of it is a no-op with IF EXISTS).
-- Known open: leads/projects/close_appointments/inspection_results INSERT stay member-writable (canvass CSV import still inserts leads
-- with the user token); closer limits on leads, scheduled_appointments and activities are NOT added (the calendar and canvass screens
-- read them company-wide with the user token; move those reads server-side first); work-category limits stay app-only.

begin;
set local lock_timeout = '5s';

-- Sections 1-3 drop by TABLE and COMMAND, whatever the policy is called (prod has hand-made policies outside the repo, e.g.
-- "Users can manage their appointments", and other environments carry older names; a drop by name would miss them, the lesson of
-- 202611100050). Each dropped policy is printed as a NOTICE with its full definition. An ALL policy also granted SELECT: its read is
-- kept as a "(read)" SELECT policy unless a permissive SELECT policy with the same USING and roles already exists, so reads never shrink.
-- RESTRICTIVE policies are never touched.
create or replace function pg_temp.s3_drop_writes(p_table text, p_cmds text[], p_keep_read boolean default true, p_name_like text default null)
returns void language plpgsql as $f$
declare p record; read_name text;
begin
  if to_regclass('public.' || p_table) is null then raise notice 'S3 skip %: table not present', p_table; return; end if;
  for p in select policyname, cmd, roles, qual, with_check from pg_policies
            where schemaname = 'public' and tablename = p_table and permissive = 'PERMISSIVE' and cmd = any (p_cmds)
              and (p_name_like is null or policyname ilike p_name_like)
  loop
    raise notice 'S3 dropping policy "%" on % (% to %) using (%) with check (%)', p.policyname, p_table, p.cmd, p.roles, p.qual, p.with_check;
    if p.cmd = 'ALL' and p_keep_read and p.qual is not null and not exists (
      select 1 from pg_policies s where s.schemaname = 'public' and s.tablename = p_table and s.permissive = 'PERMISSIVE'
        and s.cmd = 'SELECT' and s.qual = p.qual and s.roles = p.roles
    ) then
      read_name := left(p.policyname, 56) || ' (read)';
      execute format('drop policy if exists %I on public.%I', read_name, p_table);
      execute format('create policy %I on public.%I as permissive for select to %s using (%s)',
        read_name, p_table, (select string_agg(quote_ident(r), ', ') from unnest(p.roles) r), p.qual);
      raise notice 'S3   kept its read as "%" (select using %)', read_name, p.qual;
    end if;
    execute format('drop policy %I on public.%I', p.policyname, p_table);
  end loop;
end $f$;

-- ── 1. Pay credit (H3): no member UPDATE / DELETE (INSERT kept; see "Known open" above) ─────────────────────────────────────────
select pg_temp.s3_drop_writes('leads', array['UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('scheduled_appointments', array['UPDATE', 'DELETE', 'ALL']);   -- incl. out-of-repo "Users can manage their appointments"
select pg_temp.s3_drop_writes('projects', array['UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('close_appointments', array['UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('inspection_results', array['UPDATE', 'DELETE', 'ALL']);

-- ── 2. Payroll and money writers (H4): no member write at all ───────────────────────────────────────────────────────────────────
-- Only an owner approves (the status route); nobody edits a line's amount or status through the API. Reads stay
-- (payroll_bonus_lines_select: own lines, or payroll admins; production_jobs: the org SELECT + restrictive closer / field-role rules).
select pg_temp.s3_drop_writes('payroll_bonus_lines', array['INSERT', 'UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('commissions', array['INSERT', 'UPDATE', 'DELETE', 'ALL'], false);   -- no read copy: "Users can view their own commissions" already lets admins read the company
select pg_temp.s3_drop_writes('production_jobs', array['INSERT', 'UPDATE', 'DELETE', 'ALL'], false);   -- no read copy: "Users can view production jobs in their org" already reads the whole company

-- ── 3. Mediums ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- M2 customers (tax_exempt, payment_terms, pricebook_id, category ...) and price books: server routes only.
select pg_temp.s3_drop_writes('customers', array['INSERT', 'UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('pricebooks', array['INSERT', 'UPDATE', 'DELETE', 'ALL']);
select pg_temp.s3_drop_writes('pricebook_items', array['INSERT', 'UPDATE', 'DELETE', 'ALL']);

-- M3 "view" policies that were FOR ALL become SELECT only (their read is kept). Managers keep their own "manage" policies on
-- regions / teams / adder categories; dashboard_settings' "Admins and managers can manage" checked only the company, so it is
-- replaced by a real admin / manager check.
select pg_temp.s3_drop_writes(t, array['ALL', 'INSERT', 'UPDATE', 'DELETE'], true, '%view%')
  from unnest(array['regions', 'teams', 'dashboard_settings', 'appointment_types', 'adder_categories', 'custom_reports', 'inspection_status_updates']) t;
drop policy if exists "Admins and managers can write dashboard settings" on public.dashboard_settings;   -- this file's own (re-run)
select pg_temp.s3_drop_writes('dashboard_settings', array['ALL', 'INSERT', 'UPDATE', 'DELETE'], true);
create policy "Admins and managers can write dashboard settings" on public.dashboard_settings for all
  using ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()))
  with check ((org_id = get_user_org_id(auth.uid())) and is_admin_or_manager(auth.uid()));

-- M4 referrals: no pre-approved / pre-paid referral through the API (status, bonus_amount, paid_at are pay). Reads stay.
select pg_temp.s3_drop_writes('referrals', array['INSERT', 'UPDATE', 'DELETE', 'ALL'], false);   -- no read copy: "Users can view referrals in their org" already reads the whole company

-- M5 notifications: no in-app message to someone else with an arbitrary link. Recipients still read and mark their own (UPDATE kept).
select pg_temp.s3_drop_writes('notifications', array['INSERT']);

-- M6 lead source webhook token (anyone holding it can post leads): no member write; readable through the API by owners / admins only.
select pg_temp.s3_drop_writes('lead_sources', array['INSERT', 'UPDATE', 'DELETE', 'ALL'], false);
select pg_temp.s3_drop_writes('lead_sources', array['SELECT']);
create policy "Owners and admins can read lead sources" on public.lead_sources for select to authenticated
  using ((org_id = get_user_org_id(auth.uid())) and (get_user_role(auth.uid())::text = any (array['admin'::text, 'owner'::text])));

-- M1 closers see only their own customers and deals (owner decision 2026-12-22). ONE rule, the SQL copy of lib/closer-scope.ts:
--   a deal is theirs = lib/threads/visibility.ts ownsDeal over lib/threads/get-thread.ts dealRefsFor: owner, setter, assigned rep,
--     the lead's closer, an appointment's closer (all arx_private.opp_mine) or an appointment's canvasser;
--   a job is theirs = ownsJob: its salesperson, its project's owner, or its project's deal is theirs;
--   a customer is theirs = one of its deals or jobs is theirs (closerCustomerIds).
-- PLUS what the existing closer_own_deals policies (202610290080) already let a closer read, so a job or proposal page they can open
-- never shows a blank customer / deal: a deal they wrote a proposal on (proposal creator), and a job that is theirs by
-- arx_private.job_mine (they created it, own its project, or created / own the deal of its accepted or linked proposal). Superset of
-- the TS rule by exactly those two; the app's own gates still decide what a closer sees on screens.
-- Parity test: lib/__tests__/closer-scope-sql-parity.test.ts. Who is a closer = public.is_closer_self() = isCloserScoped
-- (rep / sales_rep / closer, never a super admin). Field Tech is already under setter_own_work (is_field_role names field_tech).
create or replace function arx_private.deal_mine(p_user uuid, p_opp uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_opp is not null and p_user is not null and (
       arx_private.opp_mine(p_user, p_opp)
    or exists (select 1 from public.scheduled_appointments a where a.opportunity_id = p_opp and a.canvasser_user_id = p_user)
    or exists (select 1 from public.proposals p where p.opportunity_id = p_opp and p.created_by = p_user)
  );
$$;
create or replace function arx_private.customer_mine(p_user uuid, p_customer uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_customer is not null and p_user is not null and (
       exists (select 1 from public.opportunities o where o.customer_id = p_customer and arx_private.deal_mine(p_user, o.id))
    or exists (select 1 from public.production_jobs j left join public.projects pr on pr.id = j.project_id
                where j.customer_id = p_customer
                  and (j.salesperson_id = p_user or arx_private.job_mine(p_user, j.id) or arx_private.deal_mine(p_user, pr.opportunity_id)))
  );
$$;
create or replace function public.deal_is_mine_self(p_opp uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select arx_private.deal_mine(auth.uid(), p_opp); $$;
create or replace function public.customer_is_mine_self(p_customer uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select arx_private.customer_mine(auth.uid(), p_customer); $$;
revoke all on function arx_private.deal_mine(uuid, uuid), arx_private.customer_mine(uuid, uuid) from public, anon, authenticated;
revoke all on function public.deal_is_mine_self(uuid), public.customer_is_mine_self(uuid) from public, anon;
grant execute on function public.deal_is_mine_self(uuid), public.customer_is_mine_self(uuid) to authenticated;

drop policy if exists closer_own_records on public.customers;
create policy closer_own_records on public.customers as restrictive for select to authenticated
  using ((not (select public.is_closer_self())) or public.customer_is_mine_self(id));
drop policy if exists closer_own_records on public.opportunities;
create policy closer_own_records on public.opportunities as restrictive for select to authenticated
  using ((not (select public.is_closer_self())) or public.deal_is_mine_self(id));

-- ── 4. Host lookups are service-only (L1): lib/company-host.ts calls them with the service key (anon only as a no-key fallback). ──
revoke execute on function public.org_id_for_subdomain(text) from anon, authenticated, public;
revoke execute on function public.company_subdomain_for_alias(text) from anon, authenticated, public;
grant execute on function public.org_id_for_subdomain(text), public.company_subdomain_for_alias(text) to service_role;

-- ── 5. Pin search_path (L4): the 128 functions with none set (pg_proc, 2026-12-22, extension members excluded). `extensions` is kept
-- on the path because that is where pgcrypto / pg_trgm / uuid-ossp live and what an unpinned call resolved through before, so no
-- function changes what it calls. A function that is not in this database (another environment) is skipped.
do $$
declare
  sig text;
  sigs constant text[] := array[
    'arx_private.is_field_role(text,text)',
    'arx_private.org_category_label(uuid,text)',
    'arx_private.org_date(uuid,timestamp with time zone)',
    'arx_private.org_today(uuid)',
    'public.canvass_knock_is_door_eligible(text,text)',
    'public.create_inspection_status_prompt()',
    'public.create_production_job_from_project()',
    'public.crew_deduction_cap()',
    'public.crew_deduction_recap()',
    'public.customer_sms_consent_append_only()',
    'public.documents_import_fields_guard()',
    'public.enforce_documents_mvp_rules()',
    'public.enforce_employee_agreement_lifecycle()',
    'public.enforce_photos_storage_path_immutable()',
    'public.enqueue_integration_event(uuid,text,text,text,uuid,jsonb,integer)',
    'public.generate_idempotency_key(uuid,text,uuid,text,integer)',
    'public.generate_job_number()',
    'public.generate_proposal_number(uuid)',
    'public.get_canvass_visible_user_ids(uuid)',
    'public.get_next_co_number(uuid)',
    'public.get_next_job_file_version(uuid,job_file_type)',
    'public.get_sub_id_for_user(uuid)',
    'public.get_unpaid_referrals(uuid,integer)',
    'public.get_user_org_id(uuid)',
    'public.get_user_role(uuid)',
    'public.import_undo_table_ok(text)',
    'public.is_admin_or_manager(uuid)',
    'public.job_insurance_stage_log_no_update()',
    'public.leads_set_assignee_display_names()',
    'public.payment_types_ready()',
    'public.payroll_periods_keep_claim_time()',
    'public.preserve_user_name_on_delete()',
    'public.prevent_documents_hard_delete()',
    'public.prevent_employee_agreement_content_mutation()',
    'public.prevent_employee_agreement_event_mutation()',
    'public.prevent_overlapping_scheduled_appointments()',
    'public.property_address_key(text)',
    'public.property_address_keys(text[])',
    'public.protect_audit_log()',
    'public.quote_approvals_guard()',
    'public.quote_links_same_company()',
    'public.referral_partner_normalize_phone(text)',
    'public.referral_partner_owner_as_of(uuid,timestamp with time zone)',
    'public.referral_partners_before_write()',
    'public.signing_events_append_only()',
    'public.sisu_points_ledger_append_only()',
    'public.support_access_log_append_only()',
    'public.sync_pending_prompt_closer_on_reassignment()',
    'public.update_job_additional_scope_updated_at()',
    'public.update_job_change_orders_updated_at()',
    'public.update_job_product_orders_updated_at()',
    'public.update_order_form_contracts_updated_at()',
    'public.update_roofing_types_updated_at()',
    'public.update_updated_at()',
    'public.update_updated_at_column()',
    'public.user_has_permission(uuid,text)',
    'release_backups.apply_pay_week_1129_withholding()',
    'release_backups.arx_external_pay_history_lines(text)',
    'release_backups.clock_labor_daily(uuid,text,uuid)',
    'release_backups.clock_labor_weekly_candidates(uuid)',
    'release_backups.close_stale_payroll_weeks(uuid,text,interval)',
    'release_backups.force_paid_four_jobs_list()',
    'release_backups.link_orphan_opportunities(text)',
    'release_backups.merge_notes_into_threads(text)',
    'release_backups.name_tokens(text)',
    'release_backups.names_compatible(text,text)',
    'release_backups.opportunity_closed_at_backfill(uuid,text)',
    'release_backups.opportunity_closed_at_candidates()',
    'release_backups.orphan_plan()',
    'release_backups.pay_week_1129_one_offs(text)',
    'release_backups.pay_week_1129_withholding_problems()',
    'release_backups.pc_add(text,text,text[],text,text)',
    'release_backups.pc_build()',
    'release_backups.pc_col_type(text,text)',
    'release_backups.pc_core_tables()',
    'release_backups.pc_fingerprint()',
    'release_backups.pc_keepable()',
    'release_backups.pc_org()',
    'release_backups.pc_pk_cols(text)',
    'release_backups.pc_pk_expr(text)',
    'release_backups.pc_pk_match(text)',
    'release_backups.precision_builder_is_sample(text,uuid)',
    'release_backups.precision_builder_po(text)',
    'release_backups.precision_calc_rate_rows()',
    'release_backups.precision_clear_sample_data(text,text)',
    'release_backups.precision_clear_test_seeds()',
    'release_backups.precision_last_tests(text)',
    'release_backups.precision_pricing_dec19_new_rows()',
    'release_backups.precision_pricing_dec19_retire_rows()',
    'release_backups.precision_real_setup(boolean)',
    'release_backups.precision_sample_derived_tables()',
    'release_backups.precision_sample_guard()',
    'release_backups.precision_sample_hours(text)',
    'release_backups.precision_sample_insert(uuid)',
    'release_backups.precision_sample_org()',
    'release_backups.precision_sample_person_owner(text)',
    'release_backups.precision_sample_recipe()',
    'release_backups.precision_sample_refs()',
    'release_backups.precision_samples(text)',
    'release_backups.preview_pay_week_1129_withholding()',
    'release_backups.ps_at(text,text)',
    'release_backups.ps_id(text)',
    'release_backups.ps_ins(uuid,text,jsonb,text)',
    'release_backups.ps_note()',
    'release_backups.ps_ref(text)',
    'release_backups.psh_guard()',
    'release_backups.psh_id(text)',
    'release_backups.psh_jit(text,integer)',
    'release_backups.psh_org()',
    'release_backups.psh_rows(timestamp with time zone)',
    'release_backups.psh_stops(uuid,date,date)',
    'release_backups.psh_week_ending(date)',
    'release_backups.retype_non_roofing_deals(uuid,text)',
    'release_backups.roof_truth_fix_list()',
    'release_backups.skip_stale_qb_outbox(text,timestamp with time zone)',
    'release_backups.undo_clock_labor_daily(uuid)',
    'release_backups.undo_close_stale_payroll_weeks(uuid,uuid)',
    'release_backups.undo_link_orphan_opportunities()',
    'release_backups.undo_merge_notes_into_threads()',
    'release_backups.undo_opportunity_closed_at_backfill(uuid)',
    'release_backups.undo_pay_week_1129_one_offs(uuid)',
    'release_backups.undo_pay_week_1129_withholding(uuid)',
    'release_backups.undo_precision_clear_sample_data(text)',
    'release_backups.undo_precision_last_tests()',
    'release_backups.undo_precision_sample_hours(text)',
    'release_backups.undo_precision_samples(text)',
    'release_backups.undo_retype_non_roofing_deals(uuid,uuid)',
    'release_backups.undo_skip_stale_qb_outbox()'
  ];
begin
  foreach sig in array sigs loop
    if to_regprocedure(sig) is null then
      raise notice 'skip %: not in this database', sig;
      continue;
    end if;
    execute format('alter function %s set search_path = public, extensions, pg_temp', to_regprocedure(sig));
  end loop;
end $$;

-- Sanity: no permissive member write policy is left on the tables this file locks (prints, never fails).
do $$
declare p record;
begin
  for p in select tablename, policyname, cmd from pg_policies
            where schemaname = 'public' and permissive = 'PERMISSIVE' and cmd in ('UPDATE', 'DELETE', 'ALL')
              and tablename in ('leads', 'scheduled_appointments', 'projects', 'close_appointments', 'inspection_results',
                                'payroll_bonus_lines', 'commissions', 'production_jobs', 'customers', 'pricebooks', 'pricebook_items',
                                'referrals', 'notifications', 'lead_sources')
              and not (tablename = 'notifications' and cmd = 'UPDATE')   -- recipients mark their own read
  loop
    raise notice 'S3 check: still a member write policy: %.% (%)', p.tablename, p.policyname, p.cmd;
  end loop;
end $$;

commit;
