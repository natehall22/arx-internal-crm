-- Quote builder PR3: price lock, whole-quote discount band, price-change log, owner approval.
-- ADDITIVE and safe before or after the code (the code tolerates the columns / table missing; the owner switch refuses to turn the lock
-- on until this has been applied). Apply AFTER 202612030010.
--
--  proposal_line_items.list_price     numeric  the price book's unit price when the line was saved (server-stamped, lock on only).
--  proposal_line_items.price_reason   text     why the unit price differs from list (required below list).
--  proposals.price_approval           text     NULL = nothing needed | 'needed' (beyond the rep's band) | 'approved' (an owner OK'd it).
--  proposals.price_approved_by/_at/_fingerprint   who approved, when, and the content they approved (any change voids it).
--  proposals.price_fingerprint        text     content hash at the last save with the lock on (so an unchanged re-save logs nothing).
--  proposals.price_approval_requested_at/_by   "Ask owner to approve" was pressed (one bell per ask).
--  proposal_price_changes             the log (service role only): one row per price change / discount / approval / send-back.
--  quote_pricing_settings_log         who changed the owner's price rules, and when (service role only, only ever added to).
--
-- Rollback (nothing else reads them): DROP TABLE proposal_price_changes; DROP TABLE quote_pricing_settings_log; ALTER TABLE proposals DROP COLUMN price_approval, ...;
-- ALTER TABLE proposal_line_items DROP COLUMN list_price, DROP COLUMN price_reason.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.proposal_line_items
  ADD COLUMN IF NOT EXISTS list_price numeric NULL,
  ADD COLUMN IF NOT EXISTS price_reason text NULL;

ALTER TABLE public.proposals
  ADD COLUMN IF NOT EXISTS price_approval text NULL,
  ADD COLUMN IF NOT EXISTS price_approved_by uuid NULL,
  ADD COLUMN IF NOT EXISTS price_approved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS price_approved_fingerprint text NULL,
  ADD COLUMN IF NOT EXISTS price_fingerprint text NULL,
  ADD COLUMN IF NOT EXISTS price_approval_requested_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS price_approval_requested_by uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'proposals_price_approval_known') THEN
    ALTER TABLE public.proposals ADD CONSTRAINT proposals_price_approval_known CHECK (price_approval IS NULL OR price_approval IN ('needed', 'approved'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.proposal_price_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  proposal_id uuid NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  -- Lines are rewritten on every builder save, so the line is named, not pointed at.
  item_id uuid NULL,
  line_name text NULL,
  kind text NOT NULL CHECK (kind IN ('override', 'discount', 'approved', 'sent_back')),
  list_cents integer NULL,
  new_cents integer NULL,
  quantity numeric NULL,
  below_percent numeric NULL,
  reason text NULL,
  -- lib/change-log.ts shape: [{ field, label, old, new }]
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  by_user_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS proposal_price_changes_proposal_idx ON public.proposal_price_changes (proposal_id, created_at DESC);

ALTER TABLE public.proposal_price_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.proposal_price_changes FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.quote_pricing_settings_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  by_user_id uuid NULL,
  -- [{ field, old, new }]
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quote_pricing_settings_log_org_idx ON public.quote_pricing_settings_log (org_id, created_at DESC);
ALTER TABLE public.quote_pricing_settings_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_pricing_settings_log FROM PUBLIC, anon, authenticated;
