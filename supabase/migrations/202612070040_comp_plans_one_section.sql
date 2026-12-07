-- Comp plans in one section (Nathan, 2026-12-07). NOT applied — apply BEFORE relying on the new behaviour; the screen
-- degrades without it (start dates fall back to tomorrow, a team override on a primary plan says "needs a database update",
-- ending a person falls back to the old un-audited end date).
--
-- Additive only: one new helper, three nullable columns, CREATE OR REPLACE of existing functions with the SAME
-- signatures and grants, and one new function. No row is read or changed by applying it; no pay result changes
-- (payroll reads assignments and versions, never these functions).
--
--   1. arx_private.org_today(org, now): the company's calendar date from orgs.timezone (SQL twin of lib/timezone.ts
--      orgTimeZone + lib/project-tools/org-today.ts). Every comp-plan function below used a hardcoded Eastern date.
--   2. assign_primary_comp_plan: may start TODAY (was: after today); refuses when the person already has a row starting on
--      or after the date (no end date before its own start); company "today".
--   3. assign_management_comp_overlay: may start today; accepts a PRIMARY plan as well as a management_overlay plan, so
--      one plan can carry "Own sales %" and "Team override %"; same same-day refusal; company "today".
--   4. protect_management_overlay_assignment_history: company "today"; lets a replacement that starts today end the
--      previous overlay yesterday (only rows ended with the replacement reason the assign function writes).
--   5. end_/cancel_management_comp_overlay, cancel_scheduled_primary_comp_plan: company "today" only.
--   6. end_primary_comp_plan (new) + user_comp_plans.ended_at / ended_by_user_id / end_reason: ending a person's plan
--      records who, when and why (the route used to write effective_to with no reason).
--   7. Company data instead of a code branch ("treat ARX like any subscriber", Nathan): the original company's comp plan
--      role names become ITS setting, orgs.settings.compPlanRoles = { roles: [{role,label,note}], newPlanRoles }, filled
--      with exactly the list its screen showed (lib/comp-plan-roles.ts COMP_PLAN_ROLE_OPTIONS) and its new-plan default
--      ['sales_rep']. Only written where the key is missing. Undo: UPDATE orgs SET settings = settings - 'compPlanRoles'
--      WHERE original_brand AND settings->'compPlanRoles' = <the value below>.
--   APPLY BEFORE (or with) the code: until then the original company's screen shows the plain role names.
--
-- Rollback: re-run 202612010120 (assign_primary_comp_plan), 202608070002 (assign_management_comp_overlay) and the
-- trigger / end / cancel functions from 202608070001; DROP FUNCTION end_primary_comp_plan(...), arx_private.org_today(...).
-- The three columns can stay (nullable, unread by payroll).

CREATE SCHEMA IF NOT EXISTS arx_private;

-- 1 ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION arx_private.org_today(p_org_id uuid, p_now timestamptz DEFAULT now())
RETURNS date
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
  RETURN (p_now AT TIME ZONE v_tz)::date;
END;
$$;

REVOKE ALL ON FUNCTION arx_private.org_today(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION arx_private.org_today(uuid, timestamptz) TO service_role;

-- 6 (columns first: the functions below write them) -----------------------------------------------------------------
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS ended_at timestamptz NULL;
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS ended_by_user_id uuid NULL;
ALTER TABLE user_comp_plans ADD COLUMN IF NOT EXISTS end_reason text NULL;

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
  v_replaced_assignment_id UUID;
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

  -- A plan that already started today (or later) cannot be ended the day before it began: cancel or end it instead.
  PERFORM 1 FROM user_comp_plans
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from >= p_effective_from;
  IF FOUND THEN RAISE EXCEPTION 'a primary comp plan already starts on or after this date'; END IF;

  UPDATE user_comp_plans
  SET effective_to = p_effective_from - 1,
      ended_at = NOW(),
      ended_by_user_id = p_created_by_user_id,
      end_reason = 'Replaced: ' || p_change_reason
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from < p_effective_from
    AND (effective_to IS NULL OR effective_to >= p_effective_from)
  RETURNING id INTO v_replaced_assignment_id;

  INSERT INTO user_comp_plans (
    org_id, user_id, comp_plan_id, replaced_assignment_id, effective_from, override_percentage, created_by_user_id, change_reason
  ) VALUES (
    p_org_id, p_user_id, p_comp_plan_id, v_replaced_assignment_id, p_effective_from, p_override_percentage, p_created_by_user_id, p_change_reason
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

-- 5 ------------------------------------------------------------------------------------------------------------------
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
BEGIN
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'cancellation reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  SELECT * INTO v_assignment
  FROM user_comp_plans
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND effective_from > v_today
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'future primary comp-plan assignment not found'; END IF;

  INSERT INTO primary_comp_plan_assignment_cancellations (
    org_id, assignment_id, assignment_snapshot, cancelled_by_user_id, cancellation_reason
  ) VALUES (
    p_org_id, v_assignment.id, to_jsonb(v_assignment), p_created_by_user_id, p_change_reason
  );

  DELETE FROM user_comp_plans
  WHERE id = v_assignment.id AND org_id = p_org_id;

  -- Reopen the exact predecessor the cancelled row had ended (its end audit goes with it).
  UPDATE user_comp_plans
  SET effective_to = NULL,
      ended_at = NULL,
      ended_by_user_id = NULL,
      end_reason = NULL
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
  v_replaced_assignment_id UUID;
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

  UPDATE user_management_comp_overlay_assignments
  SET effective_to = p_effective_from - 1,
      ended_at = NOW(),
      ended_by_user_id = p_created_by_user_id,
      end_reason = 'Replaced by scheduled overlay: ' || p_change_reason
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND lane = p_lane
    AND effective_from < p_effective_from
    AND cancelled_at IS NULL
    AND (effective_to IS NULL OR effective_to >= p_effective_from)
  RETURNING id INTO v_replaced_assignment_id;

  INSERT INTO user_management_comp_overlay_assignments (
    org_id, user_id, comp_plan_id, replaced_assignment_id, lane, effective_from, created_by_user_id, change_reason
  ) VALUES (
    p_org_id, p_user_id, p_comp_plan_id, v_replaced_assignment_id, p_lane, p_effective_from, p_created_by_user_id, p_change_reason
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
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'management overlay assignments cannot be deleted';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.comp_plan_id IS DISTINCT FROM OLD.comp_plan_id
    OR NEW.replaced_assignment_id IS DISTINCT FROM OLD.replaced_assignment_id
    OR NEW.lane IS DISTINCT FROM OLD.lane
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
    OR NEW.change_reason IS DISTINCT FROM OLD.change_reason THEN
    RAISE EXCEPTION 'management overlay assignment identity and audit history are immutable';
  END IF;

  IF OLD.cancelled_at IS NULL
    AND NEW.cancelled_at IS NOT NULL
    AND NEW.cancelled_by_user_id IS NOT NULL
    AND length(btrim(COALESCE(NEW.cancellation_reason, ''))) > 0
    AND OLD.effective_from > v_today
    AND NEW.effective_to IS NOT DISTINCT FROM OLD.effective_to
    AND NEW.ended_at IS NOT DISTINCT FROM OLD.ended_at
    AND NEW.ended_by_user_id IS NOT DISTINCT FROM OLD.ended_by_user_id
    AND NEW.end_reason IS NOT DISTINCT FROM OLD.end_reason THEN
    RETURN NEW;
  END IF;

  IF NEW.cancelled_at IS NOT DISTINCT FROM OLD.cancelled_at
    AND NEW.cancelled_by_user_id IS NOT DISTINCT FROM OLD.cancelled_by_user_id
    AND NEW.cancellation_reason IS NOT DISTINCT FROM OLD.cancellation_reason
    AND OLD.ended_at IS NULL
    AND NEW.ended_at IS NOT NULL
    AND NEW.ended_by_user_id IS NOT NULL
    AND length(btrim(COALESCE(NEW.end_reason, ''))) > 0
    AND NEW.effective_to IS NOT NULL
    AND (
      NEW.effective_to >= GREATEST(OLD.effective_from, v_today)
      -- A replacement starting TODAY ends the previous overlay yesterday (assign_management_comp_overlay only).
      OR (NEW.effective_to = v_today - 1
          AND NEW.effective_to >= OLD.effective_from
          AND NEW.end_reason LIKE 'Replaced by scheduled overlay: %')
    )
    AND (OLD.effective_to IS NULL OR NEW.effective_to <= OLD.effective_to) THEN
    RETURN NEW;
  END IF;

  IF OLD.ended_at IS NOT NULL
    AND OLD.effective_to IS NOT NULL
    AND OLD.effective_to >= v_today
    AND NEW.effective_to IS NULL
    AND NEW.ended_at IS NULL
    AND NEW.ended_by_user_id IS NULL
    AND NEW.end_reason IS NULL
    AND NEW.cancelled_at IS NOT DISTINCT FROM OLD.cancelled_at
    AND NEW.cancelled_by_user_id IS NOT DISTINCT FROM OLD.cancelled_by_user_id
    AND NEW.cancellation_reason IS NOT DISTINCT FROM OLD.cancellation_reason
    AND EXISTS (
      SELECT 1
      FROM user_management_comp_overlay_assignments cancelled_child
      WHERE cancelled_child.org_id = OLD.org_id
        AND cancelled_child.user_id = OLD.user_id
        AND cancelled_child.lane = OLD.lane
        AND cancelled_child.replaced_assignment_id = OLD.id
        AND cancelled_child.effective_from = OLD.effective_to + 1
        AND cancelled_child.cancelled_at IS NOT NULL
        AND cancelled_child.cancelled_by_user_id IS NOT NULL
        AND length(btrim(COALESCE(cancelled_child.cancellation_reason, ''))) > 0
    ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'management overlay assignments may only be cancelled or end-dated through audited payroll operations';
END;
$$;

-- 5 ------------------------------------------------------------------------------------------------------------------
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
  v_replaced_assignment_id UUID;
  v_effective_from DATE;
BEGIN
  IF length(btrim(COALESCE(p_change_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'cancellation reason is required';
  END IF;
  PERFORM 1 FROM users
  WHERE id = p_created_by_user_id AND org_id = p_org_id
    AND role IN ('admin', 'owner', 'operations') AND active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll administrator not found'; END IF;

  UPDATE user_management_comp_overlay_assignments
  SET cancelled_at = NOW(),
      cancelled_by_user_id = p_created_by_user_id,
      cancellation_reason = p_change_reason
  WHERE id = p_assignment_id
    AND org_id = p_org_id
    AND effective_from > v_today
    AND cancelled_at IS NULL
  RETURNING replaced_assignment_id, effective_from
    INTO v_replaced_assignment_id, v_effective_from;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'future management overlay assignment not found';
  END IF;

  IF v_replaced_assignment_id IS NOT NULL THEN
    UPDATE user_management_comp_overlay_assignments
    SET effective_to = NULL,
        ended_at = NULL,
        ended_by_user_id = NULL,
        end_reason = NULL
    WHERE id = v_replaced_assignment_id
      AND org_id = p_org_id
      AND effective_to = v_effective_from - 1
      AND cancelled_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the replaced overlay could not be restored safely';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION cancel_management_comp_overlay(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cancel_management_comp_overlay(UUID, UUID, UUID, TEXT) TO service_role;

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

-- 7 ------------------------------------------------------------------------------------------------------------------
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
