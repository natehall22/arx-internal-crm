-- People with no CRM login (2026-12-22, Nathan): crew members do not sign in (the crew lead clocks the whole crew in), but each
-- has an email so they get pay previews. Added through the ONE user writer (lib/team-member-create.ts) with `no_login`.
-- What actually blocks sign-in is the auth ban plus a random password nobody knows; this column only lets screens SHOW it
-- ("No login") and keeps a reactivation from lifting the ban (lib/crm-login.ts also reads auth app_metadata.crm_login, so the
-- code works before this is applied).
-- NULL = an ordinary sign-in (every existing person). false = no login until an owner turns it on (Users screen → Turn on login).
-- Nullable and additive. NOT applied by the builder: apply with Nathan present.
alter table public.users add column if not exists crm_login boolean null;

comment on column public.users.crm_login is 'false = this person has no CRM sign-in (pay emails only). NULL/true = ordinary sign-in.';
