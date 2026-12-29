-- "Someone changed this meanwhile" is answered as PT409 instead of 40001 (serialization failure).
--   The API in front of Postgres (PostgREST) repeats a call that failed with 40001 by itself, with the same values. These functions use the
--   code for a version check that fails the same way every time, so the call was repeated without end: two people editing one service plan
--   left the second one waiting, and the database busy. PT409 comes straight back, as HTTP 409.
--   Every function whose LATEST definition raised 40001: service_plan_save (from 202612050010) and payroll_add_recurring_commission (from
--   202612040050), here; payroll_add_commission_changes is replaced by 202612290510, which already answers PT409.
-- The two functions are copied as they are; only the code in quotes differs. Same signatures, security, search_path and grants. No table touched.
-- Safe in either order: the app takes both codes as "changed meanwhile". (An app from before this change answers "Could not save the plan"
-- on PT409, and the recurring commission sweep tries that invoice again on its next run; nothing is written.)
-- Rollback: run the two functions of 202612050010 and 202612040050 again.
begin;

CREATE OR REPLACE FUNCTION public.service_plan_save(
  p_org_id uuid, p_plan_id uuid, p_expected_updated_at timestamptz, p_patch jsonb, p_remove uuid[], p_updates jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_plan public.service_plans;
  v_new public.service_plans;
  v_removed int := 0;
  v_cancelled int := 0;
  v_updated int := 0;
  v_group jsonb;
  v_ids uuid[];
  v_n int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('service_plan:' || p_plan_id::text));
  SELECT * INTO v_plan FROM public.service_plans WHERE id = p_plan_id AND org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'service plan not found' USING ERRCODE = 'P0002'; END IF;
  IF p_expected_updated_at IS NOT NULL AND v_plan.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'service plan changed' USING ERRCODE = 'PT409';
  END IF;

  v_new := jsonb_populate_record(v_plan, COALESCE(p_patch, '{}'::jsonb) - 'id' - 'org_id' - 'customer_id' - 'created_by' - 'created_at' - 'updated_at');
  UPDATE public.service_plans SET
    name = v_new.name, description = v_new.description, property_id = v_new.property_id, trade = v_new.trade,
    price = v_new.price, previous_price = v_new.previous_price, price_starts_on = v_new.price_starts_on, billing_basis = v_new.billing_basis, taxable = v_new.taxable, pricing = v_new.pricing,
    pricing_inputs = v_new.pricing_inputs, tier_key = v_new.tier_key, steps = v_new.steps, status = v_new.status,
    start_date = v_new.start_date, end_date = v_new.end_date, paused_until = v_new.paused_until, seasons = v_new.seasons,
    preferred_weekday = v_new.preferred_weekday, default_sub_id = v_new.default_sub_id, route_position = v_new.route_position,
    ended_at = v_new.ended_at, template_id = v_new.template_id, template_version = v_new.template_version, updated_by = v_new.updated_by,
    included_services = v_new.included_services
  WHERE id = p_plan_id
  RETURNING * INTO v_new;

  -- Removed slots: only visits of THIS plan still unstarted right now. With a live photo → cancelled (kept), else deleted.
  WITH target AS (
    SELECT w.id, EXISTS (SELECT 1 FROM public.photos ph WHERE ph.work_order_id = w.id AND ph.deleted_at IS NULL) AS has_photo
      FROM public.work_orders w
     WHERE w.id = ANY (COALESCE(p_remove, '{}')) AND w.org_id = p_org_id AND w.service_plan_id = p_plan_id
       AND w.status = 'scheduled' AND w.completed_at IS NULL
  ), cancelled AS (
    UPDATE public.work_orders w SET status = 'cancelled' FROM target t WHERE w.id = t.id AND t.has_photo RETURNING w.id
  )
  SELECT count(*) INTO v_cancelled FROM cancelled;
  DELETE FROM public.work_orders w
   WHERE w.id = ANY (COALESCE(p_remove, '{}')) AND w.org_id = p_org_id AND w.service_plan_id = p_plan_id
     AND w.status = 'scheduled' AND w.completed_at IS NULL;
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  -- Kept slots: groups of { ids, set: {work_orders columns}, charge: { price, taxable } }; only still-scheduled visits.
  FOR v_group IN SELECT * FROM jsonb_array_elements(COALESCE(p_updates, '[]'::jsonb)) LOOP
    SELECT array_agg(x::uuid) INTO v_ids FROM jsonb_array_elements_text(v_group->'ids') x;
    UPDATE public.work_orders w SET
      title = COALESCE(v_group->'set'->>'title', w.title),
      description = CASE WHEN v_group->'set' ? 'description' THEN v_group->'set'->>'description' ELSE w.description END,
      trade = COALESCE(v_group->'set'->>'trade', w.trade),
      property_id = COALESCE((v_group->'set'->>'property_id')::uuid, w.property_id),
      address = CASE WHEN v_group->'set' ? 'address' THEN v_group->'set'->>'address' ELSE w.address END,
      city = CASE WHEN v_group->'set' ? 'city' THEN v_group->'set'->>'city' ELSE w.city END,
      state = CASE WHEN v_group->'set' ? 'state' THEN v_group->'set'->>'state' ELSE w.state END,
      zip = CASE WHEN v_group->'set' ? 'zip' THEN v_group->'set'->>'zip' ELSE w.zip END,
      assigned_sub_id = CASE WHEN v_group->'set' ? 'assigned_sub_id' THEN (v_group->'set'->>'assigned_sub_id')::uuid ELSE w.assigned_sub_id END,
      -- A visit handed to another crew no longer has a place in the old crew's day: clear its stop number (it is renumbered on its new day).
      stop_order = CASE WHEN v_group->'set' ? 'assigned_sub_id' AND (v_group->'set'->>'assigned_sub_id')::uuid IS DISTINCT FROM w.assigned_sub_id THEN NULL ELSE w.stop_order END
     WHERE w.id = ANY (v_ids) AND w.org_id = p_org_id AND w.service_plan_id = p_plan_id AND w.status = 'scheduled';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_updated := v_updated + v_n;
    IF v_group ? 'charge' THEN
      INSERT INTO public.service_visit_charges (work_order_id, org_id, price, taxable)
      SELECT w.id, p_org_id, (v_group->'charge'->>'price')::numeric, COALESCE((v_group->'charge'->>'taxable')::boolean, false)
        FROM public.work_orders w
       WHERE w.id = ANY (v_ids) AND w.org_id = p_org_id AND w.service_plan_id = p_plan_id AND w.status = 'scheduled'
      ON CONFLICT (work_order_id) DO UPDATE SET price = EXCLUDED.price, taxable = EXCLUDED.taxable;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('plan', to_jsonb(v_new), 'removed', v_removed, 'cancelled', v_cancelled, 'updated', v_updated);
END;
$$;
REVOKE ALL ON FUNCTION public.service_plan_save(uuid, uuid, timestamptz, jsonb, uuid[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_plan_save(uuid, uuid, timestamptz, jsonb, uuid[], jsonb) TO service_role;

create or replace function public.payroll_add_recurring_commission(p_org uuid, p_period uuid, p_actor uuid, p_lines jsonb)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_line jsonb;
  v_prior numeric;
  v_n integer := 0;
  v_key text;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 200 then
    raise exception 'payroll_add_recurring_commission: 1–200 lines' using errcode = '22023';
  end if;
  if not exists (select 1 from public.payroll_periods p where p.id = p_period and p.org_id = p_org and p.status = 'open') then
    raise exception 'payroll_add_recurring_commission: that week is not open' using errcode = '55006';
  end if;
  for v_key in select distinct x->>'source_key' from jsonb_array_elements(p_lines) x order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('recurring_commission:' || v_key, 0));
  end loop;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from public.users u where u.id = (v_line->>'user_id')::uuid and u.org_id = p_org)
       or not exists (select 1 from public.service_plans s where s.id = (v_line->>'plan_id')::uuid and s.org_id = p_org) then
      raise exception 'payroll_add_recurring_commission: person or plan not in this company' using errcode = '42501';
    end if;
    select coalesce(sum(a.amount), 0) into v_prior from public.payroll_adjustments a
     where a.org_id = p_org and a.source_key = v_line->>'source_key' and a.user_id = (v_line->>'user_id')::uuid
       and a.kind = 'recurring_commission' and a.status <> 'void'
       and not exists (select 1 from public.payroll_periods cp where cp.id = a.payroll_period_id and cp.status = 'cancelled');
    if round(v_prior, 2) is distinct from round(coalesce((v_line->>'expected_prior')::numeric, 0), 2) then
      raise exception 'payroll_add_recurring_commission: changed meanwhile — recompute' using errcode = 'PT409';
    end if;
    if round((v_line->>'amount')::numeric, 2) = 0 then continue; end if;
    insert into public.payroll_adjustments (org_id, payroll_period_id, user_id, amount, reason, kind, status, created_by, service_plan_id, source_key, recurring_rule)
    values (p_org, p_period, (v_line->>'user_id')::uuid, round((v_line->>'amount')::numeric, 2), left(btrim(v_line->>'reason'), 300),
            'recurring_commission', 'pending', p_actor, (v_line->>'plan_id')::uuid, v_line->>'source_key', v_line->'rule');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.payroll_add_recurring_commission(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_add_recurring_commission(uuid, uuid, uuid, jsonb) to service_role;

commit;
