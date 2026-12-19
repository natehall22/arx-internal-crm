-- Task (reminder) edit history (2026-12-19): who changed a task's text, day, time / length or assignee, and from what to what.
-- Same `changes` shape as every change log (lib/change-log.ts: [{ field, label, old, new }]). Written ONLY by lib/reminders.ts
-- `updateReminder` with the service client. Service role only (RLS on, no policies, no grants), like `reminders` itself.
-- Additive. Deploy order: either — before it is applied, an edit still saves and the change goes to the server log by field name.
-- Rollback: DROP TABLE public.reminder_changes;
CREATE TABLE IF NOT EXISTS public.reminder_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  reminder_id uuid NOT NULL REFERENCES public.reminders(id) ON DELETE CASCADE,
  changed_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminder_changes_by_reminder ON public.reminder_changes (reminder_id, created_at);
ALTER TABLE public.reminder_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reminder_changes FROM anon, authenticated;
