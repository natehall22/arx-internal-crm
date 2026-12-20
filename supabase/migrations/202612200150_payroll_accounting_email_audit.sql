-- "Pay approved" email to accounting (lib/payroll-accounting-email.ts): two audit types on payroll_override_audit.
--   accounting_pay_email          - each send (or failed send) of the approved-pay email, with recipients and trigger.
--   accounting_recipients_change  - each change of "Send approved pay to" (before / after).
-- Additive: same list as live (checked 2026-12-20 with pg_get_constraintdef) plus two values. NOT applied by the builder: this drops and
-- re-adds a CHECK, so it needs Nathan's click. The code works without it (the audit insert fails 23514, is logged, and the send stands).
-- Rollback: re-run the 202612170010 constraint (without the two values) after deleting rows of these two types.
BEGIN;
ALTER TABLE public.payroll_override_audit DROP CONSTRAINT IF EXISTS payroll_override_audit_override_type_check;
ALTER TABLE public.payroll_override_audit ADD CONSTRAINT payroll_override_audit_override_type_check CHECK (override_type = ANY (ARRAY[
  'include_after_cutoff', 'off_cycle_payout', 'waive_missing_cost', 'manual_adjustment', 'push_chargeback_next_period',
  'override_pay_date', 'force_paid_in_full', 'sale_credit_change', 'settle_externally', 'unsettle_externally',
  'external_payment_add', 'external_payment_void', 'accounting_pay_email', 'accounting_recipients_change'
]::text[]));
COMMIT;
