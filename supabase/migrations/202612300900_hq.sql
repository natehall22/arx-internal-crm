-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (HQ says "not set up yet"; every company is unchanged).
--
-- HQ (hq.<product domain>): the product owners' own notes about the companies that buy the CRM.
--
-- What it does, in plain words:
--   1. hq_accounts: one card per customer (start date, price, setup steps, their contact, the day they stopped being one), typed by the owners.
--   2. hq_notes: check-in calls, notes, what the customer asked for, and what was changed on the card.
--   3. hq_people_requests: a copy of each walkthrough / trial request (today only an email exists).
--   4. `hq` becomes a reserved web name: no company can take hq.<product domain>. It takes over from `arx` (202611230090), which stays reserved. Same rule as 202611230090 plus 'hq'; mirrors
--      RESERVED_SUBDOMAINS in lib/company-host.ts. If a company already had that name this step would refuse and nothing would change.
-- What changes for existing data: nothing. No row is written, no value is changed.
--
-- Server only: RLS on with no policy and the browser roles revoked, so no company user can read or write any of it. Read and written only
-- by lib/hq/ behind lib/hq/access.ts. HQ people belong to no company, so who did it is kept as a name, not a users id.
-- Rollback: supabase/rollbacks/202612300900_hq.rollback.sql

BEGIN;
-- Gives up after 5 seconds instead of holding up the live app behind a long-running query; then nothing has changed and it can be run again.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.hq_people_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('website', 'by_hand')),
  name text NOT NULL CHECK (char_length(name) <= 160),
  company text NOT NULL CHECK (char_length(company) <= 160),
  email text NULL CHECK (char_length(email) <= 254),
  phone text NULL CHECK (char_length(phone) <= 40),
  -- What else they told us: trade, team size, current CRM, how they heard.
  details text NULL CHECK (char_length(details) <= 600),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Off the list: made a customer, or not going ahead. Never deleted.
  closed_at timestamptz NULL,
  closed_by text NULL,
  outcome text NULL CHECK (outcome IN ('customer', 'no'))
);
CREATE INDEX IF NOT EXISTS hq_people_requests_open ON public.hq_people_requests (created_at DESC) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.hq_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Their CRM. Blank until it is made. One card per company.
  org_id uuid NULL UNIQUE REFERENCES public.orgs(id) ON DELETE SET NULL,
  -- The request it came from: one request makes one customer, however often it is tapped.
  request_id uuid NULL UNIQUE REFERENCES public.hq_people_requests(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) <= 160),
  start_date date NULL,
  price_cents integer NULL CHECK (price_cents IS NULL OR price_cents >= 0),
  contact_name text NULL CHECK (char_length(contact_name) <= 160),
  contact_email text NULL CHECK (char_length(contact_email) <= 254),
  contact_phone text NULL CHECK (char_length(contact_phone) <= 40),
  moved_on date NULL,
  set_up_on date NULL,
  trained_on date NULL,
  first_bill_on date NULL,
  -- The company was already running when its card was made: the setup steps do not apply.
  already_on date NULL,
  -- No longer a customer since this day. HQ's own mark: it changes nothing at the company, and clearing it brings the card back.
  ended_on date NULL,
  -- The day they came back after that: check-in calls count from here again.
  back_on date NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.hq_notes (
  -- Given out by the screen, once per form, so a second tap never makes a second note.
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.hq_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('call', 'note', 'ask', 'change')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4500),
  happened_on date NOT NULL,
  -- Goes up with each correction, so a screen opened before it cannot save over it.
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  -- Only for 'ask': when we were done with it.
  done_at timestamptz NULL,
  done_by text NULL
);
CREATE INDEX IF NOT EXISTS hq_notes_by_account ON public.hq_notes (account_id, happened_on DESC, created_at DESC);

ALTER TABLE public.hq_people_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hq_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hq_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hq_people_requests, public.hq_accounts, public.hq_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hq_people_requests, public.hq_accounts, public.hq_notes TO service_role;

COMMENT ON TABLE public.hq_accounts IS 'HQ only (the product owners): one card per customer company. No company user can read it. Written only by lib/hq/store.ts.';
COMMENT ON TABLE public.hq_notes IS 'HQ only: check-in calls, notes and asks. Written only by lib/hq/store.ts.';
COMMENT ON TABLE public.hq_people_requests IS 'HQ only: walkthrough and trial requests. Written by lib/hq/store.ts.';

ALTER TABLE public.orgs DROP CONSTRAINT IF EXISTS orgs_subdomain_format;
ALTER TABLE public.orgs
  ADD CONSTRAINT orgs_subdomain_format CHECK (
    subdomain is null
    or (
      subdomain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
      and subdomain not in (
        'www', 'app', 'api', 'admin', 'auth', 'login', 'mail', 'email', 'smtp', 'status', 'help', 'support', 'docs',
        'static', 'assets', 'cdn', 'm', 'mobile', 'dev', 'staging', 'preview', 'test', 'arx', 'hq'
      )
    )
  );

COMMIT;
