-- A deal with a saved quote, presented or not, is an Opportunity (Nathan, 2026-12-24). The lists already say so (lib/pipeline-stage.ts dealIsQuoted);
-- this gives the Leads / Opportunities tickers the same stage. Only `stage` changes: a declined-only quote no longer counts, a lost deal keeps
-- the rule it was filed under, and "quotes sent" and "waiting" still count sent quotes only. Replaces one function (same signature, grants kept).
-- Reads only; writes no row. Apply after 202612040030, before or after the code: until then a tile can count a lead whose row has moved to Opportunities.

begin;

create or replace function public.pipeline_visible_deals(p_org uuid, p_user uuid, p_deal_mode text, p_cat text[])
returns table (id uuid, lead_id uuid, status text, stage text, quote_sent_at timestamptz, waiting boolean, won_at timestamptz, lost_at timestamptz)
language sql stable set search_path = public, pg_temp
as $$
  select o.id, o.lead_id, o.status::text,
         case when o.status::text = 'won' then 'customer' when case when o.status::text = 'lost' then q.sent_at is not null else coalesce(q.quoted, false) end then 'opportunity' else 'lead' end,
         q.sent_at,
         coalesce(q.waiting, false),
         case when o.status::text = 'won' then coalesce(w.signed_at, o.inspection_outcome_at) end,
         case when o.status::text = 'lost' then o.inspection_outcome_at end
    from public.opportunities o
    left join lateral (
      select min(coalesce(p.sent_at, p.pdf_generated_at, p.created_at)) filter (where p.status::text in ('sent', 'viewed', 'accepted', 'declined', 'expired')) as sent_at,
             bool_or(p.status::text = 'sent') as waiting,
             bool_or(p.status::text <> 'declined') as quoted
        from public.proposals p
       where p.org_id = o.org_id and p.opportunity_id = o.id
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

revoke all on function public.pipeline_visible_deals(uuid, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.pipeline_visible_deals(uuid, uuid, text, text[]) to service_role;

commit;
-- Rollback: run the create or replace of public.pipeline_visible_deals from 202612040030_pipeline_tickers.sql again.
