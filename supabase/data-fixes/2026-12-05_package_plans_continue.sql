-- Package renewal (Nathan, 2026-12-05): a membership package continues month to month after its term instead of ending.
--
-- WHY: from this deploy on, a package sale records the term end in service_plans.term_end_date (migration 202612050040) and leaves
-- end_date empty. Package plans sold BEFORE the deploy carry end_date = their term end (the old sale rule) and would still stop
-- there. This fix moves the ones that are STILL RUNNING onto the new rule. It never touches a plan that already ended.
--
-- WHICH PLANS (all must hold, per company):
--   * a package: included_services is a non-empty array;
--   * status 'active' or 'paused' (an 'ended' plan stays ended);
--   * end_date is set, is on/after the company's today (a plan past its end date stays ended), and EQUALS the old sale rule's term
--     end: last day of (start month + template term_months (or 12) - 1). An end date that differs was typed by the office and is kept.
--     Known limit: an office-typed end date that happens to equal the term end is indistinguishable and would be moved; preview lists
--     every row so the owner can drop any before apply;
--   * term_end_date is still empty.
-- WHAT IT CHANGES: term_end_date := end_date, end_date := NULL. Visits for the months after the old end are made by the nightly
-- generator from then on; billing (memberMonths) bills those months once each (nothing is back-billed).
--
-- HOW THIS FILE RUNS (running it as-is writes nothing to existing tables; apply 202612050040 first):
--   1. Running the file (re)creates a backup table + functions in the private schema `release_backups`.
--   2. Preview (read-only): SELECT release_backups.package_plans_continue('<org id>', 'preview');
--   3. Apply:               SELECT release_backups.package_plans_continue('<org id>', 'apply');
--   4. Undo:                SELECT release_backups.undo_package_plans_continue('<org id>');   (or (NULL, '<run id>'))
-- Apply changes a row only if it STILL holds the previewed end_date and an empty term_end_date. Undo only reverts a row that STILL has
-- end_date NULL and the applied term_end_date; anything edited since is kept and listed.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.package_plans_continue (
  run_id                 uuid        NOT NULL,
  plan_id                uuid        NOT NULL,
  org_id                 uuid        NOT NULL,
  prev_end_date          date        NULL,
  prev_term_end_date     date        NULL,
  applied_end_date       date        NULL,
  applied_term_end_date  date        NULL,
  applied_at             timestamptz NOT NULL DEFAULT now(),
  undone_at              timestamptz NULL,
  PRIMARY KEY (run_id, plan_id)
);

CREATE OR REPLACE FUNCTION release_backups.package_plans_continue(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_today date;
  v_rows jsonb;
  v_done int := 0;
  r record;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF to_regclass('public.service_plans') IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.service_plans') AND attname = 'term_end_date' AND NOT attisdropped
  ) THEN RAISE EXCEPTION 'apply migration 202612050040 (service_plans.term_end_date) first'; END IF;
  SELECT (now() AT TIME ZONE COALESCE(NULLIF(o.timezone, ''), 'UTC'))::date INTO v_today FROM orgs o WHERE o.id = p_org;
  IF v_today IS NULL THEN RAISE EXCEPTION 'company not found'; END IF;

  CREATE TEMP TABLE _ppc ON COMMIT DROP AS
  SELECT p.id, p.name, p.status, p.start_date, p.end_date,
         (date_trunc('month', p.start_date) + make_interval(months => COALESCE(t.term_months, 12)) - interval '1 day')::date AS rule_end
    FROM service_plans p
    LEFT JOIN service_plan_templates t ON t.id = p.template_id AND t.org_id = p.org_id
   WHERE p.org_id = p_org
     AND jsonb_typeof(p.included_services) = 'array' AND jsonb_array_length(p.included_services) > 0
     AND p.status IN ('active', 'paused')
     AND p.end_date IS NOT NULL AND p.end_date >= v_today
     AND p.term_end_date IS NULL;
  DELETE FROM _ppc WHERE end_date <> rule_end; -- an office-typed end date is kept

  SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', id, 'name', name, 'status', status, 'start', start_date, 'end_date', end_date) ORDER BY end_date), '[]'::jsonb) INTO v_rows FROM _ppc;
  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'today', v_today, 'would_change', jsonb_array_length(v_rows), 'rows', v_rows);
  END IF;

  FOR r IN SELECT * FROM _ppc LOOP
    UPDATE service_plans SET term_end_date = r.end_date, end_date = NULL, updated_at = now()
     WHERE id = r.id AND org_id = p_org AND end_date = r.end_date AND term_end_date IS NULL AND status IN ('active', 'paused');
    IF FOUND THEN
      INSERT INTO release_backups.package_plans_continue (run_id, plan_id, org_id, prev_end_date, prev_term_end_date, applied_end_date, applied_term_end_date)
      VALUES (v_run, r.id, p_org, r.end_date, NULL, NULL, r.end_date);
      v_done := v_done + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'changed', v_done, 'rows', v_rows);
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_package_plans_continue(p_org uuid, p_run uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  v_done int := 0;
  v_kept jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS NULL AND p_run IS NULL THEN RAISE EXCEPTION 'pass the org id or a run id'; END IF;
  FOR r IN
    SELECT * FROM release_backups.package_plans_continue b
     WHERE b.undone_at IS NULL AND (p_run IS NULL OR b.run_id = p_run) AND (p_org IS NULL OR b.org_id = p_org)
  LOOP
    UPDATE service_plans SET end_date = r.prev_end_date, term_end_date = r.prev_term_end_date, updated_at = now()
     WHERE id = r.plan_id AND org_id = r.org_id AND end_date IS NULL AND term_end_date = r.applied_term_end_date;
    IF FOUND THEN
      UPDATE release_backups.package_plans_continue SET undone_at = now() WHERE run_id = r.run_id AND plan_id = r.plan_id;
      v_done := v_done + 1;
    ELSE
      v_kept := v_kept || jsonb_build_object('plan', r.plan_id, 'why', 'changed since the fix');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('undone', v_done, 'kept', v_kept);
END $$;

REVOKE ALL ON FUNCTION release_backups.package_plans_continue(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_package_plans_continue(uuid, uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION release_backups.package_plans_continue(uuid, text) FROM anon;
    REVOKE ALL ON FUNCTION release_backups.undo_package_plans_continue(uuid, uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION release_backups.package_plans_continue(uuid, text) FROM authenticated;
    REVOKE ALL ON FUNCTION release_backups.undo_package_plans_continue(uuid, uuid) FROM authenticated;
  END IF;
END $$;
