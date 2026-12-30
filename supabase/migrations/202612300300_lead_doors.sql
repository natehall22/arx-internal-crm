-- Website leads that were turned away (2026-12-30), and the links a lead source used before.
-- ADDITIVE. NOT APPLIED (owner approves). Safe before or after the code: until it runs nothing is counted or kept, the screen says so,
-- and every form works as it does today. It changes no existing row and no existing table.
--
-- lead_turned_away        one row per post to a company's lead webhook or request page that was refused or did not save, with why and,
--                         for a real person, what they typed (so the owner can still call them). Emptied after 90 days by the hourly job.
-- lead_source_old_links   when a source's link is replaced or the source is deleted, a one-way hash of the old link, so a website
--                         still using it can be named. The link itself cannot be read back from the hash.
-- Both: server only (RLS on, no policies, no grants to signed-in people). Undo: supabase/rollbacks/202612300300_lead_doors_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.lead_turned_away (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  lead_source_id uuid NULL REFERENCES public.lead_sources(id) ON DELETE SET NULL,
  source_name    text NULL,                    -- kept when the source is deleted
  reason         text NOT NULL,                -- lib/lead-doors.ts TURNED_AWAY_REASONS (no CHECK: a new reason must never lose a person)
  details        jsonb NULL,                   -- name, phone, email, address, service, message: only what the person typed; cleared once handled
  created_at     timestamptz NOT NULL DEFAULT now(),
  sent_from      text NULL,                    -- a post with no known link: the website it says it came from
  told_at        timestamptz NULL,             -- the owner was told about this one
  fixed_at       timestamptz NULL,             -- the DOOR: someone said it is fixed. Says nothing about the person
  fixed_by       uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  handled_at     timestamptz NULL,             -- the PERSON: added as a lead or removed (details emptied). Says nothing about the door
  handled_by     uuid NULL REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS lead_turned_away_org_idx ON public.lead_turned_away (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS lead_turned_away_created_idx ON public.lead_turned_away (created_at);  -- the 90-day delete
ALTER TABLE public.lead_turned_away ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_turned_away FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_turned_away TO service_role;

CREATE TABLE IF NOT EXISTS public.lead_source_old_links (
  token_hash     text PRIMARY KEY,
  org_id         uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  lead_source_id uuid NULL REFERENCES public.lead_sources(id) ON DELETE SET NULL,
  source_name    text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_source_old_links_org_idx ON public.lead_source_old_links (org_id);
ALTER TABLE public.lead_source_old_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_source_old_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_source_old_links TO service_role;

COMMIT;
