-- Insurance claims: a next step + due date per claim, the claim's money follows its stages, a mortgage-company check status,
-- the adjuster meeting date, the depreciation package, and an append-only STAGE LOG (so reports can say how long a claim sat in each stage).
-- Feature: `insurance` (Settings -> Features). Roofing/ARX data is not changed: the existing production_jobs / opportunities insurance
-- columns are untouched; everything here is NEW and NULLABLE and nothing reads it until the code ships.
--
-- APPLY ORDER: this file first (the code tolerates a missing table and shows "not set up yet"), then 202612010131 (report views, needs this),
-- then 202612010132 (customer message kinds; it REPLACES a CHECK constraint, so it needs a person's click in Supabase).
-- Both the code and this migration may go in either order: every read tolerates the tables being absent.
--
-- 1. job_insurance_claims  one row per job that has claim details beyond the stage (service role only: RLS on, no member policies)
-- 2. job_insurance_stage_log  append-only: one row each time production_jobs.insurance_stage changes (written by a trigger, so EVERY writer is covered)
-- 3. job_claim_invoices  which job invoice was made for which claim step (acv / deductible / supplement / final), at most one live per step
-- 4. trigger production_jobs_insurance_stage_log  (fires ONLY when insurance_stage changes; never blocks a job save)
-- 5. seed: one 'seed' log row per existing insurance job with a stage, dated now (history before this is not known; reports say "since tracking began")
--
-- Rollback (nothing else depends on these): DROP TRIGGER production_jobs_insurance_stage_log ON public.production_jobs;
--   DROP FUNCTION public.log_insurance_stage_change(); DROP TABLE public.job_claim_invoices, public.job_insurance_stage_log, public.job_insurance_claims;

BEGIN;

CREATE TABLE IF NOT EXISTS public.job_insurance_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.production_jobs(id) ON DELETE CASCADE,
  -- Next step typed by a person for the CURRENT stage. A stage change retires it (the stage default takes over); see lib/insurance-claims/rules.ts.
  next_step text NULL CHECK (next_step IS NULL OR char_length(next_step) <= 200),
  next_due_on date NULL,
  next_step_set_on date NULL,
  next_step_set_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  deductible_cents bigint NULL CHECK (deductible_cents IS NULL OR deductible_cents >= 0),
  supplement_requested_cents bigint NULL CHECK (supplement_requested_cents IS NULL OR supplement_requested_cents >= 0),
  adjuster_email text NULL CHECK (adjuster_email IS NULL OR char_length(adjuster_email) <= 254),
  -- Mortgage-company co-payable ACV check that needs the lender's endorsement.
  mortgage_company text NULL CHECK (mortgage_company IS NULL OR char_length(mortgage_company) <= 120),
  mortgage_check_status text NULL CHECK (mortgage_check_status IS NULL OR mortgage_check_status IN ('received', 'sent_for_endorsement', 'endorsed', 'deposited')),
  mortgage_check_updated_at timestamptz NULL,
  -- Adjuster meeting: a date on the claim + a calendar event, NOT a scheduled_appointments row (those are counted as sales appointments).
  adjuster_meeting_at timestamptz NULL,
  adjuster_meeting_minutes integer NULL CHECK (adjuster_meeting_minutes IS NULL OR adjuster_meeting_minutes BETWEEN 15 AND 480),
  adjuster_meeting_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  adjuster_meeting_event_id text NULL,
  adjuster_meeting_sync_error text NULL,
  -- Depreciation package (certificate + final invoice + photos), sent only by an explicit click.
  package_sending_at timestamptz NULL,
  package_sent_at timestamptz NULL,
  package_sent_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  package_sent_to text NULL,
  package_followup_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id)
);
CREATE INDEX IF NOT EXISTS job_insurance_claims_org_idx ON public.job_insurance_claims (org_id);

CREATE TABLE IF NOT EXISTS public.job_insurance_stage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.production_jobs(id) ON DELETE CASCADE,
  from_stage text NULL,
  to_stage text NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'trigger' CHECK (source IN ('trigger', 'seed'))
);
CREATE INDEX IF NOT EXISTS job_insurance_stage_log_job_idx ON public.job_insurance_stage_log (org_id, job_id, entered_at DESC);

CREATE TABLE IF NOT EXISTS public.job_claim_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.production_jobs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('acv', 'deductible', 'supplement', 'final')),
  invoice_id uuid NULL REFERENCES public.job_invoices(id) ON DELETE SET NULL,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The insert IS the claim: a second tap hits this and gets "already made".
  UNIQUE (job_id, kind)
);

ALTER TABLE public.job_insurance_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_insurance_stage_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_claim_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_insurance_claims, public.job_insurance_stage_log, public.job_claim_invoices FROM anon, authenticated;

-- Append-only: a log row is never edited (a delete only happens when its job is deleted).
CREATE OR REPLACE FUNCTION public.job_insurance_stage_log_no_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'job_insurance_stage_log is append-only';
END;
$$;
DROP TRIGGER IF EXISTS job_insurance_stage_log_no_update ON public.job_insurance_stage_log;
CREATE TRIGGER job_insurance_stage_log_no_update BEFORE UPDATE ON public.job_insurance_stage_log
  FOR EACH ROW EXECUTE FUNCTION public.job_insurance_stage_log_no_update();

-- Whoever changes a job's insurance_stage (the job page, the API, the signing route, a data fix), the change is logged.
-- A failure here must NEVER block saving the job: the history write is best effort.
CREATE OR REPLACE FUNCTION public.log_insurance_stage_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.insurance_stage IS NOT DISTINCT FROM OLD.insurance_stage THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.insurance_stage IS NULL THEN
    RETURN NEW;
  END IF;
  BEGIN
    INSERT INTO public.job_insurance_stage_log (org_id, job_id, from_stage, to_stage, source)
    VALUES (NEW.org_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.insurance_stage ELSE NULL END, NEW.insurance_stage, 'trigger');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'insurance stage log not written for job %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS production_jobs_insurance_stage_log ON public.production_jobs;
CREATE TRIGGER production_jobs_insurance_stage_log AFTER INSERT OR UPDATE OF insurance_stage ON public.production_jobs
  FOR EACH ROW EXECUTE FUNCTION public.log_insurance_stage_change();

-- Existing claims: one row dated now. Their earlier history is not known, so reports start counting days from here.
INSERT INTO public.job_insurance_stage_log (org_id, job_id, from_stage, to_stage, entered_at, source)
SELECT j.org_id, j.id, NULL, j.insurance_stage, now(), 'seed'
FROM public.production_jobs j
WHERE j.insurance_stage IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.job_insurance_stage_log l WHERE l.job_id = j.id);

COMMIT;
