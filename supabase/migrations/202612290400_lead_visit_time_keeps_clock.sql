-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (moving or cancelling a visit then leaves the lead's time as it is).
--
-- Every write to a lead stamps `updated_at`, and that stamp is both "Last Knock" on the pin and the clock of the 14-day takeover rule: who owns
-- a pin and who gets its setter credit. When a visit is moved or cancelled, the lead's `inspection_scheduled_for` should follow it, but an office
-- change to the calendar is not a knock. This makes the stamp skip a write that changes ONLY that column. Every other write stamps as before.
--
-- `lead_visit_time_keeps_clock()` tells the app that the trigger really is this one: the app writes the time only when it answers true, so there is
-- no order to keep between this and the deploy, and undoing it turns the write off again.
--
-- Changes no row. Replaces one trigger (a short exclusive lock on leads; gives up after 5 seconds instead of holding up the app: run it again).
-- Rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop function if exists public.lead_visit_time_keeps_clock();
--   drop trigger if exists update_leads_updated_at on public.leads;
--   create trigger update_leads_updated_at before update on public.leads for each row execute function public.update_updated_at_column();
--   commit;

begin;
set local lock_timeout = '5s';

drop trigger if exists update_leads_updated_at on public.leads;
create trigger update_leads_updated_at
  before update on public.leads
  for each row
  when (
    new.inspection_scheduled_for is not distinct from old.inspection_scheduled_for
    or (to_jsonb(new) - 'inspection_scheduled_for') is distinct from (to_jsonb(old) - 'inspection_scheduled_for')
  )
  execute function public.update_updated_at_column();

create or replace function public.lead_visit_time_keeps_clock()
returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.leads'::regclass
       and t.tgname = 'update_leads_updated_at'
       and t.tgenabled in ('O', 'A')
       and pg_get_triggerdef(t.oid) like '%WHEN%inspection_scheduled_for%'
  )
  -- A second stamp under another name would undo the point: then the answer is no.
  and not exists (
    select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
     where t.tgrelid = 'public.leads'::regclass and not t.tgisinternal and t.tgenabled <> 'D'
       and t.tgname <> 'update_leads_updated_at' and p.proname = 'update_updated_at_column'
  );
$fn$;

revoke all on function public.lead_visit_time_keeps_clock() from public, anon, authenticated;
grant execute on function public.lead_visit_time_keeps_clock() to service_role;

commit;
