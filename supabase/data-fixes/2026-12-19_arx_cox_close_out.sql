-- ARX: close out the Cox job 26-0046 (Nathan, 2026-12-19: "This one should be fully paid and closed out too. We are taking a
-- .42 loss on this one as that's just a few pennies.").
--
-- WHAT IS ALREADY DONE (checked 2026-12-19, no change needed):
--   * The job is paid in full by the ONE rule (lib/job-collection.ts): $43,633.00 received (card $4,000.00 + check
--     $39,633.00, both cleared, 2026-10-20) against the $43,633.42 sale; the $0.42 was forced through by the owner on
--     2026-12-02 (data fix 2026-12-02_force_paid_four_jobs: allow_close_with_balance + close_balance_by/at + reason
--     "$0.42 not collected after CO (Nathan 2026-12-02)" + payroll_override_audit 'force_paid_in_full'). That IS the app's
--     write-off: there is no separate write-off / credit concept.
--   * Job status is 'collected' (the last status a job has) and payroll is settled outside the CRM (2026-10-23).
--
-- WHAT IS STILL OPEN: invoice INV-26-26-0046-002 (be8adeab) is still 'sent' for $44,986.42 — the PRE-change-order price
-- (CO-001, signed 2026-10-20, lowered the contract to $43,633.42) — with no payment applied to it. Staff lists already read
-- it as owing $0 (loadUnpaidInvoices caps a job's invoices by the job's paid-in-full rule), but the invoice itself still says
-- "sent", and the customer portal (lib/portal/data.ts) works from the invoice alone, so it would show $44,986.42 owed.
-- It was only ever emailed to nathan@arxroofing.com (the customer copy, INV-…-001, was voided the same day).
--
-- THE FIX: void that stale invoice the way voidInvoice (lib/invoices.ts) voids one — status 'void', voided_at, void_reason.
-- voidInvoice's other steps are no-ops here and are checked: QuickBooks: this invoice never reached QuickBooks (its finalize event was skipped
-- 2026-10-08), so there is nothing to void there; apply refuses if a QuickBooks connection appears), lot-work lines (none) and the lot-extras base sync (not a lot job).
-- Unchanged: job status, payments, sale_amount ($43,633.42), commission base ($40,243.00), paid-in-full / forced flags,
-- payroll, sales totals and every report that counts the job.
--
-- HOW: running the file only (re)creates the backup table + functions in release_backups.
--   Preview: SELECT release_backups.arx_cox_close_out('preview');
--   Apply:   SELECT release_backups.arx_cox_close_out('apply');
--   Undo:    SELECT release_backups.undo_arx_cox_close_out();
-- Undo puts the invoice back to 'sent' only while it is still void with this fix's reason.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.arx_cox_close_out (
  run_id           uuid        NOT NULL PRIMARY KEY,
  invoice_id       uuid        NOT NULL,
  prev_status      text        NOT NULL,
  prev_voided_at   timestamptz NULL,
  prev_void_reason text        NULL,
  applied_status   text        NOT NULL,
  applied_voided_at timestamptz NOT NULL,
  applied_void_reason text     NOT NULL,
  applied_at       timestamptz NOT NULL DEFAULT now(),
  undone_at        timestamptz NULL
);

CREATE OR REPLACE FUNCTION release_backups.arx_cox_close_out(p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org    constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  c_job    constant uuid := 'f36e8023-d9d2-48b7-b6f9-58dac0d97272';
  c_inv    constant uuid := 'be8adeab-1510-42b5-802d-e1b1ef651110';
  c_reason constant text := 'Superseded by change order CO-001 ($43,633.42). Job paid in full: $43,633.00 received, $0.42 written off by the owner (forced paid in full 2026-12-02).';
  v_run uuid := gen_random_uuid();
  v_at  timestamptz := now();
  j record;
  i record;
  v_paid bigint;
  v_applied bigint;
  v_n int;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  SELECT pj.id, pj.job_number, pj.status, pj.sale_amount, pj.commission_comp_base, pj.allow_close_with_balance, pj.close_balance_by,
         pj.close_balance_at, pj.close_balance_reason, pj.payroll_settled_externally_at
    INTO j FROM production_jobs pj WHERE pj.id = c_job AND pj.org_id = c_org;
  SELECT coalesce(sum(amount_cents), 0) INTO v_paid FROM job_payments WHERE job_id = c_job AND coalesce(funding_status, '') <> 'pending';
  SELECT ji.id, ji.invoice_number, ji.status, ji.total_cents, ji.voided_at, ji.void_reason, ji.job_id INTO i
    FROM job_invoices ji WHERE ji.id = c_inv AND ji.org_id = c_org;
  SELECT coalesce(sum(applied_cents), 0) INTO v_applied FROM invoice_payments WHERE invoice_id = c_inv;

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview',
      'job', to_jsonb(j), 'collected_cents', v_paid, 'remaining_cents', round(j.sale_amount * 100) - v_paid,
      'paid_in_full_by_app_rule', (round(j.sale_amount * 100) - v_paid <= 5) OR (j.allow_close_with_balance AND j.close_balance_by IS NOT NULL),
      'invoice', to_jsonb(i), 'invoice_applied_cents', v_applied,
      'will_change', jsonb_build_object('invoice', c_inv, 'status', i.status::text || ' -> void', 'void_reason', c_reason),
      'unchanged', 'job status, payments, sale amount, commission base, paid-in-full flags, payroll, sales totals');
  END IF;

  IF EXISTS (SELECT 1 FROM release_backups.arx_cox_close_out WHERE undone_at IS NULL) THEN RAISE EXCEPTION 'already applied; undo first'; END IF;
  IF j.id IS NULL OR j.job_number <> '26-0046' OR j.status <> 'collected' OR j.sale_amount <> 43633.42
     OR NOT j.allow_close_with_balance OR j.close_balance_by IS NULL OR v_paid <> 4363300 THEN
    RAISE EXCEPTION 'refusing: the job is not in the expected paid-in-full state (%; collected %)', to_jsonb(j), v_paid;
  END IF;
  IF i.id IS NULL OR i.job_id <> c_job OR i.status <> 'sent' OR i.total_cents <> 4498642 OR v_applied <> 0 THEN
    RAISE EXCEPTION 'refusing: invoice is not the expected stale sent invoice (%; applied %)', to_jsonb(i), v_applied;
  END IF;
  IF EXISTS (SELECT 1 FROM qb_connections WHERE org_id = c_org) THEN
    RAISE EXCEPTION 'refusing: ARX now has a QuickBooks connection; void it from the app so the void reaches QuickBooks';
  END IF;

  UPDATE job_invoices SET status = 'void', voided_at = v_at, void_reason = c_reason
   WHERE id = c_inv AND org_id = c_org AND status = 'sent';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'invoice changed meanwhile; nothing written'; END IF;
  INSERT INTO release_backups.arx_cox_close_out (run_id, invoice_id, prev_status, prev_voided_at, prev_void_reason, applied_status, applied_voided_at, applied_void_reason)
  VALUES (v_run, c_inv, i.status::text, i.voided_at, i.void_reason, 'void', v_at, c_reason);
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'invoice', i.invoice_number, 'status', 'sent -> void');
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_arx_cox_close_out()
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  b record;
  v_n int := 0;
BEGIN
  SELECT * INTO b FROM release_backups.arx_cox_close_out WHERE undone_at IS NULL LIMIT 1;
  IF b.run_id IS NULL THEN RETURN jsonb_build_object('restored', 0, 'why', 'nothing to undo'); END IF;
  UPDATE job_invoices SET status = b.prev_status::invoice_status, voided_at = b.prev_voided_at, void_reason = b.prev_void_reason
   WHERE id = b.invoice_id AND org_id = c_org AND status = b.applied_status::invoice_status
     AND voided_at = b.applied_voided_at AND void_reason = b.applied_void_reason;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RETURN jsonb_build_object('restored', 0, 'why', 'invoice no longer as this fix left it; left as is'); END IF;
  UPDATE release_backups.arx_cox_close_out SET undone_at = now() WHERE run_id = b.run_id;
  RETURN jsonb_build_object('restored', v_n, 'run_id', b.run_id);
END $$;
