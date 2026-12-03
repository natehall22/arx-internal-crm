-- Booked checkups on the calendar (Nathan, 2026-12-04). Additive / nullable only; nothing existing changes.
--
-- A booked checkup is still a job_checkups row (status 'booked', booked_for = the day) — NEVER a scheduled_appointments
-- row. These columns hold the time window, who does the visit, and the Google / Outlook event it was put on, so
-- reschedule updates the SAME event and cancel deletes it (lib/checkups.ts `scheduleCheckup`, the one writer).
--
--   booked_start / booked_end   local wall-clock time window in the company's time zone (orgs.timezone)
--   booked_user_id              the inspector (default: the checkup's assignee)
--   calendar_event_id           the provider's event id
--   calendar_id                 which calendar it sits on
--   calendar_owner_user_id      whose connected calendar (NULL = the company install-scheduling account)
--   calendar_guest_invited      customer was invited as a guest (default: never)
--   calendar_error              why it is NOT on the calendar (shown as "Not on calendar"); NULL = fine
--   calendar_lease_at           short claim so a double tap makes ONE event
--
-- Deploy: apply BEFORE or AFTER the code. Without it the booking date still saves and the screen says the calendar
-- is not set up yet (no event is made, so nothing can be duplicated).
-- Rollback: ALTER TABLE public.job_checkups DROP COLUMN ... (each column above).

BEGIN;

ALTER TABLE public.job_checkups
  ADD COLUMN IF NOT EXISTS booked_start time NULL,
  ADD COLUMN IF NOT EXISTS booked_end time NULL,
  ADD COLUMN IF NOT EXISTS booked_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS calendar_event_id text NULL,
  ADD COLUMN IF NOT EXISTS calendar_id text NULL,
  ADD COLUMN IF NOT EXISTS calendar_owner_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS calendar_guest_invited boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS calendar_error text NULL CHECK (calendar_error IS NULL OR char_length(calendar_error) <= 300),
  ADD COLUMN IF NOT EXISTS calendar_lease_at timestamptz NULL;

COMMIT;
