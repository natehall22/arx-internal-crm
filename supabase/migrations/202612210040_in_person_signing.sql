-- Signing in person on a rep's phone (lib/signing/in-person.ts). Additive only. NOT APPLIED (apply with Nathan present).
-- The code works WITHOUT this migration: the sale, the notice, the PDF, the customer email and the certificate all work; only
-- (a) the signing_events rows for a door-sold quote and (b) the "Require a code when signing in person" setting need it. With
-- the setting ON and this table missing, signing in person is REFUSED (fails closed) with "ask the office".

-- 1. A door-sold quote gets an envelope (doc_kind 'quote', doc_id = the proposal id) so its evidence is ordinary signing_events.
ALTER TABLE public.signing_envelopes DROP CONSTRAINT IF EXISTS signing_envelopes_doc_kind_check;
ALTER TABLE public.signing_envelopes ADD CONSTRAINT signing_envelopes_doc_kind_check
  CHECK (doc_kind IN ('contract', 'change-order', 'signature-request', 'quote'));

-- 2. Two new evidence events: the code sent to the customer, and the code typed back on the rep's phone.
ALTER TABLE public.signing_events DROP CONSTRAINT IF EXISTS signing_events_event_check;
ALTER TABLE public.signing_events ADD CONSTRAINT signing_events_event_check CHECK (event IN (
  'sent', 'resent', 'reminder_sent', 'viewed', 'consent_given', 'signed', 'declined', 'voided', 'extended',
  'completed', 'certificate_issued', 'copy_sent', 'filed', 'code_sent', 'code_verified'
));

-- 3. One-time signing codes. Only the SHA-256 of the code (salted with the row id) is stored; 10-minute expiry, 5 tries.
CREATE TABLE IF NOT EXISTS public.signing_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES public.orgs(id),
  -- What is being signed: ('quote', proposal id) | ('signature-request', signer id) | ('contract' / 'change-order', row id).
  subject_kind   text NOT NULL,
  subject_id     uuid NOT NULL,
  code_hash      text NOT NULL,
  -- Where it went ('email' / 'sms') and a masked address for the certificate; never the full address.
  channels       text[] NOT NULL DEFAULT '{}',
  sent_to        text,
  attempts       integer NOT NULL DEFAULT 0,
  expires_at     timestamptz NOT NULL,
  verified_at    timestamptz,
  created_by     uuid,  -- plain uuid: the rep who asked for it (no FK, evidence outlives a user)
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signing_codes_subject_idx ON public.signing_codes (org_id, subject_kind, subject_id, created_at DESC);
CREATE INDEX IF NOT EXISTS signing_codes_creator_idx ON public.signing_codes (org_id, created_by, created_at DESC);
ALTER TABLE public.signing_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.signing_codes FROM anon, authenticated;

SELECT pg_notify('pgrst', 'reload schema');
