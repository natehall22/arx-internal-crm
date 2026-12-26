-- A small copy of what the two migrations touch, with the live function bodies of 2026-12-26 (run-own-id-both-orders.sh).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;
create schema auth; create schema extensions; create schema storage;
grant usage on schema auth, public to anon, authenticated, service_role;
create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
create table auth.users (id uuid primary key);
create table auth.mfa_factors (user_id uuid, status text);
create table storage.objects (id int);
create table users (id uuid primary key, org_id uuid, role text, active boolean default true, is_super_admin boolean, custom_role_id uuid);
create table sub_contractors (id uuid primary key, user_id uuid);
create table permissions (id uuid, name text);
create table user_permissions (user_id uuid, permission_id uuid, expires_at timestamptz);
create table role_permissions (role_id uuid, permission_id uuid);
-- a = the person asking (has the authenticator app), b = someone in another company
insert into users (id, org_id, role) values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000a0', 'admin'),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-0000000000b0', 'admin');
insert into sub_contractors select gen_random_uuid(), id from users;
insert into auth.mfa_factors values ('00000000-0000-4000-8000-00000000000a', 'verified');

create function public.get_canvass_visible_user_ids(user_uuid uuid) returns setof uuid language plpgsql security definer as $$
BEGIN
  RETURN QUERY SELECT id FROM users;
END;
$$;
-- The other five get their live bodies from the rollback file itself; these only have to exist.
create function public.get_user_role(user_uuid uuid) returns text language sql security definer as $$ select null::text $$;
create function public.get_sub_id_for_user(user_uuid uuid) returns uuid language sql security definer as $$ select null::uuid $$;
\ir ../rollbacks/202612260110_user_helpers_own_id_only.rollback.sql

-- md5 of the live bodies, read from production 2026-12-26: the rollback file must put back exactly these.
create table live_bodies as
  select p.oid::regprocedure as fn, p.prosrc as src from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('get_user_org_id', 'get_user_role', 'get_sub_id_for_user', 'is_admin_or_manager', 'user_has_permission');
do $$ declare bad text; begin
  select string_agg(l.fn::text || ' ' || md5(l.src), ', ') into bad from live_bodies l
  where md5(l.src) not in ('bdfc8cb480f4da6bc9a0e10c10b8fab2', '52eadfdfd5723fd53bc715eb396e6c83', 'a4d764a2dbb6106f9744676056d579b6', '9b7e9ef55654f27dce334aa2a9422499', 'bc44d7c0c7c3cb01e9d5106ff21a20ad');
  if bad is not null then raise exception 'rollback file is not the live body: %', bad; end if;
end $$;
