-- Put the job payments already recorded on PAID jobs onto those jobs' open invoices (audit H4, 2026-12-23). Reversible;
-- NOTHING runs on its own. Running this file only (re)creates the backup table and functions. To use it:
--   1. Look:  SELECT * FROM release_backups.paid_job_invoice_apply('<org id>', 'preview');
--   2. Apply: SELECT * FROM release_backups.paid_job_invoice_apply('<org id>', 'apply');
--   3. Undo:  SELECT * FROM release_backups.undo_paid_job_invoice_apply('<run id from step 2>');   -- safe to run again
--
-- Why: before 2026-12-23 a payment added on the job page was never applied to an invoice, so 13 ARX invoices on paid jobs
-- (read-only 2026-12-23: 26-0010, 0011, 0012, 0016, 0018, 0037, 0043, 0044, 0047, 0051; $171,650.62) still read
-- "sent / partially paid". The app's balance rule (lib/invoice-balance.ts) already shows them as $0 owed; this fixes the
-- RECORD (applications + status, so QuickBooks and status lists agree) exactly as the code now does going forward
-- (applyJobPaymentToOpenInvoices): each payment's unapplied cents go onto the job's open invoices, oldest due first
-- (no due day last, then oldest made), payments oldest paid first, through THE locked writer
-- public.apply_job_invoice_payment (never more than a payment has left nor an invoice's own balance; status follows).
--
-- Which jobs: fixed-price jobs (not time & materials) with a sale amount that are paid in full by the one rule
-- (lib/job-collection.ts): non-pending payments within $0.05 of sale amount + invoice tax on live invoices, or forced by
-- a super admin (allow_close_with_balance with close_balance_by). Money in only; pending (not funded) payments never.
--
-- What it does NOT do: void anything. A job invoiced past its contract (two full invoices, or a deposit plus a full
-- invoice) keeps whatever its payments cannot cover open, and the preview lists it as 'left open — billed past the
-- contract' so the owner decides what to void.
--
-- ARX preview (2026-12-23, read-only rows copied to a local database): 13 open invoices on paid jobs. 7 become paid
-- (INV-26-26-0010-003, 0011-002, 0018-001, 0037-001, 0043-001, 0047-001, 0051-001); 6 stay open, billed past the
-- contract (0010-004 $2,593.00, 0012-001 $5,837.76, 0016-004 $12,112.56, 0016-006 $24,225.11, 0044-001 $1,764.11,
-- 0051-003 $5,145.60).
--
-- Backup: one row per application written (previous status and net applied of the invoice, cents and the application id).
-- Undo deletes an application only while it still holds exactly the cents this run wrote, and restores an invoice's
-- status only while its net applied is back to the previous value and its status is still the one this run left.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.paid_job_invoice_apply_rows (
  run_id            uuid        NOT NULL,
  seq               integer     NOT NULL,
  org_id            uuid        NOT NULL,
  job_id            uuid        NOT NULL,
  invoice_id        uuid        NOT NULL,
  job_payment_id    uuid        NOT NULL,
  application_id    uuid        NULL,
  prev_status       text        NOT NULL,
  prev_net_cents    integer     NOT NULL,
  applied_cents     integer     NOT NULL,
  applied_status    text        NULL,
  applied_at        timestamptz NOT NULL DEFAULT now(),
  undone_at         timestamptz NULL,
  PRIMARY KEY (run_id, seq)
);
ALTER TABLE release_backups.paid_job_invoice_apply_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON release_backups.paid_job_invoice_apply_rows FROM PUBLIC;

-- The plan: one row per (invoice, payment, cents) to apply, plus one 'left open' row per invoice still owing after it.
CREATE OR REPLACE FUNCTION release_backups.paid_job_invoice_apply_plan(p_org uuid)
RETURNS TABLE (seq integer, job_id uuid, job_number text, invoice_id uuid, invoice_number text, invoice_status text,
               invoice_total_cents integer, prev_net_cents integer, job_payment_id uuid, apply_cents integer, note text)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  j record; inv record; pay record;
  v_seq integer := 0;
  v_left integer; v_own integer; v_take integer;
  v_pay_left jsonb;
  v_over boolean;
BEGIN
  FOR j IN
    SELECT pj.id, pj.job_number, round(pj.sale_amount * 100)::bigint AS sale_cents,
           (SELECT coalesce(sum(p.amount_cents), 0) FROM job_payments p WHERE p.job_id = pj.id AND p.funding_status IS DISTINCT FROM 'pending') AS collected,
           (SELECT coalesce(sum(coalesce(i.tax_cents, 0)), 0) FROM job_invoices i WHERE i.job_id = pj.id AND i.status <> 'void') AS tax_cents,
           (SELECT coalesce(sum(i.total_cents - coalesce(i.tax_cents, 0)), 0) FROM job_invoices i WHERE i.job_id = pj.id AND i.status <> 'void'
              AND NOT EXISTS (SELECT 1 FROM job_invoice_items it WHERE it.invoice_id = i.id AND it.lot_work_line_id IS NOT NULL)) AS invoiced_pre_tax,
           (pj.allow_close_with_balance IS TRUE AND pj.close_balance_by IS NOT NULL) AS forced
      FROM production_jobs pj
     WHERE pj.org_id = p_org AND coalesce(pj.sale_amount, 0) > 0
       AND coalesce(pj.billing_mode, 'fixed') <> 'time_materials'
       AND EXISTS (SELECT 1 FROM job_invoices i WHERE i.job_id = pj.id AND i.status IN ('sent', 'partially_paid'))
     ORDER BY pj.job_number
  LOOP
    CONTINUE WHEN NOT (j.forced OR j.collected >= j.sale_cents + j.tax_cents - 5);
    v_over := j.invoiced_pre_tax > j.sale_cents + 5;
    -- Each payment's unapplied cents, oldest paid first.
    v_pay_left := '[]'::jsonb;
    FOR pay IN
      SELECT p.id, p.amount_cents - coalesce((SELECT sum(ip.applied_cents) FROM invoice_payments ip WHERE ip.job_payment_id = p.id), 0) AS left_cents
        FROM job_payments p
       WHERE p.job_id = j.id AND p.amount_cents > 0 AND p.funding_status IS DISTINCT FROM 'pending'
       ORDER BY p.paid_at, p.created_at, p.id
    LOOP
      IF pay.left_cents > 0 THEN v_pay_left := v_pay_left || jsonb_build_object('id', pay.id, 'left', pay.left_cents); END IF;
    END LOOP;
    FOR inv IN
      SELECT i.id, i.invoice_number, i.status::text AS status, i.total_cents,
             coalesce((SELECT sum(ip.applied_cents) FROM invoice_payments ip WHERE ip.invoice_id = i.id), 0)::integer AS net
        FROM job_invoices i
       WHERE i.job_id = j.id AND i.status IN ('sent', 'partially_paid')
       ORDER BY i.due_at NULLS LAST, i.created_at, i.id
    LOOP
      v_own := inv.total_cents - inv.net - coalesce((SELECT paid_outside_cents FROM job_invoices WHERE id = inv.id), 0);
      FOR k IN 0 .. jsonb_array_length(v_pay_left) - 1 LOOP
        EXIT WHEN v_own <= 0;
        v_left := (v_pay_left -> k ->> 'left')::integer;
        CONTINUE WHEN v_left <= 0;
        -- One application per (invoice, payment): skip a pair the writer would treat as a repeat.
        CONTINUE WHEN EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.invoice_id = inv.id AND ip.job_payment_id = (v_pay_left -> k ->> 'id')::uuid);
        v_take := least(v_left, v_own);
        v_seq := v_seq + 1;
        seq := v_seq; job_id := j.id; job_number := j.job_number; invoice_id := inv.id; invoice_number := inv.invoice_number;
        invoice_status := inv.status; invoice_total_cents := inv.total_cents; prev_net_cents := inv.net;
        job_payment_id := (v_pay_left -> k ->> 'id')::uuid; apply_cents := v_take; note := 'apply';
        RETURN NEXT;
        v_pay_left := jsonb_set(v_pay_left, ARRAY[k::text, 'left'], to_jsonb(v_left - v_take));
        v_own := v_own - v_take;
      END LOOP;
      IF v_own > 0 THEN
        v_seq := v_seq + 1;
        seq := v_seq; job_id := j.id; job_number := j.job_number; invoice_id := inv.id; invoice_number := inv.invoice_number;
        invoice_status := inv.status; invoice_total_cents := inv.total_cents; prev_net_cents := inv.net;
        job_payment_id := NULL; apply_cents := v_own;
        note := CASE WHEN v_over THEN 'left open — billed past the contract (owner decides what to void)' ELSE 'left open — no unapplied payment left' END;
        RETURN NEXT;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- 'preview' (default) reads only; 'apply' writes through public.apply_job_invoice_payment.
CREATE OR REPLACE FUNCTION release_backups.paid_job_invoice_apply(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS TABLE (mode text, job_number text, invoice_number text, status_before text, status_after text,
               apply_cents integer, still_open_cents integer, note text, run_id uuid)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  r record;
  v_res jsonb;
  v_app uuid;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'preview' THEN
    RETURN QUERY
      SELECT 'preview'::text, g.job_number, g.invoice_number, g.invoice_status,
             CASE WHEN g.open_cents = 0 THEN 'paid' WHEN g.apply_cents + g.prev_net > 0 THEN 'partially_paid' ELSE g.invoice_status END,
             g.apply_cents, g.open_cents, g.note, NULL::uuid
        FROM (
          SELECT p.job_number, p.invoice_number, p.invoice_status, max(p.prev_net_cents) AS prev_net,
                 coalesce(sum(p.apply_cents) FILTER (WHERE p.note = 'apply'), 0)::integer AS apply_cents,
                 coalesce(sum(p.apply_cents) FILTER (WHERE p.note <> 'apply'), 0)::integer AS open_cents,
                 max(p.note) FILTER (WHERE p.note <> 'apply') AS note
            FROM release_backups.paid_job_invoice_apply_plan(p_org) p
           GROUP BY p.job_number, p.invoice_number, p.invoice_status
        ) g
       ORDER BY g.job_number, g.invoice_number;
    RETURN;
  END IF;

  FOR r IN SELECT * FROM release_backups.paid_job_invoice_apply_plan(p_org) p WHERE p.note = 'apply' ORDER BY p.seq LOOP
    v_res := public.apply_job_invoice_payment(p_org, r.invoice_id, r.job_payment_id, r.apply_cents, NULL);
    CONTINUE WHEN coalesce((v_res ->> 'duplicate')::boolean, false);
    SELECT ip.id INTO v_app FROM invoice_payments ip WHERE ip.invoice_id = r.invoice_id AND ip.job_payment_id = r.job_payment_id;
    INSERT INTO release_backups.paid_job_invoice_apply_rows (run_id, seq, org_id, job_id, invoice_id, job_payment_id, application_id, prev_status, prev_net_cents, applied_cents, applied_status)
    VALUES (v_run, r.seq, p_org, r.job_id, r.invoice_id, r.job_payment_id, v_app, r.invoice_status, r.prev_net_cents, r.apply_cents, v_res ->> 'status');
  END LOOP;

  RETURN QUERY
    SELECT 'apply'::text, pj.job_number, i.invoice_number, min(b.prev_status), i.status::text, sum(b.applied_cents)::integer,
           greatest(0, i.total_cents - coalesce((SELECT sum(ip.applied_cents) FROM invoice_payments ip WHERE ip.invoice_id = i.id), 0))::integer,
           NULL::text, v_run
      FROM release_backups.paid_job_invoice_apply_rows b
      JOIN job_invoices i ON i.id = b.invoice_id
      JOIN production_jobs pj ON pj.id = b.job_id
     WHERE b.run_id = v_run
     GROUP BY pj.job_number, i.invoice_number, i.status, i.total_cents, i.id
     ORDER BY pj.job_number, i.invoice_number;
END;
$$;

-- One run at a time, by its id (step 2 returns it). A second call for the same run changes nothing.
DROP FUNCTION IF EXISTS release_backups.undo_paid_job_invoice_apply(uuid);
CREATE OR REPLACE FUNCTION release_backups.undo_paid_job_invoice_apply(p_run uuid)
RETURNS TABLE (applications_removed bigint, applications_left bigint, statuses_restored bigint, statuses_left bigint)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_removed bigint := 0; v_kept bigint := 0; v_restored bigint := 0; v_status_kept bigint := 0;
  r record; v_n integer; inv record;
BEGIN
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'pass the run id to undo (runs: %)', (SELECT string_agg(DISTINCT run_id::text, ', ') FROM release_backups.paid_job_invoice_apply_rows WHERE undone_at IS NULL);
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.undo_targets (run_id uuid, seq integer, invoice_id uuid) ON COMMIT DROP;
  DELETE FROM pg_temp.undo_targets;
  INSERT INTO pg_temp.undo_targets
    SELECT b.run_id, b.seq, b.invoice_id FROM release_backups.paid_job_invoice_apply_rows b
     WHERE b.undone_at IS NULL AND b.run_id = p_run;

  FOR r IN SELECT b.* FROM release_backups.paid_job_invoice_apply_rows b JOIN pg_temp.undo_targets t ON t.run_id = b.run_id AND t.seq = b.seq LOOP
    DELETE FROM invoice_payments ip WHERE ip.id = r.application_id AND ip.invoice_id = r.invoice_id
       AND ip.job_payment_id = r.job_payment_id AND ip.applied_cents = r.applied_cents;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN v_removed := v_removed + 1; ELSE v_kept := v_kept + 1; END IF;
  END LOOP;

  -- Per invoice: back to its first previous status, only while its net applied equals what it was before this run and its
  -- status is still the one the run's last application left (nothing else happened to it since).
  FOR inv IN
    SELECT DISTINCT ON (b.invoice_id) b.invoice_id, first_value(b.prev_status) OVER w AS prev_status, first_value(b.prev_net_cents) OVER w AS prev_net,
           last_value(b.applied_status) OVER w AS applied_status
      FROM release_backups.paid_job_invoice_apply_rows b JOIN pg_temp.undo_targets t ON t.run_id = b.run_id AND t.seq = b.seq
    WINDOW w AS (PARTITION BY b.invoice_id ORDER BY b.run_id, b.seq ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
  LOOP
    UPDATE job_invoices i SET status = inv.prev_status::invoice_status
     WHERE i.id = inv.invoice_id AND i.status::text = inv.applied_status
       AND coalesce((SELECT sum(ip.applied_cents) FROM invoice_payments ip WHERE ip.invoice_id = i.id), 0) = inv.prev_net;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN v_restored := v_restored + 1; ELSE v_status_kept := v_status_kept + 1; END IF;
  END LOOP;

  UPDATE release_backups.paid_job_invoice_apply_rows b SET undone_at = now()
    FROM pg_temp.undo_targets t WHERE t.run_id = b.run_id AND t.seq = b.seq;
  RETURN QUERY SELECT v_removed, v_kept, v_restored, v_status_kept;
END;
$$;

REVOKE ALL ON FUNCTION release_backups.paid_job_invoice_apply_plan(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.paid_job_invoice_apply(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_paid_job_invoice_apply(uuid) FROM PUBLIC;

