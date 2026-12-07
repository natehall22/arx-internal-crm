-- Comp plans in one section (Nathan, 2026-12-07). NOT applied — apply BEFORE (or with) the code; the screen degrades
-- without it (start dates fall back to tomorrow, a team override on a primary plan / an undo says "needs a database
-- update", ending a person falls back to the old un-audited end date, the original company shows plain role names).
--
-- Additive only: helpers in arx_private, nullable columns, one audit table, CREATE OR REPLACE of existing functions with
-- the SAME signatures and grants, two new functions. No pay row is read or changed by applying it; payroll reads
-- assignments and rate versions, never these functions. The only data written is item 8 (one settings key).
--
--   1. arx_private.org_zone / org_today: the company's calendar from orgs.timezone (SQL twin of lib/timezone.ts
--      orgTimeZone + lib/project-tools/org-today.ts); every comp-plan function below used a hardcoded Eastern date.
--      arx_private.pay_settled_since(org, day): a pay week whose cutoff is on or after that day and that is locked /
--      paid / any status past open, OR is being approved right now (a live Approve claim: lock_claim_token set and
--      lock_claimed_at within 15 minutes) — an undo never rewrites pay that is settled or being settled.
--   2. assign_primary_comp_plan: may start TODAY; refuses when the person already has a row starting on or after the
--      date; keeps the replaced plan's previous end record on the new row (replaced_prev_end) so a cancel restores it.
--   3. assign_management_comp_overlay: may start today; accepts a PRIMARY plan as well as a management_overlay plan (one
--      plan = "Own sales %" + "Team override %"); same same-day refusal; keeps the predecessor's end record; ends the
--      predecessor under a transaction-local flag (arx.overlay_replace) the history trigger checks — never a reason text.
--   4. protect_management_overlay_assignment_history: company "today"; replacement only under that flag; cancelling a
--      row that started TODAY only under the cancel function's flag (arx.overlay_cancel); a restore puts back exactly the
--      end record the cancelled replacement saved.
--   5. Same-day undo (Nathan: start-today stays the default): cancel_scheduled_primary_comp_plan and
--      cancel_management_comp_overlay also cancel a row that starts TODAY and was MADE today (company calendar), unless
--      pay on/after today is settled; cancel_management_overlay_version (new) undoes a team-override rate change that
--      starts today and was made today, or one scheduled later: the version is removed (immutable otherwise; the
--      version trigger allows it only under arx.version_cancel) and its full snapshot + who + why goes to
--      management_overlay_version_cancellations (append-only).
--   6. end_primary_comp_plan (new) + user_comp_plans.ended_at / ended_by_user_id / end_reason: who, when and why.
--   7. end_management_comp_overlay: company "today" only.
--   8. orgs.settings.compPlanRoles for the original company (its role names as company data, see below).
--
-- Rollback: re-run 202612010120 (assign_primary_comp_plan), 202608070002 (assign_management_comp_overlay) and the
-- trigger / end / cancel / version-protection functions from 202608070001; DROP FUNCTION end_primary_comp_plan(...),
-- cancel_management_overlay_version(...), arx_private.org_today / org_zone / pay_settled_since. Columns and the audit
-- table can stay (unread by payroll).

CREATE SCHEMA IF NOT EXISTS arx_private;

-- 1 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION arx_private.org_zone(p_org_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_tz text;
BEGIN
  SELECT btrim(o.timezone) INTO v_tz FROM orgs o WHERE o.id = p_org_id;
  -- orgTimeZone(): a valid IANA zone, else the app default.
  IF v_tz IS NULL OR v_tz = '' OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    v_tz := 'America/New_York';   -- DEFAULT_TIMEZONE (lib/timezone.ts)
  END IF;
  RETURN v_tz;
END;
$$;

CREATE OR REPLACE FUNCTION arx_private.org_today(p_org_id uuid, p_now timestamptz DEFAULT now())
RETURNS date
LANGUAGE sql
STABLE
SET search_path = public
AS $$ SELECT (p_now AT TIME ZONE arx_private.org_zone(p_org_id))::date $$;

CREATE OR REPLACE FUNCTION arx_private.pay_settled_since(p_org_id uuid, p_day date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM payroll_periods p
    WHERE p.org_id = p_org_id
      AND p.cutoff_at >= (p_day::timestamp AT TIME ZONE arx_private.org_zone(p_org_id))
      AND (p.status NOT IN ('open', 'cancelled')
        -- An Approve in progress holds a live claim (lockPayrollPeriod, 15 minutes) before the status changes.
        OR (p.lock_claim_token IS NOT NULL AND p.lock_claimed_at > now() - interval '15 minutes'))
  )
$$;

REVOKE ALL ON FUNCTION arx_private.org_zone(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION arx_private.org_today(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION arx_private.pay_settled_since(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION arx_private.org_zone(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION arx_private.org_today(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION arx_private.pay_settled_since(uuid, date) TO service_role;

-- columns + audit table (the functions below write them) -------------------------------------------------------------
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS ended_at timestamptz NULL;
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS ended_by_user_id uuid NULL;
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS end_reason text NULL;
-- The replaced row's end record before this row replaced it ({effective_to, ended_at, ended_by_user_id, end_reason}).
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS replaced_prev_end jsonb NULL;
ALTER TABLE user_management_comp_overlay_assignments ADD COLUMN IF NOT EXISTS replaced_prev_end jsonb NULL;

CREATE TABLE IF NOT EXISTS management_overlay_version_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL,
  version_snapshot jsonb NOT NULL,
  cancelled_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by_user_id uuid NOT NULL,
  cancellation_reason text NOT NULL CHECK (length(btrim(cancellation_reason)) > 0)
);
ALTER TABLE management_overlay_version_cancellations ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS trg_reject_overlay_version_cancellation_mutation ON management_overlay_version_cancellations;
CREATE TRIGGER trg_reject_overlay_version_cancellation_mutation
BEFORE UPDATE OR DELETE ON management_overlay_version_cancellations
FOR EACH ROW EXECUTE FUNCTION reject_management_overlay_version_mutation();

-- 2 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assign_primary_comp_plan(
  p_org_id UUID,
  p_user_id UUID,
  p_comp_plan_id UUID,
  p_effective_from DATE,
  p_override_percentage NUMERIC,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
  v_assignment_id UUID;
  v_prev user_comp_plans%ROWTYPE;
BEGIN
  IF p_effective_from < v_today THEN
    RAISE EXCEPTION 'primary comp-plan changes cannot start before today';
  END IF;
  IF p_override_percentage IS NOT NULL
    AND (p_override_percentage < 0 OR p_override_percentage > 100) THEN
    RAISE EXCEPTION 'personal plan rate override must be between 0 and 100';
  END IF;
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'change reason is required';
  END IF;

  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id
    AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations')
    AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  PERFORM 1
  FROM users target
  JOIN comp_plans plan
    ON plan.id = p_comp_plan_id
   AND plan.org_id = p_org_id
  WHERE target.id = p_user_id
    AND target.org_id = p_org_id
    AND target.active = true
    AND plan.plan_purpose = 'primary'
    AND plan.is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'active primary plan not found for this person';
  END IF;

  PERFORM 1 FROM user_comp_plans
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from > v_today;
  IF FOUND THEN RAISE EXCEPTION 'a primary comp plan is already scheduled on or after this date'; END IF;

  -- A plan that already started today (or later) cannot be ended the day before it began: undo it or end it instead.
  PERFORM 1 FROM user_comp_plans
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from >= p_effective_from;
  IF FOUND THEN RAISE EXCEPTION 'a primary comp plan already starts on or after this date'; END IF;

  SELECT * INTO v_prev FROM user_comp_plans
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from < p_effective_from
    AND (effective_to IS NULL OR effective_to >= p_effective_from)
  FOR UPDATE;

  IF FOUND THEN
    UPDATE user_comp_plans
    SET effective_to = p_effective_from - 1,
        ended_at = NOW(),
        ended_by_user_id = p_created_by_user_id,
        end_reason = 'Replaced: ' || p_change_reason
    WHERE id = v_prev.id;
  END IF;

  INSERT INTO user_comp_plans (
    org_id, user_id, comp_plan_id, replaced_assignment_id, replaced_prev_end, effective_from, override_percentage,
    created_by_user_id, change_reason
  ) VALUES (
    p_org_id, p_user_id, p_comp_plan_id, v_prev.id,
    CASE WHEN v_prev.id IS NULL THEN NULL ELSE jsonb_build_object(
      'effective_to', v_prev.effective_to, 'ended_at', v_prev.ended_at,
      'ended_by_user_id', v_prev.ended_by_user_id, 'end_reason', v_prev.end_reason) END,
    p_effective_from, p_override_percentage, p_created_by_user_id, p_change_reason
  )
  RETURNING id INTO v_assignment_id;

  RETURN v_assignment_id;
END;
$$;

REVOKE ALL ON FUNCTION assign_primary_comp_plan(UUID, UUID, UUID, DATE, NUMERIC, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assign_primary_comp_plan(UUID, UUID, UUID, DATE, NUMERIC, UUID, TEXT) TO service_role;

-- 6 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION end_primary_comp_plan(
  p_org_id UUID,
  p_assignment_id UUID,
  p_effective_to DATE,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
BEGIN
  IF p_effective_to IS NULL OR p_effective_to < v_today THEN
    RAISE EXCEPTION 'primary comp-plan end date cannot be in the past';
  END IF;
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'end reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  -- Only a plan that has started; a scheduled one is cancelled (cancel_scheduled_primary_comp_plan), never ended.
  UPDATE user_comp_plans
  SET effective_to = p_effective_to,
      ended_at = NOW(),
      ended_by_user_id = p_created_by_user_id,
      end_reason = p_change_reason
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND effective_from <= v_today
    AND effective_from <= p_effective_to
    AND (effective_to IS NULL OR effective_to > p_effective_to);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'current primary comp-plan assignment not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION end_primary_comp_plan(UUID, UUID, DATE, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION end_primary_comp_plan(UUID, UUID, DATE, UUID, TEXT) TO service_role;

-- 5 (primary) --------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cancel_scheduled_primary_comp_plan(
  p_org_id UUID,
  p_assignment_id UUID,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
  v_assignment user_comp_plans%ROWTYPE;
  v_name TEXT;
  v_later_from DATE;
BEGIN
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'cancellation reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  -- A plan that starts later, or one that starts TODAY and was made today (same-day undo).
  SELECT * INTO v_assignment
  FROM user_comp_plans
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND (effective_from > v_today
      OR (effective_from = v_today AND (created_at AT TIME ZONE arx_private.org_zone(p_org_id))::date = v_today))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'future primary comp-plan assignment not found'; END IF;
  -- A later plan would overlap the restored one: cancel that first.
  SELECT u.full_name, later.effective_from INTO v_name, v_later_from
  FROM user_comp_plans later JOIN users u ON u.id = later.user_id
  WHERE later.org_id = p_org_id AND later.user_id = v_assignment.user_id AND later.id <> v_assignment.id
    AND later.effective_from > v_assignment.effective_from
  ORDER BY later.effective_from LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% has another plan starting %. Cancel that one first.', COALESCE(v_name, 'This person'), to_char(v_later_from, 'Mon FMDD');
  END IF;
  IF v_assignment.effective_from = v_today THEN
    -- Undo is for a change made by mistake today, not for one already ended (End, or deactivation ending it).
    IF v_assignment.ended_at IS NOT NULL OR v_assignment.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'This was ended after it started. End the old plan instead.';
    END IF;
    PERFORM 1 FROM users WHERE id = v_assignment.user_id AND org_id = p_org_id AND active = true;
    IF NOT FOUND THEN RAISE EXCEPTION 'This person is turned off, so today''s change cannot be undone.'; END IF;
    IF arx_private.pay_settled_since(p_org_id, v_today) THEN
      RAISE EXCEPTION 'pay for today is already settled';
    END IF;
  END IF;

  INSERT INTO primary_comp_plan_assignment_cancellations (
    org_id, assignment_id, assignment_snapshot, cancelled_by_user_id, cancellation_reason
  ) VALUES (
    p_org_id, v_assignment.id, to_jsonb(v_assignment), p_created_by_user_id, p_change_reason
  );

  DELETE FROM user_comp_plans
  WHERE id = v_assignment.id AND org_id = p_org_id;

  -- Reopen the exact predecessor the cancelled row had ended, back to the end record it had before (open if none).
  UPDATE user_comp_plans
  SET effective_to = NULLIF(v_assignment.replaced_prev_end->>'effective_to', '')::date,
      ended_at = NULLIF(v_assignment.replaced_prev_end->>'ended_at', '')::timestamptz,
      ended_by_user_id = NULLIF(v_assignment.replaced_prev_end->>'ended_by_user_id', '')::uuid,
      end_reason = NULLIF(v_assignment.replaced_prev_end->>'end_reason', '')
  WHERE org_id = p_org_id
    AND user_id = v_assignment.user_id
    AND id = v_assignment.replaced_assignment_id
    AND effective_to = v_assignment.effective_from - 1;
END;
$$;

REVOKE ALL ON FUNCTION cancel_scheduled_primary_comp_plan(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cancel_scheduled_primary_comp_plan(UUID, UUID, UUID, TEXT) TO service_role;

-- 3 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assign_management_comp_overlay(
  p_org_id UUID,
  p_user_id UUID,
  p_comp_plan_id UUID,
  p_lane TEXT,
  p_override_percent NUMERIC,
  p_effective_from DATE,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
  v_assignment_id UUID;
  v_prev user_management_comp_overlay_assignments%ROWTYPE;
  v_existing_rate NUMERIC(5, 2);
BEGIN
  IF p_lane NOT IN ('setter', 'closer') THEN
    RAISE EXCEPTION 'invalid management overlay lane';
  END IF;
  IF p_override_percent < 0 OR p_override_percent > 100 THEN
    RAISE EXCEPTION 'management overlay rate must be between 0 and 100';
  END IF;
  IF p_effective_from < v_today THEN
    RAISE EXCEPTION 'management overlay changes cannot start before today';
  END IF;
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'change reason is required';
  END IF;

  PERFORM 1
  FROM users
  WHERE id = p_created_by_user_id
    AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations')
    AND active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payroll administrator not found';
  END IF;

  PERFORM 1
  FROM users AS manager
  WHERE manager.id = p_user_id
    AND manager.org_id = p_org_id
    AND manager.active = true
    AND EXISTS (
      SELECT 1
      FROM user_manager_assignments AS reporting
      JOIN users AS report
        ON report.id = reporting.user_id
       AND report.org_id = reporting.org_id
       AND report.active = true
      WHERE reporting.org_id = p_org_id
        AND reporting.manager_user_id = manager.id
        AND reporting.effective_from <= p_effective_from
        AND (reporting.effective_to IS NULL OR reporting.effective_to >= p_effective_from)
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'overlay recipient has no direct reports on the effective date';
  END IF;

  -- One plan may carry both parts: a primary plan's team override is an overlay on that same plan.
  PERFORM 1 FROM comp_plans
  WHERE id = p_comp_plan_id
    AND org_id = p_org_id
    AND plan_purpose IN ('primary', 'management_overlay')
    AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'active management overlay plan not found';
  END IF;

  PERFORM 1
  FROM user_management_comp_overlay_assignments
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND lane = p_lane
    AND effective_from > v_today
    AND cancelled_at IS NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'a management overlay is already scheduled on or after this date';
  END IF;

  PERFORM 1
  FROM user_management_comp_overlay_assignments
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND lane = p_lane
    AND effective_from >= p_effective_from
    AND cancelled_at IS NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'a management overlay already starts on or after this date';
  END IF;

  SELECT override_percent
  INTO v_existing_rate
  FROM management_comp_overlay_plan_versions
  WHERE org_id = p_org_id
    AND comp_plan_id = p_comp_plan_id
    AND lane = p_lane
    AND effective_from <= p_effective_from
  ORDER BY effective_from DESC
  LIMIT 1;

  IF v_existing_rate IS NULL OR v_existing_rate IS DISTINCT FROM p_override_percent THEN
    INSERT INTO management_comp_overlay_plan_versions (
      org_id, comp_plan_id, lane, override_percent, effective_from, created_by_user_id, change_reason
    ) VALUES (
      p_org_id, p_comp_plan_id, p_lane, p_override_percent, p_effective_from, p_created_by_user_id, p_change_reason
    )
    ON CONFLICT (org_id, comp_plan_id, lane, effective_from) DO NOTHING;

    SELECT override_percent
    INTO v_existing_rate
    FROM management_comp_overlay_plan_versions
    WHERE org_id = p_org_id
      AND comp_plan_id = p_comp_plan_id
      AND lane = p_lane
      AND effective_from = p_effective_from;
    IF v_existing_rate IS DISTINCT FROM p_override_percent THEN
      RAISE EXCEPTION 'a different management overlay rate already exists on this effective date';
    END IF;
  END IF;

  SELECT * INTO v_prev
  FROM user_management_comp_overlay_assignments
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND lane = p_lane
    AND effective_from < p_effective_from
    AND cancelled_at IS NULL
    AND (effective_to IS NULL OR effective_to >= p_effective_from)
  FOR UPDATE;

  IF FOUND THEN
    -- The history trigger lets THIS row be ended (even yesterday, even if it already had a later end) only while this
    -- transaction-local flag names it.
    PERFORM set_config('arx.overlay_replace', v_prev.id::text, true);
    UPDATE user_management_comp_overlay_assignments
    SET effective_to = p_effective_from - 1,
        ended_at = NOW(),
        ended_by_user_id = p_created_by_user_id,
        end_reason = 'Replaced by scheduled overlay: ' || p_change_reason
    WHERE id = v_prev.id;
    PERFORM set_config('arx.overlay_replace', '', true);
  END IF;

  INSERT INTO user_management_comp_overlay_assignments (
    org_id, user_id, comp_plan_id, replaced_assignment_id, replaced_prev_end, lane, effective_from, created_by_user_id,
    change_reason
  ) VALUES (
    p_org_id, p_user_id, p_comp_plan_id, v_prev.id,
    CASE WHEN v_prev.id IS NULL THEN NULL ELSE jsonb_build_object(
      'effective_to', v_prev.effective_to, 'ended_at', v_prev.ended_at,
      'ended_by_user_id', v_prev.ended_by_user_id, 'end_reason', v_prev.end_reason) END,
    p_lane, p_effective_from, p_created_by_user_id, p_change_reason
  )
  RETURNING id INTO v_assignment_id;

  RETURN v_assignment_id;
END;
$$;

REVOKE ALL ON FUNCTION assign_management_comp_overlay(UUID, UUID, UUID, TEXT, NUMERIC, DATE, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assign_management_comp_overlay(UUID, UUID, UUID, TEXT, NUMERIC, DATE, UUID, TEXT) TO service_role;

-- 4 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION protect_management_overlay_assignment_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(OLD.org_id);
  v_child user_management_comp_overlay_assignments%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'management overlay assignments cannot be deleted';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.comp_plan_id IS DISTINCT FROM OLD.comp_plan_id
    OR NEW.replaced_assignment_id IS DISTINCT FROM OLD.replaced_assignment_id
    OR NEW.replaced_prev_end IS DISTINCT FROM OLD.replaced_prev_end
    OR NEW.lane IS DISTINCT FROM OLD.lane
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
    OR NEW.change_reason IS DISTINCT FROM OLD.change_reason THEN
    RAISE EXCEPTION 'management overlay assignment identity and audit history are immutable';
  END IF;

  -- Cancel: a row that starts later, or (same-day undo, only from cancel_management_comp_overlay) one starting today.
  IF OLD.cancelled_at IS NULL
    AND NEW.cancelled_at IS NOT NULL
    AND NEW.cancelled_by_user_id IS NOT NULL
    AND length(btrim(COALESCE(NEW.cancellation_reason, ''))) > 0
    AND (OLD.effective_from > v_today
      OR (OLD.effective_from = v_today AND current_setting('arx.overlay_cancel', true) = OLD.id::text))
    AND NEW.effective_to IS NOT DISTINCT FROM OLD.effective_to
    AND NEW.ended_at IS NOT DISTINCT FROM OLD.ended_at
    AND NEW.ended_by_user_id IS NOT DISTINCT FROM OLD.ended_by_user_id
    AND NEW.end_reason IS NOT DISTINCT FROM OLD.end_reason THEN
    RETURN NEW;
  END IF;

  -- End: only forward (today or later), never longer than an earlier end.
  IF NEW.cancelled_at IS NOT DISTINCT FROM OLD.cancelled_at
    AND NEW.cancelled_by_user_id IS NOT DISTINCT FROM OLD.cancelled_by_user_id
    AND NEW.cancellation_reason IS NOT DISTINCT FROM OLD.cancellation_reason
    AND OLD.ended_at IS NULL
    AND NEW.ended_at IS NOT NULL
    AND NEW.ended_by_user_id IS NOT NULL
    AND length(btrim(COALESCE(NEW.end_reason, ''))) > 0
    AND NEW.effective_to IS NOT NULL
    AND NEW.effective_to >= GREATEST(OLD.effective_from, v_today)
    AND (OLD.effective_to IS NULL OR NEW.effective_to <= OLD.effective_to) THEN
    RETURN NEW;
  END IF;

  -- Replace: only the row assign_management_comp_overlay names in its transaction-local flag; it may end yesterday (a
  -- replacement starting today) and may already have had a later end (kept on the new row as replaced_prev_end).
  IF current_setting('arx.overlay_replace', true) = OLD.id::text
    AND OLD.cancelled_at IS NULL
    AND NEW.cancelled_at IS NOT DISTINCT FROM OLD.cancelled_at
    AND NEW.cancelled_by_user_id IS NOT DISTINCT FROM OLD.cancelled_by_user_id
    AND NEW.cancellation_reason IS NOT DISTINCT FROM OLD.cancellation_reason
    AND NEW.ended_at IS NOT NULL
    AND NEW.ended_by_user_id IS NOT NULL
    AND length(btrim(COALESCE(NEW.end_reason, ''))) > 0
    AND NEW.effective_to IS NOT NULL
    AND NEW.effective_to >= OLD.effective_from
    AND NEW.effective_to >= v_today - 1
    AND (OLD.effective_to IS NULL OR NEW.effective_to <= OLD.effective_to) THEN
    RETURN NEW;
  END IF;

  -- Restore: cancelling a replacement puts its predecessor back exactly as the replacement saved it.
  IF OLD.ended_at IS NOT NULL
    AND OLD.effective_to IS NOT NULL
    AND OLD.effective_to >= v_today - 1
    AND NEW.cancelled_at IS NOT DISTINCT FROM OLD.cancelled_at
    AND NEW.cancelled_by_user_id IS NOT DISTINCT FROM OLD.cancelled_by_user_id
    AND NEW.cancellation_reason IS NOT DISTINCT FROM OLD.cancellation_reason THEN
    SELECT * INTO v_child
    FROM user_management_comp_overlay_assignments c
    WHERE c.org_id = OLD.org_id
      AND c.user_id = OLD.user_id
      AND c.lane = OLD.lane
      AND c.replaced_assignment_id = OLD.id
      AND c.effective_from = OLD.effective_to + 1
      AND c.cancelled_at IS NOT NULL
      AND c.cancelled_by_user_id IS NOT NULL
      AND length(btrim(COALESCE(c.cancellation_reason, ''))) > 0
    ORDER BY c.cancelled_at DESC
    LIMIT 1;
    IF FOUND
      AND NEW.effective_to IS NOT DISTINCT FROM NULLIF(v_child.replaced_prev_end->>'effective_to', '')::date
      AND NEW.ended_at IS NOT DISTINCT FROM NULLIF(v_child.replaced_prev_end->>'ended_at', '')::timestamptz
      AND NEW.ended_by_user_id IS NOT DISTINCT FROM NULLIF(v_child.replaced_prev_end->>'ended_by_user_id', '')::uuid
      AND NEW.end_reason IS NOT DISTINCT FROM NULLIF(v_child.replaced_prev_end->>'end_reason', '') THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'management overlay assignments may only be cancelled or end-dated through audited payroll operations';
END;
$$;

-- 5 (overlay) --------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cancel_management_comp_overlay(
  p_org_id UUID,
  p_assignment_id UUID,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
  v_row user_management_comp_overlay_assignments%ROWTYPE;
  v_name TEXT;
  v_later_from DATE;
BEGIN
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'cancellation reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  SELECT * INTO v_row
  FROM user_management_comp_overlay_assignments
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND cancelled_at IS NULL
    AND (effective_from > v_today
      OR (effective_from = v_today AND (created_at AT TIME ZONE arx_private.org_zone(p_org_id))::date = v_today))
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'future management overlay assignment not found';
  END IF;
  SELECT u.full_name, later.effective_from INTO v_name, v_later_from
  FROM user_management_comp_overlay_assignments later JOIN users u ON u.id = later.user_id
  WHERE later.org_id = p_org_id AND later.user_id = v_row.user_id AND later.lane = v_row.lane AND later.id <> v_row.id
    AND later.cancelled_at IS NULL AND later.effective_from > v_row.effective_from
  ORDER BY later.effective_from LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% has another team override starting %. Cancel that one first.', COALESCE(v_name, 'This person'), to_char(v_later_from, 'Mon FMDD');
  END IF;
  IF v_row.effective_from = v_today THEN
    IF v_row.ended_at IS NOT NULL OR v_row.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'This was ended after it started. End the old plan instead.';
    END IF;
    IF arx_private.pay_settled_since(p_org_id, v_today) THEN
      RAISE EXCEPTION 'pay for today is already settled';
    END IF;
  END IF;

  PERFORM set_config('arx.overlay_cancel', v_row.id::text, true);
  UPDATE user_management_comp_overlay_assignments
  SET cancelled_at = NOW(),
      cancelled_by_user_id = p_created_by_user_id,
      cancellation_reason = p_change_reason
  WHERE id = v_row.id;
  PERFORM set_config('arx.overlay_cancel', '', true);

  IF v_row.replaced_assignment_id IS NOT NULL THEN
    UPDATE user_management_comp_overlay_assignments
    SET effective_to = NULLIF(v_row.replaced_prev_end->>'effective_to', '')::date,
        ended_at = NULLIF(v_row.replaced_prev_end->>'ended_at', '')::timestamptz,
        ended_by_user_id = NULLIF(v_row.replaced_prev_end->>'ended_by_user_id', '')::uuid,
        end_reason = NULLIF(v_row.replaced_prev_end->>'end_reason', '')
    WHERE id = v_row.replaced_assignment_id
      AND org_id = p_org_id
      AND effective_to = v_row.effective_from - 1
      AND cancelled_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the replaced overlay could not be restored safely';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION cancel_management_comp_overlay(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cancel_management_comp_overlay(UUID, UUID, UUID, TEXT) TO service_role;

-- 5 (team override rate) ---------------------------------------------------------------------------------------------
-- Rate versions stay immutable; the one exception is removing a change that has not paid anything yet (scheduled later,
-- or starting today and made today), only from cancel_management_overlay_version, which keeps the full row.
CREATE OR REPLACE FUNCTION reject_management_overlay_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND TG_TABLE_NAME = 'management_comp_overlay_plan_versions'
    AND current_setting('arx.version_cancel', true) = OLD.id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'management compensation overlay versions are immutable; insert a new effective-dated version';
END;
$$;

CREATE OR REPLACE FUNCTION cancel_management_overlay_version(
  p_org_id UUID,
  p_version_id UUID,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
  v_version management_comp_overlay_plan_versions%ROWTYPE;
  v_on_from DATE;
BEGIN
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'cancellation reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  SELECT * INTO v_version
  FROM management_comp_overlay_plan_versions
  WHERE id = p_version_id
    AND org_id = p_org_id
    AND (effective_from > v_today
      OR (effective_from = v_today AND (created_at AT TIME ZONE arx_private.org_zone(p_org_id))::date = v_today))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'team override change not found or already in use'; END IF;
  IF arx_private.pay_settled_since(p_org_id, v_version.effective_from) THEN
    RAISE EXCEPTION 'pay for that day is already settled';
  END IF;
  -- Anyone put on this plan + lane on or after the change's date is on this rate (an assign from a later date reuses it):
  -- undo them first, never leave them on a rate that is gone.
  SELECT min(effective_from) INTO v_on_from FROM user_management_comp_overlay_assignments
  WHERE org_id = p_org_id AND comp_plan_id = v_version.comp_plan_id AND lane = v_version.lane
    AND effective_from >= v_version.effective_from AND cancelled_at IS NULL;
  IF v_on_from IS NOT NULL THEN
    RAISE EXCEPTION 'Someone is on this rate from %. Undo that first.', to_char(v_on_from, 'Mon FMDD');
  END IF;

  INSERT INTO management_overlay_version_cancellations (org_id, version_id, version_snapshot, cancelled_by_user_id, cancellation_reason)
  VALUES (p_org_id, v_version.id, to_jsonb(v_version), p_created_by_user_id, p_change_reason);

  PERFORM set_config('arx.version_cancel', v_version.id::text, true);
  DELETE FROM management_comp_overlay_plan_versions WHERE id = v_version.id AND org_id = p_org_id;
  PERFORM set_config('arx.version_cancel', '', true);
END;
$$;

REVOKE ALL ON FUNCTION cancel_management_overlay_version(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cancel_management_overlay_version(UUID, UUID, UUID, TEXT) TO service_role;

-- 7 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION end_management_comp_overlay(
  p_org_id UUID,
  p_assignment_id UUID,
  p_effective_to DATE,
  p_created_by_user_id UUID,
  p_change_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := arx_private.org_today(p_org_id);
BEGIN
  IF p_effective_to < v_today THEN
    RAISE EXCEPTION 'management overlay end date cannot be in the past';
  END IF;
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'end reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  UPDATE user_management_comp_overlay_assignments
  SET effective_to = p_effective_to,
      ended_at = NOW(),
      ended_by_user_id = p_created_by_user_id,
      end_reason = p_change_reason
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND effective_from <= p_effective_to
    AND effective_from <= v_today
    AND cancelled_at IS NULL
    AND ended_at IS NULL
    AND (effective_to IS NULL OR effective_to > p_effective_to);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'current management overlay assignment not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION end_management_comp_overlay(UUID, UUID, DATE, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION end_management_comp_overlay(UUID, UUID, DATE, UUID, TEXT) TO service_role;

-- 8 ------------------------------------------------------------------------------------------------------------------
UPDATE orgs
SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('compPlanRoles', jsonb_build_object(
  'roles', jsonb_build_array(
    jsonb_build_object('role', 'canvasser', 'label', 'Field Marketer', 'note', 'Ladder rung 1 — base %; weekly floor is a separate program'),
    jsonb_build_object('role', 'setter', 'label', 'Senior Field Marketer', 'note', 'Ladder rung 2 — base % + inspection %'),
    jsonb_build_object('role', 'sales_rep', 'label', 'Closer', 'note', 'Ladder rung 3 — the role closers hold today'),
    jsonb_build_object('role', 'closer', 'label', 'Closer (alt slug)', 'note', 'No users hold this slug today'),
    jsonb_build_object('role', 'setter_manager', 'label', 'Setter Manager', 'note', 'Ladder rung 4 — base % + inspection % + team override'),
    jsonb_build_object('role', 'sales_manager', 'label', 'Sales Manager', 'note', 'Ladder rung 5 — base % + self-gen + inspection % + override'),
    jsonb_build_object('role', 'regional_setter_manager', 'label', 'Regional Setter Manager'),
    jsonb_build_object('role', 'regional_manager', 'label', 'Regional Manager'),
    jsonb_build_object('role', 'inside_sales', 'label', 'Inside Sales'),
    jsonb_build_object('role', 'call_center', 'label', 'Call Center'),
    jsonb_build_object('role', 'operations', 'label', 'Operations')
  ),
  'newPlanRoles', jsonb_build_array('sales_rep')
))
WHERE original_brand IS TRUE
  AND NOT (COALESCE(settings, '{}'::jsonb) ? 'compPlanRoles');

COMMENT ON COLUMN comp_plans.plan_purpose IS
  'primary plans pay a user''s own production and may also carry a team override (overlay assignments on the same plan); management_overlay plans carry only a team override.';

SELECT pg_notify('pgrst', 'reload schema');
