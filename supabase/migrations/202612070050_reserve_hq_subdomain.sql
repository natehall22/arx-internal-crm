-- Reserve `hq` (hq.arxcapitol.com) for the platform's own address: /support, its APIs and platform-staff sign-in
-- (Nathan, 2026-12-07; docs/support-access.md → HQ). Same rule as 202611230090 plus 'hq'; mirrors RESERVED_SUBDOMAINS in
-- lib/company-host.ts — keep them equal ('arx' stays reserved).
-- Safe on prod: no company and no retired alias uses 'hq' (checked 2026-12-07). The code already refuses 'hq' as a company
-- name without this (normalizeSubdomain), so it can be applied before or after the code. Replaces a CHECK constraint:
-- needs Nathan's click in Supabase. NOT applied.
-- Rollback: re-run 202611230090 (the same constraint without 'hq').
begin;
set local lock_timeout = '5s';
alter table public.orgs drop constraint if exists orgs_subdomain_format;
alter table public.orgs
  add constraint orgs_subdomain_format check (
    subdomain is null
    or (
      subdomain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
      and subdomain not in (
        'www', 'app', 'api', 'admin', 'auth', 'login', 'mail', 'email', 'smtp', 'status', 'help', 'support', 'docs',
        'static', 'assets', 'cdn', 'm', 'mobile', 'dev', 'staging', 'preview', 'test', 'arx', 'hq'
      )
    )
  );
commit;
