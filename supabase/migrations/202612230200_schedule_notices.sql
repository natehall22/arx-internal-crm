-- Schedule change notices (2026-12-22, owner: a drag never texts or emails; app pushes are batched; subs are told by "Send schedule").
-- NOT APPLIED. Additive (two new tables, service role only). Renumbered from 202612220700 (that number is taken by
-- 202612220700_rpt_sales_change_orders.sql on another branch). The code works without these tables: calendar invites email the
-- crew and the crew lead alert goes at once, exactly as before, and admins see "Schedule notices need a database update".
-- APPLY BEFORE OR WITH the deploy.
-- Rollback: drop table if exists public.schedule_calendar_pending; drop table if exists public.schedule_notices; drop table if exists public.schedule_sends;

begin;

-- What each crew was last told about a work order, while something newer is waiting. One row per channel.
create table if not exists public.schedule_notices (
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  sub_id uuid not null references public.sub_contractors(id) on delete cascade,
  channel text not null check (channel in ('push', 'send')),
  org_id uuid not null references public.orgs(id),
  -- null = no person made the change (a crew's phone roll, the nightly auto-roll).
  actor_id uuid null references public.users(id),
  told_day date null,
  told_days numeric null,
  told_token text null,
  updated_at timestamptz not null default now(),
  primary key (org_id, work_order_id, sub_id, channel)
);
create index if not exists schedule_notices_org on public.schedule_notices (org_id, channel);

-- Audit: one row per send.
create table if not exists public.schedule_sends (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id),
  kind text not null check (kind in ('push', 'daily', 'email', 'text')),
  recipient_user_id uuid null references public.users(id),
  sub_id uuid null references public.sub_contractors(id) on delete set null,
  sent_to text null,
  summary text not null,
  sent_by uuid null references public.users(id),
  on_date date not null,
  sent_at timestamptz not null default now()
);
create index if not exists schedule_sends_org on public.schedule_sends (org_id, sent_at desc);
-- The daily overview goes once per person per day.
create unique index if not exists schedule_sends_daily_once on public.schedule_sends (org_id, recipient_user_id, on_date) where kind = 'daily';

-- A trade's calendar change waiting for quiet (2026-12-23): what the crew's calendar shows now, applied after the company delay.
create table if not exists public.schedule_calendar_pending (
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  org_id uuid not null references public.orgs(id),
  -- What the calendar event shows: { day, days, sub, time, token } (all null = no event yet).
  shown jsonb not null,
  -- Whose calendar connection to fall back on when the company has no nominated account.
  by_user_id uuid null references public.users(id),
  updated_at timestamptz not null default now(),
  primary key (org_id, work_order_id)
);
alter table public.schedule_calendar_pending enable row level security;
revoke all on public.schedule_calendar_pending from anon, authenticated;

alter table public.schedule_notices enable row level security;
alter table public.schedule_sends enable row level security;
revoke all on public.schedule_notices from anon, authenticated;
revoke all on public.schedule_sends from anon, authenticated;

commit;
