-- Customer messages: two new kinds for insurance claim updates (the ACV check arrived, depreciation filed).
-- Needs nothing else, but it REPLACES the customer_messages.kind CHECK constraint, so a person applies it in Supabase on purpose.
-- Until it is applied the two messages cannot be queued: the code catches the refusal and the claim itself is unaffected.
-- Both messages are OFF for every company until an owner turns each on (Settings -> Customer messages).
-- Rollback: re-add the constraint without 'claim_acv_received' and 'claim_depreciation_filed' (no such rows may exist then).

BEGIN;
ALTER TABLE public.customer_messages DROP CONSTRAINT IF EXISTS customer_messages_kind_check;
ALTER TABLE public.customer_messages ADD CONSTRAINT customer_messages_kind_check
  CHECK (kind IN ('visit_reminder', 'visit_on_the_way', 'visit_done', 'quote_follow_up', 'invoice_reminder', 'staff_reply', 'sms_compliance', 'pay_link',
                  'claim_acv_received', 'claim_depreciation_filed'));
COMMIT;
