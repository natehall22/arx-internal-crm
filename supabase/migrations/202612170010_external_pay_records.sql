-- Pay made OUTSIDE the CRM (2026-12-16, Nathan). A job can be marked "paid outside the CRM"
-- (production_jobs.payroll_settled_externally_at), which stops payroll paying it again, but nothing recorded HOW MUCH was paid
-- or to whom, so the profit screens (lib/job-commission-actual.ts) had no commission cost for those jobs.
--
-- One row per person per job per payment. NOT CRM payroll: no pay week, pay stub, export or PAY_LINE_SOURCES total reads it
-- (lib/payroll-week-total.ts is unchanged; test-locked in lib/__tests__/external-pay-records.test.ts).
-- Written ONLY by lib/external-pay-records.ts (service client, owner gate, audit row in payroll_override_audit).
-- Shaped for the coming bulk upload of this year's outside pay: job_id / user_id may be blank (an unmatched line waits to be
-- reconciled; payee_name keeps the name as uploaded), source 'import' + import_batch_id, and idempotency_key doubles as the
-- per-row upload key so a re-upload of the same file adds nothing.
--
-- Additive only: one new table, two triggers, and the audit type list widened by two values (existing values unchanged).
-- NOT applied by the builder. Apply BEFORE using the card's "Add a payment"; the profit screens work without it (a missing
-- table reads as "no payments recorded").
-- Rollback: DROP TABLE public.external_pay_records; DROP FUNCTION public.external_pay_records_guard(); then re-create
-- payroll_override_audit_override_type_check without 'external_payment_add' / 'external_payment_void' (delete those audit
-- rows first).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.external_pay_records (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES public.orgs(id) ON DELETE RESTRICT,
  job_id           uuid NULL REFERENCES public.production_jobs(id) ON DELETE RESTRICT,   -- NULL = not matched to a job yet
  user_id          uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,             -- NULL = not matched to a person yet
  payee_name       text NULL CHECK (payee_name IS NULL OR char_length(payee_name) <= 200),
  amount           numeric(12,2) NOT NULL CHECK (amount <> 0),                            -- negative = money paid back (imports)
  paid_on          date NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('commission', 'bonus', 'other')),
  note             text NULL CHECK (note IS NULL OR char_length(note) <= 500),
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import')),
  import_batch_id  uuid NULL,
  idempotency_key  text NULL CHECK (idempotency_key IS NULL OR char_length(idempotency_key) <= 200),
  created_by       uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  voided_at        timestamptz NULL,
  voided_by        uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  void_reason      text NULL CHECK (void_reason IS NULL OR char_length(void_reason) <= 500),
  CONSTRAINT external_pay_records_payee CHECK (user_id IS NOT NULL OR nullif(btrim(payee_name), '') IS NOT NULL),
  CONSTRAINT external_pay_records_void_complete CHECK (
    (voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
    OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND nullif(btrim(void_reason), '') IS NOT NULL)
  ),
  CONSTRAINT external_pay_records_import_batch CHECK (import_batch_id IS NULL OR source = 'import')
);

CREATE INDEX IF NOT EXISTS external_pay_records_org_job_idx ON public.external_pay_records (org_id, job_id);
CREATE INDEX IF NOT EXISTS external_pay_records_org_user_idx ON public.external_pay_records (org_id, user_id);
-- A double tap / retry of one "Add a payment" (or one upload row sent twice) is one row. The table is new, so this cannot fail.
CREATE UNIQUE INDEX IF NOT EXISTS external_pay_records_idempotency_uniq
  ON public.external_pay_records (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.external_pay_records ENABLE ROW LEVEL SECURITY;
-- No policies: signed-in users never read or write this table with their own token. The gated routes use the service client.
REVOKE ALL ON public.external_pay_records FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.external_pay_records TO service_role;
-- Belt and braces behind the delete trigger: TRUNCATE skips row triggers, so the service role may neither delete nor truncate.
REVOKE DELETE, TRUNCATE ON public.external_pay_records FROM service_role;

COMMENT ON TABLE public.external_pay_records IS
  'Pay made outside the CRM, per person per job per payment. Counts in job profit (lib/job-commission-actual.ts), never in pay weeks. Void, never delete. Written only by lib/external-pay-records.ts.';

-- Void, never delete; a row is otherwise fixed. The only changes allowed:
--   * void it once (voided_at / voided_by / void_reason set together, see the CHECK above);
--   * reconcile a still-live row: job_id or user_id from blank to a value (the coming upload matcher).
-- job_id and user_id must belong to the row's company (a second wall behind the app's checks).
CREATE OR REPLACE FUNCTION public.external_pay_records_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'external_pay_records: void the payment instead of deleting it' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NOT NULL THEN
      RAISE EXCEPTION 'external_pay_records: a voided payment cannot change' USING ERRCODE = '42501';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.paid_on IS DISTINCT FROM OLD.paid_on OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.note IS DISTINCT FROM OLD.note
       OR NEW.source IS DISTINCT FROM OLD.source OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.payee_name IS DISTINCT FROM OLD.payee_name
       OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR (OLD.job_id IS NOT NULL AND NEW.job_id IS DISTINCT FROM OLD.job_id)
       OR (OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
      RAISE EXCEPTION 'external_pay_records: only void, or match a blank job / person' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM production_jobs j WHERE j.id = NEW.job_id AND j.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'external_pay_records: job belongs to another company' USING ERRCODE = '23514';
  END IF;
  IF NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'external_pay_records: person belongs to another company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_external_pay_records_guard' AND tgrelid = 'public.external_pay_records'::regclass) THEN
    CREATE TRIGGER trg_external_pay_records_guard
      BEFORE INSERT OR UPDATE OR DELETE ON public.external_pay_records
      FOR EACH ROW EXECUTE FUNCTION public.external_pay_records_guard();
  END IF;
END
$$;

-- Audit types: the add / void of an outside payment are owner money actions, audited like force-paid and unsettle.
-- Same list as live (checked 2026-12-16 with pg_get_constraintdef) plus two values. The table is small (one row per override).
ALTER TABLE public.payroll_override_audit DROP CONSTRAINT IF EXISTS payroll_override_audit_override_type_check;
ALTER TABLE public.payroll_override_audit ADD CONSTRAINT payroll_override_audit_override_type_check CHECK (override_type = ANY (ARRAY[
  'include_after_cutoff', 'off_cycle_payout', 'waive_missing_cost', 'manual_adjustment', 'push_chargeback_next_period',
  'override_pay_date', 'force_paid_in_full', 'sale_credit_change', 'settle_externally', 'unsettle_externally',
  'external_payment_add', 'external_payment_void'
]::text[]));

COMMIT;
