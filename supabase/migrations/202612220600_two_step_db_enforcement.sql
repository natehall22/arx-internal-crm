-- Two-step sign-in enforced by the DATABASE too (security batch S6, branch sec/s6-mfa). NOT APPLIED — the owner applies it.
--
-- Why: the app checks two-step in resolveAuthUncached (lib/auth.ts), but a password-only (aal1) Supabase token could be used
-- straight against the Supabase REST API, which never runs that code. This adds, on EVERY public table that has row-level
-- security on, one RESTRICTIVE policy for the `authenticated` role (Supabase's documented MFA pattern): the request's token must be
-- aal2, OR the person has no verified authenticator app. Restrictive = ANDed with the table's existing permissive policies, so it
-- can only take access away, never add it.
--   * service_role (every server route) bypasses RLS: unaffected.
--   * anon (public pages): the policy is only `to authenticated`: unaffected.
--   * people with no app (field roles, and anyone who has not turned it on): NOT EXISTS → true: unaffected.
--   * a required role in the grace window with no app: still reaches REST with a password alone (accepted for the grace window;
--     the app forces set-up when it ends). Covered by docs/rules/access-and-permissions.md.
--   * users table: its update (and every other) policy is covered by the same restrictive policy.
-- A table that turns RLS on LATER does not get the policy by itself: re-run section 3 (it is idempotent) in that migration.
--
-- Also: the backup-code table (keyed hashes only; spent with one conditional update so a code works exactly once).

-- 1. The check, as a stable SECURITY DEFINER helper (auth.mfa_factors is not readable by `authenticated`).
create or replace function arx_private.mfa_level_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;
revoke all on function arx_private.mfa_level_ok() from public;
grant execute on function arx_private.mfa_level_ok() to authenticated;

-- 2. Backup codes (service role only: RLS on, no permissive policies).
create table if not exists public.user_mfa_backup_codes (
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  primary key (user_id, code_hash)
);
alter table public.user_mfa_backup_codes enable row level security;

-- 3. The restrictive policy on every public table with RLS on (idempotent). `(select …)` = evaluated once per statement.
do $$
declare r record;
begin
  for r in
    select n.nspname as s, c.relname as t
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity and not c.relispartition
  loop
    execute format('drop policy if exists two_step_required on %I.%I', r.s, r.t);
    execute format(
      'create policy two_step_required on %I.%I as restrictive for all to authenticated using ((select arx_private.mfa_level_ok())) with check ((select arx_private.mfa_level_ok()))',
      r.s, r.t
    );
  end loop;
end $$;

-- ROLLBACK (exact):
-- do $$ declare r record; begin
--   for r in select schemaname, tablename from pg_policies where policyname = 'two_step_required' loop
--     execute format('drop policy if exists two_step_required on %I.%I', r.schemaname, r.tablename);
--   end loop;
-- end $$;
-- drop table if exists public.user_mfa_backup_codes;
-- drop function if exists arx_private.mfa_level_ok();
