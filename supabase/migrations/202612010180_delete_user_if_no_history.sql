-- Safe user delete (PR 1 of the users offboarding design).
-- Additive: two SECURITY DEFINER functions, no table changes.
--
-- DEPLOY ORDER: apply this migration BEFORE the code. The app has NO fallback: while the function is missing
-- the users DELETE route refuses (503, "User delete isn't ready yet - deactivate them instead") and deletes nothing.
--
-- delete_user_if_no_history, in ONE transaction:
--   1. refuses the caller themself, an owner, someone in another company,
--   2. scans for ANY history WITHOUT a lock (stops at the first real hit, so a person with history never holds a lock),
--   3. only when clean: locks the person's row (FOR UPDATE; an insert that references them takes a KEY SHARE lock on it,
--      so it waits for us and then fails its foreign key instead of slipping in beside the delete), scans AGAIN,
--      and deletes only if still clean. Their own login-time leftovers (grants, settings, saved views, tokens,
--      notifications received, closer-queue row) go with them through ON DELETE CASCADE in the same transaction.
-- What the scan reads (public.user_history_scan, the one definition):
--   * every foreign key column that points at users.id (pg_constraint, so a table added later is covered),
--   * the columns that hold a user id with no foreign key (explicit list),
--   * every uuid[] column in public (mentioned_user_ids, visible_user_ids, crews.members, ...; found from the catalog),
--   * the person's own company row: orgs.settings text (checkups assignee, web-leads owner, email-blast targets ...).
-- Result: {ok:false, code:'has_history', reason:'history'|'setup_only', blocking:[...]}. 'setup_only' = the only
-- references are territory / crew / manager assignments, which the admin can remove.

CREATE OR REPLACE FUNCTION public.user_history_scan(p_user_id uuid, p_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_rec record;
  v_found boolean;
  v_ref text;
  v_tbl text;
  v_col text;
  v_setup text[] := ARRAY[]::text[];
  -- Rows that exist only because the account existed (sign-in / setup leftovers). Not history, deleted with the person.
  v_ignore text[] := ARRAY[
    'user_permissions.user_id', 'user_settings.user_id', 'table_views.user_id', 'dashboard_settings.user_id',
    'announcement_dismissals.user_id', 'oauth_states.user_id', 'ai_oauth_codes.user_id', 'ai_oauth_grants.user_id',
    'mobile_device_tokens.user_id', 'user_google_tokens.user_id', 'user_microsoft_tokens.user_id',
    'time_feed_locks.user_id', 'notifications.recipient_user_id', 'team_closer_queue.user_id'
  ];
  -- Assignments an admin can remove first. They still block the delete, with a different message.
  v_setup_only text[] := ARRAY[
    'canvass_territory_users.user_id', 'crew_members.user_id', 'users.manager_user_id', 'crews.members'
  ];
  -- Columns that hold a user id but have no foreign key (still history).
  v_loose text[] := ARRAY[
    'activities.deleted_by', 'activities.pinned_by', 'canvass_knocks.user_id', 'custom_reports.created_by',
    'industry_profile_log.staff_user_id', 'integration_outbox.skipped_by', 'lead_routing_pointers.last_user_id',
    'leads.pin_attributed_user_id', 'opportunities.assigned_user_id', 'opportunities.setter_user_id',
    'plan_entitlement_log.staff_user_id', 'platform_support_staff.added_by', 'proposal_snapshots.created_by',
    'service_plans.sold_by_user_id', 'signature_request_signers.company_user_id', 'signature_requests.created_by',
    'signature_templates.created_by', 'signing_envelopes.voided_by', 'signing_events.actor_user_id',
    'solar_candidates.verified_by', 'sub_contractors.user_id', 'support_access_grants.ended_by',
    'support_access_grants.granted_by', 'support_access_log.acting_as_user_id', 'support_access_log.staff_user_id',
    'user_comp_plans.created_by_user_id'
  ];
BEGIN
  -- 1. foreign keys to users.id (composite keys: only the column that maps to id).
  FOR v_rec IN
    SELECT DISTINCT c.conrelid::regclass::text AS tbl, a.attname::text AS col
      FROM pg_constraint c
      CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(src, ref)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.src
      JOIN pg_attribute r ON r.attrelid = c.confrelid AND r.attnum = k.ref AND r.attname = 'id'
     WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
  LOOP
    v_ref := regexp_replace(v_rec.tbl, '^public\.', '') || '.' || v_rec.col;
    CONTINUE WHEN v_ref = ANY (v_ignore);
    -- users.manager_user_id also matches the person's own row only if they manage themselves; skip that row.
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1 %s)', v_rec.tbl, v_rec.col,
                   CASE WHEN v_ref = 'users.manager_user_id' THEN 'AND id <> $1' ELSE '' END)
      INTO v_found USING p_user_id;
    IF v_found THEN
      IF v_ref = ANY (v_setup_only) THEN v_setup := v_setup || v_ref;
      ELSE RETURN jsonb_build_object('history', v_ref, 'setup', to_jsonb(v_setup)); END IF;
    END IF;
  END LOOP;

  -- 2. user-id columns with no foreign key.
  FOREACH v_ref IN ARRAY v_loose LOOP
    v_tbl := split_part(v_ref, '.', 1);
    v_col := split_part(v_ref, '.', 2);
    -- A table or column that does not exist in this database has no history to find.
    CONTINUE WHEN to_regclass('public.' || quote_ident(v_tbl)) IS NULL;
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM pg_attribute
       WHERE attrelid = to_regclass('public.' || quote_ident(v_tbl)) AND attname = v_col AND NOT attisdropped);
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE %I = $1)', v_tbl, v_col)
      INTO v_found USING p_user_id;
    IF v_found THEN RETURN jsonb_build_object('history', v_ref, 'setup', to_jsonb(v_setup)); END IF;
  END LOOP;

  -- 3. uuid[] columns (ids inside arrays), found from the catalog.
  FOR v_rec IN
    SELECT c.oid::regclass::text AS tbl, c.relname::text AS rel, a.attname::text AS col
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'uuid[]'::regtype
  LOOP
    v_ref := v_rec.rel || '.' || v_rec.col;
    CONTINUE WHEN v_ref = ANY (v_ignore);
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE $1 = ANY (%I))', v_rec.tbl, v_rec.col)
      INTO v_found USING p_user_id;
    IF v_found THEN
      IF v_ref = ANY (v_setup_only) THEN v_setup := v_setup || v_ref;
      ELSE RETURN jsonb_build_object('history', v_ref, 'setup', to_jsonb(v_setup)); END IF;
    END IF;
  END LOOP;

  -- 4. the person's own company settings (assignee / owner / email-target ids live inside the json).
  IF to_regclass('public.orgs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.orgs'::regclass AND attname = 'settings' AND NOT attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.orgs WHERE id = $1 AND settings::text LIKE ''%'' || $2 || ''%'')'
      INTO v_found USING p_org_id, p_user_id::text;
    IF v_found THEN RETURN jsonb_build_object('history', 'orgs.settings', 'setup', to_jsonb(v_setup)); END IF;
  END IF;

  -- 5. a lead source's own routing override (take-turns userIds) in the person's company.
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.lead_sources') AND attname = 'routing' AND NOT attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.lead_sources WHERE org_id = $1 AND routing::text LIKE ''%'' || $2 || ''%'')'
      INTO v_found USING p_org_id, p_user_id::text;
    IF v_found THEN RETURN jsonb_build_object('history', 'lead_sources.routing', 'setup', to_jsonb(v_setup)); END IF;
  END IF;

  RETURN jsonb_build_object('history', NULL, 'setup', to_jsonb(v_setup));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.delete_user_if_no_history(
  p_user_id uuid,
  p_org_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_user record;
  v_scan jsonb;
BEGIN
  SELECT id, org_id, is_super_admin INTO v_user
    FROM public.users WHERE id = p_user_id AND org_id = p_org_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  IF p_user_id = p_actor_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'self');
  END IF;
  IF coalesce(v_user.is_super_admin, false) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'super_admin');
  END IF;

  -- First pass with NO lock: a person with history is refused without ever holding one.
  v_scan := public.user_history_scan(p_user_id, p_org_id);
  IF v_scan->>'history' IS NOT NULL OR jsonb_array_length(v_scan->'setup') > 0 THEN
    RETURN public.user_history_refusal(v_scan);
  END IF;

  -- Clean: lock the person (inserts naming them now wait), look again, delete only if still clean.
  SELECT id, is_super_admin INTO v_user
    FROM public.users WHERE id = p_user_id AND org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  IF coalesce(v_user.is_super_admin, false) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'super_admin');
  END IF;
  v_scan := public.user_history_scan(p_user_id, p_org_id);
  IF v_scan->>'history' IS NOT NULL OR jsonb_array_length(v_scan->'setup') > 0 THEN
    RETURN public.user_history_refusal(v_scan);
  END IF;

  BEGIN
    DELETE FROM public.users WHERE id = p_user_id AND org_id = p_org_id;
  EXCEPTION WHEN foreign_key_violation THEN
    -- Something we did not list still points at them: treat it as history. The sub-transaction rolled back.
    RETURN jsonb_build_object('ok', false, 'code', 'has_history', 'reason', 'history',
                              'blocking', to_jsonb(ARRAY['(unlisted reference)']));
  END;

  RETURN jsonb_build_object('ok', true);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.user_history_refusal(p_scan jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
  SELECT jsonb_build_object(
    'ok', false, 'code', 'has_history',
    'reason', CASE WHEN p_scan->>'history' IS NULL THEN 'setup_only' ELSE 'history' END,
    'blocking', CASE WHEN p_scan->>'history' IS NULL THEN p_scan->'setup'
                     ELSE to_jsonb(ARRAY[p_scan->>'history']) END);
$fn$;

REVOKE ALL ON FUNCTION public.user_history_scan(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_history_scan(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.user_history_refusal(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_history_refusal(jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.delete_user_if_no_history(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_if_no_history(uuid, uuid, uuid) TO service_role;
