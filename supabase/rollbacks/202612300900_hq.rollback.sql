-- Undo 202612300900_hq.sql. THE HQ NOTES, CARDS AND REQUESTS ARE LOST: export the three tables first if they hold anything.
-- Start dates, prices, and the "already set up" and "no longer a customer" and "came back" days (already_on, ended_on, back_on) go with the cards. No company data is touched. Switch HQ off first (empty HQ_PEOPLE).
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.hq_notes;
DROP TABLE IF EXISTS public.hq_accounts;
DROP TABLE IF EXISTS public.hq_people_requests;
-- The web-name rule as 202611230090 left it.
ALTER TABLE public.orgs DROP CONSTRAINT IF EXISTS orgs_subdomain_format;
ALTER TABLE public.orgs
  ADD CONSTRAINT orgs_subdomain_format CHECK (
    subdomain is null
    or (
      subdomain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
      and subdomain not in (
        'www', 'app', 'api', 'admin', 'auth', 'login', 'mail', 'email', 'smtp', 'status', 'help', 'support', 'docs',
        'static', 'assets', 'cdn', 'm', 'mobile', 'dev', 'staging', 'preview', 'test', 'arx'
      )
    )
  );
COMMIT;
