-- Pipeline tickers (Leads and Opportunities tabs): the week's numbers and the rows behind each one, from ONE database definition.
-- Additive (new functions only, nothing altered). Service role only. APPLY AFTER 202612030120 (deal_scope_ids) and 202612040020 (view public.pipeline_leads, the lead_in_pipeline rule inline).
-- Until it is applied the tiles show a dash (never a false 0) and carry no link; the lists are untouched.
--
-- What a tile counts is exactly what the list under it shows:
--   Leads tab (lead rows, the same scope as GET /api/leads + the stage rule of lib/pipeline-stage.ts partitionPipeline):
--     new_week / new_prev        created in the window                      (list: ?when=new_week, a filter on leads.created_at)
--     not_contacted              status still 'new'                         (list: ?status=new)
--     appt_week / appt_prev      first non-cancelled appointment set in it  (list: ?when=appt_week, the ids from pipeline_lead_when_ids)
--     deal_week / deal_prev      its deal (opportunity) was created in it   (list: ?when=deal_week, the ids from pipeline_lead_when_ids)
--   Opportunities tab (deals in the viewer's deal scope, lib/deal-scope.ts, + the work-category scope of lib/category-scope.ts):
--     quotes_week / quotes_prev  first quote sent in the window (proposal sent_at, else pdf_generated_at, else created_at: the rule
--                                Today's "waiting for a signature" uses), whether the deal is since won or lost
--     waiting                    a proposal still 'sent' and the deal not won / lost (lib/today.ts listUnsignedProposals)
--     won_week / won_prev        status won; dated by its signed sale agreement, else the recorded outcome time
--     lost_week / lost_prev      status lost; dated by the recorded outcome time
-- A deal has no won / lost timestamp of its own. One with no real date (no signed agreement and no recorded outcome time) is in no dated
-- tile: it is never dated by its last edit. The tile and its list use the same dates.
-- Plain SQL, SECURITY INVOKER, service role only (the app calls them with the service client; row security is not involved).

begin;

-- ---- Leads list filter: the leads whose first appointment / first deal fell in a window (the list reads them with .in('id', ...)) ----
-- p_kind 'appt' = first non-cancelled appointment created in [p_from, p_to); 'deal' = first opportunity created in it. Grouped once per
-- company, so the list never evaluates a per-row function.
create or replace function public.pipeline_lead_when_ids(p_org uuid, p_kind text, p_from timestamptz, p_to timestamptz)
returns setof uuid
language sql stable set search_path = public, pg_temp
as $$
  select x.lead_id from (
    select a.lead_id, min(a.created_at) as at from public.scheduled_appointments a
     where p_kind = 'appt' and a.org_id = p_org and a.lead_id is not null and coalesce(a.status::text, '') <> 'cancelled' group by a.lead_id
    union all
    select o.lead_id, min(o.created_at) from public.opportunities o
     where p_kind = 'deal' and o.org_id = p_org and o.lead_id is not null group by o.lead_id
  ) x where x.at >= p_from and x.at < p_to order by x.lead_id;
$$;

-- ---- the deals a person sees, with their stage and dates ---------------------------------------------------------------------
-- p_deal_mode: 'all' | 'self' | 'team' (lib/deal-scope.ts dealScopeMode). p_cat: null = no category limit, else the allowed slugs
-- (and '__none' for records with no category), read exactly like lib/category-scope.ts filterDealsToScope.
create or replace function public.pipeline_visible_deals(p_org uuid, p_user uuid, p_deal_mode text, p_cat text[])
returns table (id uuid, lead_id uuid, status text, stage text, quote_sent_at timestamptz, waiting boolean, won_at timestamptz, lost_at timestamptz)
language sql stable set search_path = public, pg_temp
as $$
  select o.id, o.lead_id, o.status::text,
         case when o.status::text = 'won' then 'customer' when q.sent_at is not null then 'opportunity' else 'lead' end,
         q.sent_at,
         coalesce(q.waiting, false),
         case when o.status::text = 'won' then coalesce(w.signed_at, o.inspection_outcome_at) end,
         case when o.status::text = 'lost' then o.inspection_outcome_at end
    from public.opportunities o
    left join lateral (
      select min(coalesce(p.sent_at, p.pdf_generated_at, p.created_at)) as sent_at, bool_or(p.status = 'sent') as waiting
        from public.proposals p
       where p.org_id = o.org_id and p.opportunity_id = o.id and p.status in ('sent', 'viewed', 'accepted', 'declined', 'expired')
    ) q on true
    left join lateral (
      select max(c.customer_signed_at) as signed_at
        from public.order_form_contracts c
       where c.org_id = o.org_id and c.opportunity_id = o.id and c.status::text = 'completed' and c.agreement_type::text in ('installation', 'repair')
    ) w on true
   where o.org_id = p_org
     and (p_deal_mode = 'all' or o.id in (select public.deal_scope_ids(p_org, p_user, p_deal_mode = 'team')))
     and case
           when p_cat is null then true
           when o.customer_id is not null then coalesce((select coalesce(nullif(btrim(c.category), ''), '__none') = any(p_cat) from public.customers c where c.id = o.customer_id and c.org_id = p_org), false)
           when o.lead_id is not null then coalesce((select coalesce(nullif(btrim(l.category), ''), '__none') = any(p_cat) from public.leads l where l.id = o.lead_id and l.org_id = p_org), false)
           else '__none' = any(p_cat)
         end;
$$;

-- ---- Leads tab: (lead id, tile) for every tile a lead row belongs to ------------------------------------------------------------
-- p_lead_scope: 'all' | 'own' (rep / sales_rep / canvasser / setter: their own leads) | 'inside' (inside sales: own + p_inside_ids + inbound if p_inbound_perm).
-- p_inbound_all = the Leads page's "may see every inbound lead" answer (lib/pipeline-stage.ts canViewInboundList); without it an inbound
-- lead that is not theirs is not in the list. p_stage_tabs = this person has the stage tabs: a lead whose deals have all moved past LEAD is
-- not in the Leads tab (partitionPipeline). The window is [p_w0, p_w1) this week and [p_p0, p_p1) the same weekdays a week earlier.
create or replace function public.pipeline_lead_tiles(
  p_org uuid, p_user uuid, p_lead_scope text, p_inside_ids uuid[], p_inbound_perm boolean, p_inbound_all boolean,
  p_cat text[], p_stage_tabs boolean, p_deal_mode text,
  p_w0 timestamptz, p_w1 timestamptz, p_p0 timestamptz, p_p1 timestamptz)
returns table (id uuid, tile text)
language sql stable set search_path = public, pg_temp
as $$
  with gone as materialized (
    -- leads whose visible deals have ALL moved past the LEAD stage: they are not in the Leads tab (one row per lead; tested with a hashed
    -- sub-plan below, never joined, so the planner cannot pick a nested loop over the lead rows)
    select d.lead_id
      from public.pipeline_visible_deals(p_org, p_user, p_deal_mode, p_cat) d where p_stage_tabs and d.lead_id is not null
     group by d.lead_id having not bool_or(d.stage = 'lead')
  ),
  appt as materialized (
    select a.lead_id, min(a.created_at) as at from public.scheduled_appointments a
     where a.org_id = p_org and a.lead_id is not null and coalesce(a.status::text, '') <> 'cancelled' group by a.lead_id
  ),
  deal as materialized (
    select o.lead_id, min(o.created_at) as at from public.opportunities o where o.org_id = p_org and o.lead_id is not null group by o.lead_id
  ),
  rws as materialized (
    select l.id, l.created_at, l.status::text as status, appt.at as appt_at, deal.at as deal_at
      from public.pipeline_leads l
      left join appt on appt.lead_id = l.id
      left join deal on deal.lead_id = l.id
     where l.org_id = p_org
       and case p_lead_scope
             when 'inside' then (l.owner_user_id = p_user or l.id = any(coalesce(p_inside_ids, '{}'::uuid[])) or (p_inbound_perm and l.channel::text = 'inbound'))
             when 'own' then l.owner_user_id = p_user
             else true
           end
       and (p_cat is null or l.category = any(p_cat) or ('__none' = any(p_cat) and l.category is null))
       and (p_inbound_all or l.channel::text = 'outbound' or l.channel is null or l.owner_user_id = p_user)
       and (not p_stage_tabs or l.id not in (select g.lead_id from gone g))
  )
  select r.id, t.tile
    from rws r
    cross join lateral (values
      ('new_week',      r.created_at >= p_w0 and r.created_at < p_w1),
      ('new_prev',      r.created_at >= p_p0 and r.created_at < p_p1),
      ('not_contacted', r.status = 'new'),
      ('appt_week',     r.appt_at >= p_w0 and r.appt_at < p_w1),
      ('appt_prev',     r.appt_at >= p_p0 and r.appt_at < p_p1),
      ('deal_week',     r.deal_at >= p_w0 and r.deal_at < p_w1),
      ('deal_prev',     r.deal_at >= p_p0 and r.deal_at < p_p1)
    ) as t(tile, hit)
   where t.hit;
$$;

-- ---- Opportunities tab: (deal id, tile) ------------------------------------------------------------------------------------------
create or replace function public.pipeline_deal_tiles(
  p_org uuid, p_user uuid, p_deal_mode text, p_cat text[],
  p_w0 timestamptz, p_w1 timestamptz, p_p0 timestamptz, p_p1 timestamptz)
returns table (id uuid, tile text)
language sql stable set search_path = public, pg_temp
as $$
  select d.id, t.tile
    from public.pipeline_visible_deals(p_org, p_user, p_deal_mode, p_cat) d
    cross join lateral (values
      ('quotes_week', d.quote_sent_at >= p_w0 and d.quote_sent_at < p_w1),
      ('quotes_prev', d.quote_sent_at >= p_p0 and d.quote_sent_at < p_p1),
      ('waiting',     d.waiting and d.status not in ('won', 'lost')),
      ('won_week',    d.status = 'won' and d.won_at >= p_w0 and d.won_at < p_w1),
      ('won_prev',    d.status = 'won' and d.won_at >= p_p0 and d.won_at < p_p1),
      ('lost_week',   d.status = 'lost' and d.lost_at >= p_w0 and d.lost_at < p_w1),
      ('lost_prev',   d.status = 'lost' and d.lost_at >= p_p0 and d.lost_at < p_p1)
    ) as t(tile, hit)
   where t.hit;
$$;

-- ---- what the stats route calls: counts per tile (one aggregate query) and the rows behind one tile ------------------------------
create or replace function public.pipeline_lead_stats(
  p_org uuid, p_user uuid, p_lead_scope text, p_inside_ids uuid[], p_inbound_perm boolean, p_inbound_all boolean,
  p_cat text[], p_stage_tabs boolean, p_deal_mode text,
  p_w0 timestamptz, p_w1 timestamptz, p_p0 timestamptz, p_p1 timestamptz)
returns table (tile text, n bigint)
language sql stable set search_path = public, pg_temp
as $$
  select t.tile, count(*) from public.pipeline_lead_tiles(p_org, p_user, p_lead_scope, p_inside_ids, p_inbound_perm, p_inbound_all, p_cat, p_stage_tabs, p_deal_mode, p_w0, p_w1, p_p0, p_p1) t group by t.tile;
$$;

create or replace function public.pipeline_deal_stats(
  p_org uuid, p_user uuid, p_deal_mode text, p_cat text[], p_w0 timestamptz, p_w1 timestamptz, p_p0 timestamptz, p_p1 timestamptz)
returns table (tile text, n bigint)
language sql stable set search_path = public, pg_temp
as $$
  select t.tile, count(*) from public.pipeline_deal_tiles(p_org, p_user, p_deal_mode, p_cat, p_w0, p_w1, p_p0, p_p1) t group by t.tile;
$$;

create or replace function public.pipeline_deal_tile_ids(
  p_org uuid, p_user uuid, p_deal_mode text, p_cat text[], p_tile text, p_w0 timestamptz, p_w1 timestamptz, p_p0 timestamptz, p_p1 timestamptz)
returns setof uuid
language sql stable set search_path = public, pg_temp
as $$
  select t.id from public.pipeline_deal_tiles(p_org, p_user, p_deal_mode, p_cat, p_w0, p_w1, p_p0, p_p1) t where t.tile = p_tile order by t.id;
$$;

-- Service role only (every one takes an org / user id; REVOKE FROM PUBLIC alone leaves the API roles with default EXECUTE).
revoke all on function public.pipeline_lead_when_ids(uuid, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_visible_deals(uuid, uuid, text, text[]) from public, anon, authenticated;
revoke all on function public.pipeline_lead_tiles(uuid, uuid, text, uuid[], boolean, boolean, text[], boolean, text, timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_deal_tiles(uuid, uuid, text, text[], timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_lead_stats(uuid, uuid, text, uuid[], boolean, boolean, text[], boolean, text, timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_deal_stats(uuid, uuid, text, text[], timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_deal_tile_ids(uuid, uuid, text, text[], text, timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.pipeline_lead_when_ids(uuid, text, timestamptz, timestamptz) to service_role;
grant execute on function public.pipeline_visible_deals(uuid, uuid, text, text[]) to service_role;
grant execute on function public.pipeline_lead_tiles(uuid, uuid, text, uuid[], boolean, boolean, text[], boolean, text, timestamptz, timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.pipeline_deal_tiles(uuid, uuid, text, text[], timestamptz, timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.pipeline_lead_stats(uuid, uuid, text, uuid[], boolean, boolean, text[], boolean, text, timestamptz, timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.pipeline_deal_stats(uuid, uuid, text, text[], timestamptz, timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.pipeline_deal_tile_ids(uuid, uuid, text, text[], text, timestamptz, timestamptz, timestamptz, timestamptz) to service_role;

commit;
-- Rollback: drop function public.pipeline_deal_tile_ids(...), public.pipeline_deal_stats(...), public.pipeline_lead_stats(...), public.pipeline_deal_tiles(...), public.pipeline_lead_tiles(...), public.pipeline_visible_deals(...), public.pipeline_lead_when_ids(...);