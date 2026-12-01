-- Payment types / payers for non-roofing companies: 'payment' (a plain payment) and 'draw' (a builder's draw) join payment_type;
-- 'builder' joins payer. ADDITIVE: the allowed sets only widen, every existing value stays valid. Stored values of existing
-- types are unchanged. The code answers a plain "needs a database update" message until this is applied.
ALTER TABLE public.job_payments DROP CONSTRAINT IF EXISTS job_payments_payment_type_check;
ALTER TABLE public.job_payments ADD CONSTRAINT job_payments_payment_type_check
  CHECK (payment_type IN ('deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other', 'payment', 'draw')) NOT VALID;

ALTER TABLE public.job_payments DROP CONSTRAINT IF EXISTS job_payments_payer_check;
ALTER TABLE public.job_payments ADD CONSTRAINT job_payments_payer_check
  CHECK (payer IN ('homeowner', 'insurance', 'financing', 'other', 'builder')) NOT VALID;
