-- Task times (2026-12-19, Precision Maintenance owner request: Evan's bookkeeper schedules tasks for him at a time).
-- "Tasks" in the UI are reminders (lib/reminders.ts). A task may carry an OPTIONAL start time and length; no time = an
-- unscheduled task that behaves exactly as before (Today when due, the morning bell, Everyone's list).
--
--  due_time          local wall-clock time on due_on, read in the company's time zone (orgs.timezone). NULL = any time that day.
--  duration_minutes  how long it takes (5..1440). Only with a time.
--  calendar_event_id / calendar_event_user_id
--                    the event written to the ASSIGNEE's connected Google / Outlook calendar for a timed open task, and whose
--                    calendar holds it (so a done / reassigned / changed task updates or removes the right event).
--
-- Additive and nullable: every existing row stays an unscheduled task. The table stays service-role only (RLS on, no policies).
--
-- Deploy order: either. Every reader falls back without these columns (no time UI, no calendar sync, untimed behaviour);
-- saving a time before this is applied is a plain 409.
--
-- Rollback: ALTER TABLE public.reminders DROP CONSTRAINT IF EXISTS reminders_duration_range,
--   DROP CONSTRAINT IF EXISTS reminders_duration_needs_time, DROP COLUMN IF EXISTS calendar_event_user_id,
--   DROP COLUMN IF EXISTS calendar_event_id, DROP COLUMN IF EXISTS duration_minutes, DROP COLUMN IF EXISTS due_time;

ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS due_time time;
ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS duration_minutes integer;
ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS calendar_event_id text;
ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS calendar_event_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT;

COMMENT ON COLUMN public.reminders.due_time IS 'Optional start, wall-clock time on due_on in the company time zone. NULL = any time that day (unscheduled).';
COMMENT ON COLUMN public.reminders.duration_minutes IS 'Optional length in minutes (5..1440); only with due_time.';
COMMENT ON COLUMN public.reminders.calendar_event_id IS 'Event id on calendar_event_user_id''s connected Google / Outlook calendar (lib/reminder-calendar.ts).';
COMMENT ON COLUMN public.reminders.calendar_event_user_id IS 'Whose calendar holds calendar_event_id (the assignee when it was written).';

-- New columns are all NULL, so these checks validate instantly.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminders_duration_range') THEN
    ALTER TABLE public.reminders ADD CONSTRAINT reminders_duration_range
      CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 1440);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminders_duration_needs_time') THEN
    ALTER TABLE public.reminders ADD CONSTRAINT reminders_duration_needs_time
      CHECK (duration_minutes IS NULL OR due_time IS NOT NULL);
  END IF;
END $$;
