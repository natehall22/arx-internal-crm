-- A phone's alerts belong to the last person who signed in on it, in one step (canvass isolation audit 2026-12-26, finding 2).
-- NOT APPLIED. The app already takes a phone off the last person when the next one registers it, in two steps (save, then remove).
-- This does both in one transaction, one request per phone at a time, so a dropped connection in between can never leave the phone
-- on two people. Adds one function for the server only; no table and no row changes when it is applied.
-- The code falls back to the two steps while this is not there.
-- Rollback: drop function if exists public.claim_phone_token(uuid, uuid, text, text);

begin;

create or replace function public.claim_phone_token(p_user_id uuid, p_org_id uuid, p_device_token text, p_environment text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform pg_advisory_xact_lock(hashtextextended('phone-token:' || p_device_token, 0));

  delete from public.mobile_device_tokens where device_token = p_device_token and user_id <> p_user_id;

  insert into public.mobile_device_tokens (user_id, org_id, device_token, platform, environment, last_seen_at)
  values (p_user_id, p_org_id, p_device_token, 'ios', p_environment, clock_timestamp())
  on conflict (user_id, device_token) do update
    set org_id = excluded.org_id, platform = excluded.platform, environment = excluded.environment, last_seen_at = excluded.last_seen_at;

  return true;
end;
$fn$;

revoke all on function public.claim_phone_token(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_phone_token(uuid, uuid, text, text) to service_role;

commit;
