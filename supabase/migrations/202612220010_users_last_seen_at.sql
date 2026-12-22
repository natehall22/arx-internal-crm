-- Team status (2026-12-22, Nathan): "Online now" / "Active 12 min ago" / "Last seen <day time>".
-- The heartbeat (POST /api/me/heartbeat) writes this at most once a minute per person, only while a CRM page is visible.
-- Nullable and additive: the code reads it only when present and falls back to the clock / appointment / door signals
-- (lib/team-status-server.ts). No GPS, no history: one timestamp per person.
-- NOT applied by the builder: apply with Nathan present.
alter table public.users add column if not exists last_seen_at timestamptz null;

comment on column public.users.last_seen_at is 'Last heartbeat from an open CRM page (at most once a minute). Team status only.';

-- A heartbeat is not an edit of the person: keep users.updated_at for real changes. The existing updated_at trigger
-- (001_initial_schema.sql, update_updated_at_column) is re-created with a WHEN that skips an update changing only
-- last_seen_at. Every other change still stamps updated_at exactly as before. The other user triggers fire only on their
-- own columns (active, manager_user_id) or are guards that let a service-role write through unchanged.
drop trigger if exists update_users_updated_at on public.users;
create trigger update_users_updated_at
  before update on public.users
  for each row
  when ((to_jsonb(old) - 'last_seen_at' - 'updated_at') is distinct from (to_jsonb(new) - 'last_seen_at' - 'updated_at'))
  execute function update_updated_at_column();
