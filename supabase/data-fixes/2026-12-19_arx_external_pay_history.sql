-- ARX: record the pay made OUTSIDE the CRM from the owner's pay sheets (Oct 23 – Nov 20, 2026).
--
-- WHY (Nathan, 2026-12-19): "look back through the pay stubs I had you create over the last 3 months for Evan and for myself;
-- there should be info for customers we have paid on that you can use for commissions." Every job below is already marked
-- "paid outside the CRM" (production_jobs.payroll_settled_externally_at), so payroll no longer owes it, but nothing records
-- WHO was paid HOW MUCH, so the profit screens show "paid outside the CRM — amount not recorded". This adds those payments
-- to external_pay_records, the table lib/external-pay-records.ts writes (one row per person per job per payment; never a pay
-- line, never in a pay week / stub / export).
--
-- Source of every line: the PDF pay sheets made in past chats, checked turn by turn on 2026-12-19:
--   Fri 2026-10-23 — Evan: Parker 25% ownership share $541.00, Jones $891.00, Kaestner $2,159.82.
--                    Nathan: Jones $891.00, Kaestner $2,159.82, Cox (self-generated, 15.5% of the full $43,633.42) $6,763.18.
--                    Steve + Andrew each "OPP 9% Divided by 2": Jones $445.50, Kaestner $1,079.91, Cox $1,963.50.
--   Fri 2026-10-30 — Evan and Nathan each 9% of Lloyd (8313 Denbur) $31,551.19 = $2,839.61.
--   Fri 2026-11-06 — Nathan: Kimberly Green (160 Wesleyan) 15.5% of $10,440 = $1,618.20.
--   Fri 2026-11-20 — Evan and Nathan each 9% of Abruzzese gutters (1419 Dennbriar) $5,145.60 = $463.10.
-- paid_on = the pay date printed on the sheet (not checked against the bank).
-- NOT recorded here (not job pay, or no amount on file): Evan's buyout ($3,000.00 2026-10-02, $3,010.19 2026-11-13) and his
-- Peduto 25% share (paid before Oct 12, amount never put on a sheet).
--
-- Kinds: commission = Evan / Nathan sales commission (profit counts it as commission cost, lib/job-commission-actual.ts).
-- other = Evan's Parker 25% ownership share and Steve / Andrew per-job OPP (recorded for history; profit does NOT subtract
-- 'other'). Change c_opp_kind below to 'commission' BEFORE apply if Nathan wants the Oct 23 OPP to count as job cost.
--
-- Same rules as the one writer (addExternalPayment): owner as actor, audit row in payroll_override_audit
-- ('external_payment_add') written first, job + person are this company's (the table's trigger checks too), commission is
-- refused on a job the CRM itself already paid (none of these jobs has a pay line; checked 2026-12-19), a line already
-- recorded (same job / person / amount / day / kind, not voided) is skipped, never doubled. source 'import' with this run's
-- import_batch_id; the per-row key is unique per run.
--
-- HOW: running the file only (re)creates the backup table + functions in release_backups. Nothing changes until apply.
--   Preview: SELECT release_backups.arx_external_pay_history('preview');
--   Apply:   SELECT release_backups.arx_external_pay_history('apply');
--   Undo:    SELECT release_backups.undo_arx_external_pay_history();
-- Undo VOIDS the rows this run added (the table refuses deletes) and writes an 'external_payment_void' audit row for each;
-- a row someone already voided is left as is. Apply may run again after an undo (new run, new keys).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.arx_external_pay_history (
  run_id      uuid        NOT NULL,
  line_no     int         NOT NULL,
  record_id   uuid        NOT NULL,
  audit_id    uuid        NOT NULL,
  amount      numeric(12,2) NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  PRIMARY KEY (run_id, line_no)
);

-- The pay-sheet lines. Job and person ids were matched 2026-12-19 (job number + customer + address checked); the functions
-- re-check job number, company and "settled outside the CRM" before writing.
CREATE OR REPLACE FUNCTION release_backups.arx_external_pay_history_lines(p_opp_kind text)
RETURNS TABLE (line_no int, job_id uuid, job_number text, user_id uuid, person text, amount numeric, paid_on date, kind text, note text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT * FROM (VALUES
    -- Fri 2026-10-23
    ( 1, '07d28093-b04e-44da-b550-cdb5738c1ee2'::uuid, '26-0047', 'a9ca3fff-efb5-4654-a569-716bfaaf65c3'::uuid, 'Evan Waltz',   891.00::numeric, '2026-10-23'::date, 'commission', 'Pay sheet 2026-10-23: Arthur Jones, 540 Acorn Oaks Dr — commission (9% of $9,900.14)'),
    ( 2, 'ec03a03c-d74c-4640-a112-870db4ec849c',       '26-0044', 'a9ca3fff-efb5-4654-a569-716bfaaf65c3',       'Evan Waltz',  2159.82,          '2026-10-23',       'commission', 'Pay sheet 2026-10-23: Caitlin Kaestner, 639 Spring St SW — commission (9%; owner OK''d $0.08 under $2,159.90)'),
    ( 3, '0390be74-3cee-4f06-a0a5-27f67a2d2364',       '26-0040', 'a9ca3fff-efb5-4654-a569-716bfaaf65c3',       'Evan Waltz',   541.00,          '2026-10-23',       'other',      'Pay sheet 2026-10-23: Donald Parker, 100 Todd Dr NE — 25% ownership share (Pay and Exit Agreement), not commission'),
    ( 4, '07d28093-b04e-44da-b550-cdb5738c1ee2',       '26-0047', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall',  891.00,          '2026-10-23',       'commission', 'Pay sheet 2026-10-23: Arthur Jones, 540 Acorn Oaks Dr — sales commission (9% of $9,900.14)'),
    ( 5, 'ec03a03c-d74c-4640-a112-870db4ec849c',       '26-0044', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall', 2159.82,          '2026-10-23',       'commission', 'Pay sheet 2026-10-23: Caitlin Kaestner, 639 Spring St SW — sales commission (9%)'),
    ( 6, 'f36e8023-d9d2-48b7-b6f9-58dac0d97272',       '26-0046', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall', 6763.18,          '2026-10-23',       'commission', 'Pay sheet 2026-10-23: Nathan & Yvette Cox, 111 Corriher Springs Rd — self-generated sales commission (15.5% of full sale $43,633.42)'),
    ( 7, '07d28093-b04e-44da-b550-cdb5738c1ee2',       '26-0047', 'ea52ba8c-884b-4537-b0dc-347f8cef15df',       'Steve Potts',  445.50,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Arthur Jones — OPP 9% divided by 2'),
    ( 8, 'ec03a03c-d74c-4640-a112-870db4ec849c',       '26-0044', 'ea52ba8c-884b-4537-b0dc-347f8cef15df',       'Steve Potts', 1079.91,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Caitlin Kaestner — OPP 9% divided by 2'),
    ( 9, 'f36e8023-d9d2-48b7-b6f9-58dac0d97272',       '26-0046', 'ea52ba8c-884b-4537-b0dc-347f8cef15df',       'Steve Potts', 1963.50,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Nathan & Yvette Cox — OPP 9% divided by 2 (on full sale $43,633.42)'),
    (10, '07d28093-b04e-44da-b550-cdb5738c1ee2',       '26-0047', '8a343529-e4d3-4251-8b64-610cd54b750c',       'Andrew Waltz', 445.50,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Arthur Jones — OPP 9% divided by 2'),
    (11, 'ec03a03c-d74c-4640-a112-870db4ec849c',       '26-0044', '8a343529-e4d3-4251-8b64-610cd54b750c',       'Andrew Waltz',1079.91,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Caitlin Kaestner — OPP 9% divided by 2'),
    (12, 'f36e8023-d9d2-48b7-b6f9-58dac0d97272',       '26-0046', '8a343529-e4d3-4251-8b64-610cd54b750c',       'Andrew Waltz',1963.50,          '2026-10-23',       p_opp_kind,   'Pay sheet 2026-10-23: Nathan & Yvette Cox — OPP 9% divided by 2 (on full sale $43,633.42)'),
    -- Fri 2026-10-30
    (13, '44b13bfc-b15c-43d0-a16d-8c2c58993f2a',       '26-0043', 'a9ca3fff-efb5-4654-a569-716bfaaf65c3',       'Evan Waltz',  2839.61,          '2026-10-30',       'commission', 'Pay sheet 2026-10-30: Susan Lloyd, 8313 Denbur Dr — commission (9% of $31,551.19)'),
    (14, '44b13bfc-b15c-43d0-a16d-8c2c58993f2a',       '26-0043', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall', 2839.61,          '2026-10-30',       'commission', 'Pay sheet 2026-10-30: Susan Lloyd, 8313 Denbur Dr — sales commission (9% of $31,551.19)'),
    -- Fri 2026-11-06
    (15, '7c50f6ff-1f61-4e97-be3b-be3af0bb0265',       '26-0048', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall', 1618.20,          '2026-11-06',       'commission', 'Pay sheet 2026-11-06: Kimberly Green, 160 Wesleyan Dr — self-generated sales commission (15.5% of $10,440)'),
    -- Fri 2026-11-20
    (16, 'afd19d68-5ad0-4b90-abde-48a6850d47ab',       '26-0051', 'a9ca3fff-efb5-4654-a569-716bfaaf65c3',       'Evan Waltz',   463.10,          '2026-11-20',       'commission', 'Pay stub 2026-11-20: David Abruzzese gutters, 1419 Dennbriar Dr NW — commission (9% of $5,145.60)'),
    (17, 'afd19d68-5ad0-4b90-abde-48a6850d47ab',       '26-0051', '64699dad-8673-4709-90b7-c9d77b4529a8',       'Nathan Hall',  463.10,          '2026-11-20',       'commission', 'Pay stub 2026-11-20: David Abruzzese gutters, 1419 Dennbriar Dr NW — sales commission (9% of $5,145.60)')
  ) AS t(line_no, job_id, job_number, user_id, person, amount, paid_on, kind, note)
$$;

CREATE OR REPLACE FUNCTION release_backups.arx_external_pay_history(p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org      constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  c_owner    constant uuid := '64699dad-8673-4709-90b7-c9d77b4529a8';  -- Nathan Hall, owner (is_super_admin)
  c_opp_kind constant text := 'commission';                                 -- 'commission' = Oct 23 OPP counts as job cost in profit
  v_run   uuid := gen_random_uuid();
  v_rows  jsonb := '[]'::jsonb;
  v_bad   jsonb := '[]'::jsonb;
  v_added int := 0;
  v_skip  int := 0;
  r record;
  v_rec uuid;
  v_aud uuid;
  v_key text;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_mode = 'apply' THEN PERFORM pg_advisory_xact_lock(hashtext('arx_external_pay_history')); END IF;
  IF c_opp_kind NOT IN ('commission', 'other') THEN RAISE EXCEPTION 'c_opp_kind must be commission or other'; END IF;

  FOR r IN
    SELECT l.*, j.id AS found_job, j.job_number AS found_number, j.status AS job_status, j.sale_amount, j.commission_comp_base,
           j.payroll_settled_externally_at AS settled_at, c.name AS customer, u.full_name AS user_name,
           (u.id IS NOT NULL AND u.org_id = c_org) AS user_ok,
           (SELECT count(*) FROM payroll_payout_lines pl WHERE pl.job_id = l.job_id AND pl.org_id = c_org) AS crm_pay_lines,
           (SELECT e.id FROM external_pay_records e
             WHERE e.org_id = c_org AND e.job_id = l.job_id AND e.user_id = l.user_id AND e.amount = l.amount
               AND e.paid_on = l.paid_on AND e.kind = l.kind AND e.voided_at IS NULL LIMIT 1) AS already_id
      FROM release_backups.arx_external_pay_history_lines(c_opp_kind) l
      LEFT JOIN production_jobs j ON j.id = l.job_id AND j.org_id = c_org
      LEFT JOIN customers c ON c.id = j.customer_id
      LEFT JOIN users u ON u.id = l.user_id
     ORDER BY l.line_no
  LOOP
    v_rows := v_rows || jsonb_build_object(
      'line', r.line_no, 'pay_date', r.paid_on, 'person', r.user_name, 'job', r.found_number, 'customer', r.customer,
      'kind', r.kind, 'amount', r.amount, 'sale_amount', r.sale_amount, 'commission_base', r.commission_comp_base,
      'job_status', r.job_status, 'settled_outside', r.settled_at IS NOT NULL, 'crm_pay_lines', r.crm_pay_lines,
      'already_recorded', r.already_id IS NOT NULL);
    IF r.found_job IS NULL OR r.found_number IS DISTINCT FROM r.job_number THEN
      v_bad := v_bad || jsonb_build_object('line', r.line_no, 'why', 'job not found in ARX or job number changed');
    ELSIF NOT r.user_ok THEN
      v_bad := v_bad || jsonb_build_object('line', r.line_no, 'why', 'person not found in ARX');
    ELSIF r.settled_at IS NULL THEN
      v_bad := v_bad || jsonb_build_object('line', r.line_no, 'why', 'job is no longer marked paid outside the CRM');
    ELSIF r.kind = 'commission' AND r.crm_pay_lines > 0 THEN
      v_bad := v_bad || jsonb_build_object('line', r.line_no, 'why', 'the CRM already paid commission on this job (writer would ask to confirm)');
    END IF;
  END LOOP;

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'opp_kind', c_opp_kind, 'problems', v_bad, 'lines', v_rows,
      'total_to_add', (SELECT sum(l.amount) FROM release_backups.arx_external_pay_history_lines(c_opp_kind) l
                        WHERE NOT EXISTS (SELECT 1 FROM external_pay_records e WHERE e.org_id = c_org AND e.job_id = l.job_id
                          AND e.user_id = l.user_id AND e.amount = l.amount AND e.paid_on = l.paid_on AND e.kind = l.kind AND e.voided_at IS NULL)));
  END IF;

  IF jsonb_array_length(v_bad) > 0 THEN RAISE EXCEPTION 'refusing, nothing written: %', v_bad; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = c_owner AND org_id = c_org AND is_super_admin) THEN RAISE EXCEPTION 'owner not found'; END IF;

  FOR r IN
    SELECT l.*, u.full_name AS user_name,
           EXISTS (SELECT 1 FROM external_pay_records e WHERE e.org_id = c_org AND e.job_id = l.job_id AND e.user_id = l.user_id
                     AND e.amount = l.amount AND e.paid_on = l.paid_on AND e.kind = l.kind AND e.voided_at IS NULL) AS already
      FROM release_backups.arx_external_pay_history_lines(c_opp_kind) l
      JOIN users u ON u.id = l.user_id
     ORDER BY l.line_no
  LOOP
    IF r.already THEN v_skip := v_skip + 1; CONTINUE; END IF;
    v_rec := gen_random_uuid();
    v_key := 'datafix-2026-12-19-external-pay:' || v_run || ':' || r.line_no;
    -- Audit first, same shape as addExternalPayment's (reason line + the row as after_value).
    INSERT INTO payroll_override_audit (org_id, override_type, job_id, actor_user_id, reason, before_value, after_value)
    VALUES (c_org, 'external_payment_add', r.job_id, c_owner,
            format('Paid outside the CRM: %s $%s on %s', r.user_name, to_char(r.amount, 'FM999999990.00'), r.paid_on),
            NULL,
            jsonb_build_object('id', v_rec, 'job_id', r.job_id, 'user_id', r.user_id, 'payee_name', NULL, 'amount', r.amount,
                               'paid_on', r.paid_on, 'kind', r.kind, 'note', r.note, 'source', 'import', 'import_batch_id', v_run,
                               'created_by', c_owner, 'data_fix', '2026-12-19_arx_external_pay_history'))
    RETURNING id INTO v_aud;
    INSERT INTO external_pay_records (id, org_id, job_id, user_id, payee_name, amount, paid_on, kind, note, source,
                                      import_batch_id, idempotency_key, created_by)
    VALUES (v_rec, c_org, r.job_id, r.user_id, NULL, r.amount, r.paid_on, r.kind, r.note, 'import', v_run, v_key, c_owner);
    INSERT INTO release_backups.arx_external_pay_history (run_id, line_no, record_id, audit_id, amount)
    VALUES (v_run, r.line_no, v_rec, v_aud, r.amount);
    v_added := v_added + 1;
  END LOOP;

  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'added', v_added, 'skipped_already_recorded', v_skip,
    'total_added', (SELECT coalesce(sum(amount), 0) FROM release_backups.arx_external_pay_history WHERE run_id = v_run));
END $$;

CREATE OR REPLACE FUNCTION release_backups.undo_arx_external_pay_history()
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_org   constant uuid := '9089d4ad-f46c-405b-9798-6751d45a7051';
  c_owner constant uuid := '64699dad-8673-4709-90b7-c9d77b4529a8';
  c_why   constant text := 'Undo of data fix 2026-12-19_arx_external_pay_history';
  b record;
  v_n int;
  v_voided int := 0;
  v_left int := 0;
  v_at timestamptz := now();
BEGIN
  FOR b IN SELECT h.*, e.user_id, e.paid_on, e.kind, e.job_id FROM release_backups.arx_external_pay_history h
             JOIN external_pay_records e ON e.id = h.record_id AND e.org_id = c_org
            WHERE h.undone_at IS NULL ORDER BY h.run_id, h.line_no
  LOOP
    UPDATE external_pay_records SET voided_at = v_at, voided_by = c_owner, void_reason = c_why
     WHERE id = b.record_id AND org_id = c_org AND voided_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN
      INSERT INTO payroll_override_audit (org_id, override_type, job_id, actor_user_id, reason, before_value, after_value)
      VALUES (c_org, 'external_payment_void', b.job_id, c_owner, c_why,
              jsonb_build_object('id', b.record_id, 'amount', b.amount, 'user_id', b.user_id, 'paid_on', b.paid_on, 'kind', b.kind, 'voided_at', NULL),
              jsonb_build_object('id', b.record_id, 'voided_at', v_at));
      v_voided := v_voided + 1;
    ELSE
      v_left := v_left + 1;  -- someone already voided it in the app: leave it
    END IF;
    UPDATE release_backups.arx_external_pay_history SET undone_at = v_at WHERE run_id = b.run_id AND line_no = b.line_no;
  END LOOP;
  RETURN jsonb_build_object('voided', v_voided, 'already_voided_left_as_is', v_left);
END $$;
