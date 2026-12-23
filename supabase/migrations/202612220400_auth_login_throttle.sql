-- Staff sign-in throttle (security audit M2) + late crew clock taps held for the office (M1). NOT APPLIED — apply when
-- Nathan is present. Both parts are additive; the code works without them (sign-in fails open; a late crew tap is refused
-- as before).
--
-- Counts FAILED staff sign-ins per key in the database (so every server instance sees the same count). Keys are built by
-- lib/login-throttle.ts and are hashes, never raw emails or addresses:
--   pair:<hash of email + ip>  10 failures / 15 min   (one attacker on one account)
--   email:<hash of email>      30 failures / 60 min   (many addresses on one account)
--   ip:<hash of ip>            50 failures / 15 min   (one address trying many accounts)
-- Reaching a limit locks that key for 60 s. While the key is "hot" (a lockout in the last 24 h) its limit drops to a fifth
-- (pair 2, email 6, ip 10) and each new lock doubles, up to 15 min. Never permanent: the lock always runs out, and a successful sign-in clears the pair and
-- email keys. A locked key refuses before the password is checked, with the same words for every account (no account
-- enumeration: unknown emails are counted exactly like real ones).
--
-- Before this is applied the code fails OPEN (sign-in works as today) and logs "login throttle not applied".
--
-- Rollback (manual):
--   drop function if exists public.auth_login_throttle_check(text[]);
--   drop function if exists public.auth_login_throttle_fail(text[], integer[], integer[], integer, integer);
--   drop function if exists public.auth_login_throttle_clear(text[]);
--   drop table if exists public.auth_login_throttle;
--   drop table if exists public.time_tap_holds;
--   drop function if exists arx_private.time_tap_holds_same_org();

begin;

create table if not exists public.auth_login_throttle (
  key text primary key,
  failures integer not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz null,
  lockouts integer not null default 0,
  last_lockout_at timestamptz null,
  updated_at timestamptz not null default now(),
  constraint auth_login_throttle_key_shape check (key ~ '^(pair|email|ip):[0-9a-f]{64}$')
);

alter table public.auth_login_throttle enable row level security;
revoke all on public.auth_login_throttle from anon, authenticated;

-- Seconds until every given key may try again (0 = none locked).
create or replace function public.auth_login_throttle_check(p_keys text[])
returns integer
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(max(ceil(extract(epoch from (locked_until - now()))))::integer, 0)
    from public.auth_login_throttle
   where key = any(p_keys) and locked_until > now();
$$;

-- Record one failed sign-in on each key (p_limits / p_windows line up with p_keys). Returns the longest lock now in force
-- on any of them, in seconds (0 = none).
create or replace function public.auth_login_throttle_fail(p_keys text[], p_limits integer[], p_windows integer[], p_base_lock_seconds integer, p_max_lock_seconds integer)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  i integer;
  r public.auth_login_throttle%rowtype;
  v_hot boolean;
  v_lock integer;
  v_limit integer;
  v_out integer := 0;
begin
  if p_keys is null or array_length(p_keys, 1) is null then return 0; end if;
  if array_length(p_keys, 1) <> array_length(p_limits, 1) or array_length(p_keys, 1) <> array_length(p_windows, 1) then
    raise exception 'auth_login_throttle_fail: keys, limits and windows must line up';
  end if;
  for i in 1 .. array_length(p_keys, 1) loop
    insert into public.auth_login_throttle as t (key, failures, window_start, updated_at)
    values (p_keys[i], 0, now(), now())
    on conflict (key) do nothing;
    select * into r from public.auth_login_throttle where key = p_keys[i] for update;
    -- A key stays "hot" for 24 h after its last lockout: a fifth of the limit locks it again, twice as long.
    v_hot := r.last_lockout_at is not null and r.last_lockout_at > now() - interval '24 hours';
    if not v_hot then r.lockouts := 0; end if;
    if r.window_start < now() - make_interval(secs => p_windows[i]) then
      r.failures := 0;
      r.window_start := now();
    end if;
    r.failures := r.failures + 1;
    v_limit := case when v_hot and r.lockouts > 0 then greatest(1, p_limits[i] / 5) else p_limits[i] end;
    if r.failures >= v_limit then
      v_lock := least(p_max_lock_seconds, p_base_lock_seconds * power(2, least(r.lockouts, 20))::integer);
      r.locked_until := greatest(coalesce(r.locked_until, now()), now() + make_interval(secs => v_lock));
      r.lockouts := r.lockouts + 1;
      r.last_lockout_at := now();
      r.failures := 0;
      r.window_start := now();
    end if;
    update public.auth_login_throttle
       set failures = r.failures, window_start = r.window_start, locked_until = r.locked_until,
           lockouts = r.lockouts, last_lockout_at = r.last_lockout_at, updated_at = now()
     where key = p_keys[i];
    if r.locked_until is not null and r.locked_until > now() then
      v_out := greatest(v_out, ceil(extract(epoch from (r.locked_until - now())))::integer);
    end if;
  end loop;
  -- Housekeeping: a few rows quiet for 2 days at a time.
  delete from public.auth_login_throttle
   where key in (select key from public.auth_login_throttle where updated_at < now() - interval '2 days' and (locked_until is null or locked_until < now()) limit 50);
  return v_out;
end;
$$;

-- A successful sign-in: forget these keys (the pair and the email; never the address, which may be shared by an attacker).
create or replace function public.auth_login_throttle_clear(p_keys text[])
returns void
language sql
set search_path = public, pg_temp
as $$
  delete from public.auth_login_throttle where key = any(p_keys);
$$;

revoke all on function public.auth_login_throttle_check(text[]) from public, anon, authenticated;
revoke all on function public.auth_login_throttle_fail(text[], integer[], integer[], integer, integer) from public, anon, authenticated;
revoke all on function public.auth_login_throttle_clear(text[]) from public, anon, authenticated;
grant execute on function public.auth_login_throttle_check(text[]) to service_role;
grant execute on function public.auth_login_throttle_fail(text[], integer[], integer[], integer, integer) to service_role;
grant execute on function public.auth_login_throttle_clear(text[]) to service_role;

-- ---- Late crew clock taps held for the office (security audit M1, review fix) -------------------------------------------
-- A crew phone link tap stated more than the company's cap (default 36 h) before it arrived is not written into
-- time_entries (so payroll, job cost, billing and reports never see it); it waits here until the office applies it
-- (lib/time-tracking-db.ts decideLateTap → the normal tap writer) or dismisses it. One row per tap id.
create table if not exists public.time_tap_holds (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  sub_id uuid null references public.sub_contractors(id) on delete set null,
  tap_id text not null check (char_length(tap_id) <= 64),
  tap jsonb not null,
  stated_at timestamptz not null,
  received_at timestamptz not null default now(),
  status text not null default 'waiting' check (status in ('waiting', 'applied', 'dismissed')),
  decided_by uuid null references public.users(id) on delete restrict,
  decided_at timestamptz null,
  decision_note text null check (decision_note is null or char_length(decision_note) <= 300),
  unique (org_id, tap_id)
);
create index if not exists time_tap_holds_waiting on public.time_tap_holds (org_id, received_at) where status = 'waiting';
alter table public.time_tap_holds enable row level security;
revoke all on public.time_tap_holds from anon, authenticated;

-- The crew and the deciding person must be in the row's company (the service client skips RLS).
create or replace function arx_private.time_tap_holds_same_org() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.sub_id is not null and not exists (select 1 from public.sub_contractors s where s.id = new.sub_id and s.org_id = new.org_id) then
    raise exception 'time_tap_holds: crew is not in this company' using errcode = '42501';
  end if;
  if new.decided_by is not null and not exists (select 1 from public.users u where u.id = new.decided_by and u.org_id = new.org_id) then
    raise exception 'time_tap_holds: person is not in this company' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function arx_private.time_tap_holds_same_org() from public;
drop trigger if exists time_tap_holds_same_org on public.time_tap_holds;
create trigger time_tap_holds_same_org before insert or update of org_id, sub_id, decided_by on public.time_tap_holds
  for each row execute function arx_private.time_tap_holds_same_org();

commit;
