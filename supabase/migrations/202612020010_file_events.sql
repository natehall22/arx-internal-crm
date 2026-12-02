-- Customer File usage log: which sections people open and which quick actions they use, to decide what belongs on the page.
-- Additive (a new table); the app ignores a missing table. No customer, deal or job id and no free text is ever stored:
-- only the company, the person, the kind of event and a fixed key (a section name or a quick-action name).
CREATE TABLE IF NOT EXISTS public.file_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event IN ('section_open', 'section_close', 'quick_action')),
  key text NOT NULL CHECK (key IN ('overview', 'sales', 'job', 'money', 'files', 'log_call', 'add_note', 'send_quote', 'remind', 'send_form', 'edit_phone', 'edit_email')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS file_events_org_created_idx ON public.file_events (org_id, created_at DESC);
ALTER TABLE public.file_events ENABLE ROW LEVEL SECURITY;
-- No policies and no grants for members: written and read with the service role only.
REVOKE ALL ON public.file_events FROM anon, authenticated;
