-- ONE database definition of "which deals does this person see in the pipeline lists", with managers seeing their team.
-- Additive (two new functions, nothing altered). Service role only. The app tolerates this being unapplied (logs a warning and
-- keeps today's behaviour: reps / closers owner-setter-lead-closer, managers everything).
--
-- Team = the person plus everyone under them through users.manager_user_id, walked recursively inside ONE company, with a depth cap (12) that ends
-- any reporting loop (UNION also de-duplicates rows). Inactive people stay in the set: their deals stay with their manager.
-- A deal is in scope when its owner / setter / assigned user, its lead's closer, or an appointment's closer is in the set — the same
-- test as arx_private.opp_mine (migration 202610290080), widened from one person to the set.
begin;

create or replace function arx_private.user_team_ids(p_org uuid, p_user uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with recursive team(id, depth) as (
    select u.id, 0 from public.users u where u.id = p_user and u.org_id = p_org
    union
    select c.id, t.depth + 1
      from public.users c
      join team t on c.manager_user_id = t.id
     where c.org_id = p_org and t.depth < 12
  )
  select distinct id from team;
$$;

-- p_team false = just the person (reps / closers). p_ids, when given, narrows the answer to those deals (a single-deal check).
create or replace function public.deal_scope_ids(p_org uuid, p_user uuid, p_team boolean default false, p_ids uuid[] default null)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (
    select case when p_team then (select array_agg(t) from arx_private.user_team_ids(p_org, p_user) t) else array[p_user] end as ids
  )
  select o.id
    from public.opportunities o, me
   where o.org_id = p_org
     and (p_ids is null or o.id = any(p_ids))
     and (
          o.owner_user_id = any(me.ids) or o.setter_user_id = any(me.ids) or o.assigned_user_id = any(me.ids)
       or exists (select 1 from public.leads l where l.id = o.lead_id and l.org_id = p_org and l.closer_user_id = any(me.ids))
       or exists (select 1 from public.scheduled_appointments a where a.opportunity_id = o.id and a.closer_user_id = any(me.ids))
     )
   order by o.id;
$$;

revoke all on function arx_private.user_team_ids(uuid, uuid) from public, anon, authenticated;
revoke all on function public.deal_scope_ids(uuid, uuid, boolean, uuid[]) from public, anon, authenticated;
grant execute on function public.deal_scope_ids(uuid, uuid, boolean, uuid[]) to service_role;

commit;
-- Rollback: drop function public.deal_scope_ids(uuid, uuid, boolean, uuid[]); drop function arx_private.user_team_ids(uuid, uuid);
