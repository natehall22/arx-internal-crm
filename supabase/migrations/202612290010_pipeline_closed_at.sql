-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it.
--
-- "Lost this week" and "Won this week" on the Opportunities tiles date a deal by its inspection answer. Since 2026-12-28 a close visit has its
-- own answer and never touches the inspection's, so a deal lost at a close visit lands in the week of its inspection. This dates a deal by
-- the moment it was closed (`opportunities.closed_at`, stamped by the database), and by the inspection answer where no such date exists.
-- A won deal is still dated by its signed agreement first.
--
-- What changes for past weeks: deals that have a closed_at different from their inspection answer move to the week they were really closed.
-- Needs 202612170100 (the column). Replaces one function: the text is 202612240090's with only those two dates changed, so it carries that
-- change too. Reads only; writes no row.
-- Rollback: run 202612240090_stage_saved_quote.sql again (or the function in 202612040030 where 202612240090 was never applied).

begin;

create or replace function public.pipeline_visible_deals(p_org uuid, p_user uuid, p_deal_mode text, p_cat text[])
returns table (id uuid, lead_id uuid, status text, stage text, quote_sent_at timestamptz, waiting boolean, won_at timestamptz, lost_at timestamptz)
language sql stable set search_path = public, pg_temp
as $$
  select o.id, o.lead_id, o.status::text,
         case when o.status::text = 'won' then 'customer' when case when o.status::text = 'lost' then q.sent_at is not null else coalesce(q.quoted, false) end then 'opportunity' else 'lead' end,
         q.sent_at,
         coalesce(q.waiting, false),
         case when o.status::text = 'won' then coalesce(w.signed_at, o.closed_at, o.inspection_outcome_at) end,
         case when o.status::text = 'lost' then coalesce(o.closed_at, o.inspection_outcome_at) end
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
