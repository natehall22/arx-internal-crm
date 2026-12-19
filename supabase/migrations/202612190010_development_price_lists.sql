-- Development price lists: a builder prices by community (owner decision 2026-12-19, Nathan: Precision's D.R. Horton lots in
-- "Wesley Park" price from "D.R. Horton · Wesley Park"; Horton's other lots keep the plain "D.R. Horton" list).
-- Additive only. NOT applied: the owner approves first. The code works without it (every lot uses the customer's list, as
-- before, and the board's picker says "needs a database update").
--
-- A development is not a table: it is the name on the builder's lots (`properties.community`, matched case- and
-- space-insensitively = `community_key`, lib/properties.ts developmentKey). One row per (company, builder, development),
-- the same key as development_agreements. The ONE writer is setDevelopmentPriceList (lib/price-list-server.ts), which also
-- checks the list is this company's own; the ONE reader is resolveQuotePriceList / resolvePriceList.
-- Deleting a price list removes its development rows (those lots fall back to the builder's own list).
-- RLS on, no policies, no grants (service role only).
-- Rollback (nothing depends on it): DROP TABLE public.development_price_lists;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.development_price_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  community text NOT NULL CHECK (char_length(community) BETWEEN 1 AND 120),
  community_key text NOT NULL CHECK (char_length(community_key) BETWEEN 1 AND 120),
  pricebook_id uuid NOT NULL REFERENCES public.pricebooks(id) ON DELETE CASCADE,
  set_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT development_price_lists_one UNIQUE (org_id, customer_id, community_key)
);
ALTER TABLE public.development_price_lists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.development_price_lists FROM anon, authenticated;
