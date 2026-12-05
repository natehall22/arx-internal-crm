-- How each signature on an agreement was made: 'typed' (the person's name adopted in the script face, stored as the same PNG
-- a drawn one is) or 'drawn'. Evidence only (the signing certificate and the 'signed' event print it). Additive and nullable:
-- rows from before stay NULL (= not recorded). The code writes these keys only when the columns exist and works without them.
-- NOT APPLIED. Apply any time (before or after the code).

ALTER TABLE public.order_form_contracts
  ADD COLUMN IF NOT EXISTS customer_signature_method text NULL,
  ADD COLUMN IF NOT EXISTS rep_signature_method text NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_form_contracts_customer_signature_method_check') THEN
    ALTER TABLE public.order_form_contracts
      ADD CONSTRAINT order_form_contracts_customer_signature_method_check
      CHECK (customer_signature_method IS NULL OR customer_signature_method IN ('typed', 'drawn'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_form_contracts_rep_signature_method_check') THEN
    ALTER TABLE public.order_form_contracts
      ADD CONSTRAINT order_form_contracts_rep_signature_method_check
      CHECK (rep_signature_method IS NULL OR rep_signature_method IN ('typed', 'drawn'));
  END IF;
END $$;
