-- Rep training progress (the 2-week new-rep training site): which days a rep finished, their checklist ticks and the quizzes
-- they passed, saved in the CRM so it follows them from phone to laptop. One row per person per company.
--
-- Written ONLY by PUT /api/me/training-progress (lib/training-progress-db.ts, service client, the caller's own row) and read by
-- that route's GET and by Sisu (own card; managers' Trainees list via the dashboard member scope). No money, no bonuses.
--
-- Additive only (one new table). Safe before or after the code: before this file the GET answers empty defaults, the PUT
-- answers 503 and Sisu hides the training card. NOT applied by the builder.
-- Rollback: drop table public.rep_training_progress; drop function arx_private.rep_training_progress_same_org().

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.rep_training_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  -- Completed day numbers 1..10 (validated in the route; the CHECK is the backstop).
  days integer[] NOT NULL DEFAULT '{}' CHECK (days <@ ARRAY[1,2,3,4,5,6,7,8,9,10]),
  -- {"3":[true,false,...]}: per day, the checklist ticks in order.
  checks jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(checks) = 'object'),
  -- {"3":true}: quizzes passed.
  quiz jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(quiz) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The save's version stamp: PUT sends back the updated_at it last saw and is refused (409) when it no longer matches.
  -- Millisecond precision so the value the API returns (JS ISO) compares exactly; the writer always sets it itself.
  updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT rep_training_progress_once UNIQUE (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS rep_training_progress_user_idx ON public.rep_training_progress (user_id);
ALTER TABLE public.rep_training_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rep_training_progress FROM anon, authenticated;
COMMENT ON TABLE public.rep_training_progress IS
  'New-rep training progress (days done, checklist ticks, quizzes passed), one row per person per company. Written only by PUT /api/me/training-progress. Service role only, no policies.';

-- A row's person must be in the row's company (the service client skips RLS; the route writes the caller's own org too).
CREATE OR REPLACE FUNCTION arx_private.rep_training_progress_same_org() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'rep_training_progress: person is not in this company' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION arx_private.rep_training_progress_same_org() FROM PUBLIC;
DROP TRIGGER IF EXISTS rep_training_progress_same_org ON public.rep_training_progress;
CREATE TRIGGER rep_training_progress_same_org BEFORE INSERT OR UPDATE OF org_id, user_id ON public.rep_training_progress
  FOR EACH ROW EXECUTE FUNCTION arx_private.rep_training_progress_same_org();

COMMIT;
