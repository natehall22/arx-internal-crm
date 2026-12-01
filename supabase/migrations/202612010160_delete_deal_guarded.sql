-- Delete a deal in ONE transaction that locks the deal row first, so a contract, job, payment or invoice made a moment
-- after the check cannot slip in between the check and the delete. Additive (a new function); the app falls back to its
-- own guarded delete until this is applied. Returns the facts and whether it deleted.
CREATE OR REPLACE FUNCTION public.delete_deal_guarded(p_org uuid, p_opportunity uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
  v_contracts int := 0;
  v_jobs int := 0;
  v_payments int := 0;
  v_invoices int := 0;
  v_approvals int := 0;
  v_projects uuid[];
  v_job_ids uuid[];
BEGIN
  SELECT status::text INTO v_status FROM public.opportunities WHERE id = p_opportunity AND org_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'deleted', false);
  END IF;

  SELECT count(*) INTO v_contracts FROM public.order_form_contracts WHERE opportunity_id = p_opportunity AND org_id = p_org;
  SELECT coalesce(array_agg(id), '{}') INTO v_projects FROM public.projects WHERE opportunity_id = p_opportunity AND org_id = p_org;
  SELECT coalesce(array_agg(id), '{}') INTO v_job_ids FROM public.production_jobs WHERE project_id = ANY (v_projects) AND org_id = p_org;
  v_jobs := coalesce(array_length(v_job_ids, 1), 0);
  IF v_jobs > 0 THEN
    SELECT count(*) INTO v_payments FROM public.job_payments WHERE job_id = ANY (v_job_ids);
    SELECT count(*) INTO v_invoices FROM public.job_invoices WHERE job_id = ANY (v_job_ids);
  END IF;
  IF to_regclass('public.quote_approvals') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.quote_approvals WHERE org_id = $1 AND proposal_id IN (SELECT id FROM public.proposals WHERE opportunity_id = $2 AND org_id = $1)'
      INTO v_approvals USING p_org, p_opportunity;
  END IF;

  IF v_status = 'won' OR v_contracts > 0 OR v_jobs > 0 OR v_payments > 0 OR v_invoices > 0 OR v_approvals > 0 THEN
    RETURN jsonb_build_object('found', true, 'deleted', false, 'status', v_status, 'contracts', v_contracts, 'jobs', v_jobs,
                              'payments', v_payments, 'invoices', v_invoices, 'approvals', v_approvals);
  END IF;

  DELETE FROM public.proposals WHERE opportunity_id = p_opportunity AND org_id = p_org;
  DELETE FROM public.projects WHERE opportunity_id = p_opportunity AND org_id = p_org;
  DELETE FROM public.activities WHERE opportunity_id = p_opportunity AND org_id = p_org;
  DELETE FROM public.scheduled_appointments WHERE opportunity_id = p_opportunity AND org_id = p_org;
  DELETE FROM public.roof_measurements WHERE opportunity_id = p_opportunity AND org_id = p_org;
  DELETE FROM public.opportunities WHERE id = p_opportunity AND org_id = p_org;

  RETURN jsonb_build_object('found', true, 'deleted', true, 'status', v_status, 'contracts', 0, 'jobs', 0, 'payments', 0, 'invoices', 0, 'approvals', 0);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_deal_guarded(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_deal_guarded(uuid, uuid) TO service_role;
