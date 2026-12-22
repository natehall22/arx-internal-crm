-- Team status (2026-12-22, Nathan): "Online now" / "Active 12 min ago" / "Last seen <day time>".
-- The heartbeat (POST /api/me/heartbeat) writes this at most once a minute per person, only while a CRM page is visible.
-- Nullable and additive: the code reads it only when present and falls back to the clock / appointment / door signals
-- (lib/team-status-server.ts). No GPS, no history: one timestamp per person.
-- NOT applied by the builder: apply with Nathan present.
alter table public.users add column if not exists last_seen_at timestamptz null;

comment on column public.users.last_seen_at is 'Last heartbeat from an open CRM page (at most once a minute). Team status only.';

-- Note: a heartbeat also bumps users.updated_at through the existing trigger. Accepted (nothing reads it); the trigger is left unchanged.
