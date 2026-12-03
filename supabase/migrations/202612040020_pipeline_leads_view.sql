-- Speed: the Leads list (and its stage tabs / tiles) filtered `leads` with the computed column public.lead_in_pipeline(l).
-- A SQL function whose body has a sub-select is never inlined, so Postgres called it once per lead row (~18k rows for the original
-- company, ~25 microseconds each = ~450 ms per scan, and one Leads page load ran 6 or more scans).
--
-- This view is the SAME rule written inline, so the planner checks the appointment / deal lookups once with hashed sub-plans
-- (measured read-only 2026-12-02 on prod: one scan 430-500 ms -> 60-125 ms, 72,802 -> 861 buffer hits).
--
-- ONE rule, two spellings: public.lead_in_pipeline (computed column; the dashboard and AI counts call it with the person's own
-- token, and it is SECURITY DEFINER so the appointment / deal lookups do not depend on that person's row access) and this view
-- (server-side readers only: service role, no row security). lib/__tests__/pipeline-leads-view-parity.test.ts fails if the
-- newest definitions of the two ever say different things. Change both in one migration.
--
-- Additive: nothing existing changes. The app falls back to leads + lead_in_pipeline until this is applied (lib/pipeline-leads.ts).
-- `select l.*` fixes the column list at creation: the readers only filter / order on columns that exist today, and full rows are
-- always read from `leads` itself.

create or replace view public.pipeline_leads with (security_invoker = true) as
select l.*
from public.leads l
where coalesce(
       (nullif(btrim(coalesce(l.homeowner_name, '')), '') is not null
          and (nullif(btrim(coalesce(l.phone, '')), '') is not null or nullif(btrim(coalesce(l.email, '')), '') is not null))
    or l.inspection_scheduled_at is not null
    or l.inspection_scheduled_for is not null
    or l.status::text in ('appointment', 'inspection', 'estimate_sent', 'won', 'lost')
    or exists (select 1 from public.scheduled_appointments a where a.lead_id = l.id and coalesce(a.status::text, '') <> 'cancelled')
    or exists (select 1 from public.opportunities o where o.lead_id = l.id)
    or l.channel::text = 'inbound'
    or lower(coalesce(l.source, '')) in ('web', 'yelp', 'referral', 'call_in', 'facebook-ad', 'ad_campaign')
    or lower(coalesce(l.source, '')) like 'website%'
    or l.source_type::text in ('website', 'google_ads', 'facebook', 'instagram', 'tiktok', 'youtube', 'bing_ads', 'referral', 'phone_call', 'partner', 'home_show', 'walk_in'),
    false);

-- Server only (the list routes use the service client). Browsers keep reading leads under row security.
revoke all on public.pipeline_leads from public, anon, authenticated;
grant select on public.pipeline_leads to service_role;
-- Read only, even for the server (Supabase's default grants would let service_role write through the view to leads).
revoke insert, update, delete, truncate, references, trigger on public.pipeline_leads from service_role;

comment on view public.pipeline_leads is
  'Leads in the pipeline: the same rule as public.lead_in_pipeline(leads), inline so it is checked set-wise. Service role only. Keep both in step (pipeline-leads-view-parity test).';

-- ROLLBACK: drop view if exists public.pipeline_leads;  (the app falls back to leads + lead_in_pipeline on its own)
