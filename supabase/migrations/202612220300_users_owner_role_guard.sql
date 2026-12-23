-- Security batch S1 (2026-12-22): database backstops for the owner role and deactivated people. APPLIED to production 2026-12-22 (owner approved; section 2 as merged below).
--
-- 1. guard_users_owner_role (NEW trigger on public.users; guard_users_is_super_admin and guard_users_category_limit untouched).
--    A change of users.role TO or FROM 'owner' (and an INSERT with role 'owner') is refused unless it is done:
--      * by the server with no JWT (SQL editor / migrations: request.jwt claims empty), or
--      * by the service role ON BEHALF OF AN OWNER: the request carries header `x-capitol-actor: <user id>` and that user is an
--        active owner (is_super_admin, or role 'owner') of the same company as the row. The app sends this header on every
--        users write that sets a role (lib/role-presets.ts ACTOR_HEADER, app/api/admin/users PUT, lib/team-member-create.ts).
--    Browser sessions (anon / authenticated) can never change role at all (guard_users_is_super_admin), so this only narrows the
--    service role. Same claim reading as guard_users_is_super_admin (202611240040).
--    Code before this is applied: the app already refuses these changes for non-owners (owner-only rule in code); the header is
--    ignored by a database without the trigger.
--
-- 2. get_user_org_id(uuid) returns NULL for an inactive person (users.active = false). Every org policy keys on
--    `org_id = get_user_org_id(auth.uid())`, so a deactivated person's own JWT (or a token minted before the auth ban) reads and
--    writes nothing through REST. `active IS NULL` counts as active (same as the app: only `active === false` is refused).
--    Live definition captured 2026-12-22 (pg_get_functiondef, project anzqkklwcgaoeunzpqjh):
--      CREATE OR REPLACE FUNCTION public.get_user_org_id(user_uuid uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER
--      AS $function$ SELECT org_id FROM users WHERE id = user_uuid; $function$   (proconfig NULL; EXECUTE: authenticated, service_role)
--    The signature, language, SECURITY DEFINER and grants are kept; `search_path` is pinned (audit L4).
--    MERGED with 202612220200 (2026-12-22): 0200 (applied before this) added the sub-only-login guard and STABLE to the same
--    function. This body keeps BOTH guards and STABLE; a body with only the active guard would wipe 0200's guard. It is exactly
--    what production has (pg_get_functiondef, 2026-12-22, applied order 0200 -> 0237 -> 0300; 0237 section 5 set
--    search_path = public, extensions, pg_temp, re-pinned here to public, pg_temp). Test: supabase/tests/run-sub-login-deny.sh.
--
-- 3. revoke_user_sessions(uuid): deletes the person's auth sessions (refresh tokens go with them, FK ON DELETE CASCADE), so a
--    deactivation signs them out everywhere at once; Supabase Auth also refuses an access token whose session no longer exists.
--    Service role only. The app calls it on deactivate (lib/crm-login.ts signOutEverywhere) and tolerates it missing.
--
-- Apply order: AFTER 202612220200 (applying 0200 after this would drop the active guard from get_user_org_id). The code works
-- with or without this.
-- No data is changed by this migration. (The 3 inactive users without a ban, audit 01 H2, are a separate owner-approved fix.)
--
-- ROLLBACK (exact):
--   drop trigger if exists trg_guard_users_owner_role on public.users;
--   drop function if exists public.guard_users_owner_role();
--   drop function if exists public.revoke_user_sessions(uuid);
--   -- get_user_org_id goes back to 202612220200's body (sub guard, no active guard), NOT the pre-0200 original:
--   -- 0200 is still applied. To roll back 0200 too, run 0200's own ROLLBACK after this one.
--   CREATE OR REPLACE FUNCTION public.get_user_org_id(user_uuid uuid)
--    RETURNS uuid
--    LANGUAGE sql
--    STABLE
--    SECURITY DEFINER
--    SET search_path TO 'public', 'pg_temp'
--   AS $function$
--     SELECT u.org_id FROM public.users u WHERE u.id = user_uuid AND (u.role::text <> 'sub' OR coalesce(u.is_super_admin, false));
--   $function$;

-- ── 1. Owner role guard ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.guard_users_owner_role()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                          (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
                          '');
  v_actor uuid;
  v_actor_is_owner boolean := false;
begin
  if tg_op = 'INSERT' then
    if new.role::text is distinct from 'owner' then
      return new;
    end if;
  elsif new.role is not distinct from old.role
     or (new.role::text is distinct from 'owner' and old.role::text is distinct from 'owner') then
    return new;
  end if;

  -- No JWT at all: SQL editor, migrations.
  if v_role = '' then
    return new;
  end if;

  if v_role = 'service_role' then
    begin
      v_actor := (nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-capitol-actor')::uuid;
    exception when others then
      v_actor := null;
    end;
    if v_actor is not null then
      select true into v_actor_is_owner
      from public.users u
      where u.id = v_actor
        and u.org_id = new.org_id
        and u.active is distinct from false
        and (u.is_super_admin is true or u.role::text = 'owner');
    end if;
    if coalesce(v_actor_is_owner, false) then
      return new;
    end if;
  end if;

  raise exception 'Only an owner can give or remove the owner role' using errcode = '42501';
end;
$function$;

drop trigger if exists trg_guard_users_owner_role on public.users;
create trigger trg_guard_users_owner_role
  before insert or update of role on public.users
  for each row execute function public.guard_users_owner_role();

-- ── 2. get_user_org_id: NULL for an inactive person (and, from 202612220200, for a sub-only login) ───────────────────────
create or replace function public.get_user_org_id(user_uuid uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select u.org_id from public.users u
  where u.id = user_uuid
    and u.active is distinct from false
    and (u.role::text <> 'sub' or coalesce(u.is_super_admin, false));
$function$;

-- ── 3. Sign a person out everywhere (service role only) ─────────────────────────────────────────────────────────────────
create or replace function public.revoke_user_sessions(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_count integer;
begin
  delete from auth.sessions where user_id = p_user_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function public.revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.revoke_user_sessions(uuid) to service_role;
