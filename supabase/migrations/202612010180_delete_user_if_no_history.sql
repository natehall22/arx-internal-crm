-- Safe user delete (PR 1 of the users offboarding design).
-- Additive: one SECURITY DEFINER function, no table changes. The app tolerates this being unapplied
-- (it falls back to its own history check and still refuses anyone with history).
--
-- What it does, in ONE transaction:
--   1. locks the person's row (FOR UPDATE; an insert that references them takes a KEY SHARE lock on it, so
--      it waits for us and then fails its foreign key instead of slipping in beside the delete),
--   2. refuses an owner, the caller themself, someone in another company,
--   3. looks for ANY history: every foreign key that points at users.id (read from pg_constraint, so a table
--      added later is covered) plus the columns that hold a user id with no foreign key (the explicit list),
--   4. only when nothing is found deletes the user. Their own login-time leftovers (grants, settings, saved
--      views, tokens, notifications received, closer-queue row) go with them through ON DELETE CASCADE, in the
--      same transaction: a failed delete can never strip grants and leave the login behind.
-- Pay lines, time, leads, notes, contracts, audit rows etc. are history -> refused ("deactivate instead").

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
  v_rec record;
  v_found boolean;
  v_blocking text[] := ARRAY[]::text[];
  -- Rows that exist only because the account existed (setup / sign-in leftovers). Not history.
  v_ignore text[] := ARRAY[
    'user_permissions.user_id', 'user_settings.user_id', 'table_views.user_id', 'dashboard_settings.user_id',
    'announcement_dismissals.user_id', 'oauth_states.user_id', 'ai_oauth_codes.user_id', 'ai_oauth_grants.user_id',
    'mobile_device_tokens.user_id', 'user_google_tokens.user_id', 'user_microsoft_tokens.user_id',
    'time_feed_locks.user_id', 'notifications.recipient_user_id', 'team_closer_queue.user_id'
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
  v_ref text;
  v_tbl text;
  v_col text;
BEGIN
  SELECT id, org_id, is_super_admin INTO v_user
    FROM public.users WHERE id = p_user_id AND org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  IF p_user_id = p_actor_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'self');
  END IF;
  IF coalesce(v_user.is_super_admin, false) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'super_admin');
  END IF;

  -- Every foreign key column that references users.id (composite keys: only the column that maps to id).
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
    IF v_found THEN v_blocking := v_blocking || v_ref; END IF;
  END LOOP;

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
    IF v_found THEN v_blocking := v_blocking || v_ref; END IF;
  END LOOP;

  IF array_length(v_blocking, 1) IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'has_history', 'blocking', to_jsonb(v_blocking));
  END IF;

  BEGIN
    DELETE FROM public.users WHERE id = p_user_id AND org_id = p_org_id;
  EXCEPTION WHEN foreign_key_violation THEN
    -- Something we did not list still points at them: treat it as history. The sub-transaction rolled back.
    RETURN jsonb_build_object('ok', false, 'code', 'has_history', 'blocking', to_jsonb(ARRAY['(unlisted reference)']));
  END;

  RETURN jsonb_build_object('ok', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.delete_user_if_no_history(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_if_no_history(uuid, uuid, uuid) TO service_role;
