-- assign_primary_comp_plan: "Applies to" (comp_plans.applicable_roles) is a label and a sort aid, not a pay rule (owner
-- decision, Nathan 2026-11-30). The function used to refuse a plan whose applicable_roles did not contain the person's role,
-- which also refused every plan saved with no roles ticked (empty = anyone). The role check is dropped; the person must
-- still be an active member of the company and the plan an active primary plan of the same company.
-- APPLY BEFORE THE CODE that widens the Assign dropdown (until then a save for a non-matching plan shows the plain
-- "needs a database update" message). Additive: CREATE OR REPLACE with the same signature and the same grants. NOT applied.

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
  v_today DATE := (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date;
  v_assignment_id UUID;
  v_replaced_assignment_id UUID;
BEGIN
  IF p_effective_from <= v_today THEN
    RAISE EXCEPTION 'primary comp-plan changes must start after today';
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

  UPDATE user_comp_plans
  SET effective_to = p_effective_from - 1
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND effective_from < p_effective_from
    AND (effective_to IS NULL OR effective_to >= p_effective_from)
  RETURNING id INTO v_replaced_assignment_id;

  INSERT INTO user_comp_plans (
    org_id,
    user_id,
    comp_plan_id,
    replaced_assignment_id,
    effective_from,
    override_percentage,
    created_by_user_id,
    change_reason
  ) VALUES (
    p_org_id,
    p_user_id,
    p_comp_plan_id,
    v_replaced_assignment_id,
    p_effective_from,
    p_override_percentage,
    p_created_by_user_id,
    p_change_reason
  )
  RETURNING id INTO v_assignment_id;

  RETURN v_assignment_id;
END;
$$;

REVOKE ALL ON FUNCTION assign_primary_comp_plan(
  UUID, UUID, UUID, DATE, NUMERIC, UUID, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assign_primary_comp_plan(
  UUID, UUID, UUID, DATE, NUMERIC, UUID, TEXT
) TO service_role;
