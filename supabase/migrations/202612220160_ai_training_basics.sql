-- NOT APPLIED. Apply by hand in Supabase (owner present). The code works before it: feedback answers "not ready" (503) and
-- the platform training switch reads as ON (the default) and refuses to save until this exists.
--
-- Groundwork for The Gopher (ARX Capitol's own AI, later): capture how people judged each in-app AI draft, from today,
-- in the company's OWN audit trail. Nothing is trained, exported or sent anywhere by this.
--   1. ai_message_feedback (the existing chat thumbs table) now also takes feedback on an in-app AI draft, linked to the
--      draft's ai_audit_log row (audit_id): thumbs up/down, a short optional reason, and the outcome (used as is, used after
--      editing, not used). One row per person per draft (UNIQUE org_id, audit_id, user_id) so a double tap changes nothing.
--   2. ai_training_consent: per company, whether ARX Capitol may ever use that company's AI activity to improve The Gopher.
--      Missing row = allowed (owner decision 2026-12-22: every company is opted in). Set ONLY by platform staff on
--      /support -> Plans through set_ai_training(), which logs the change in plan_entitlement_log (feature 'aiTraining') in
--      the same transaction. Companies cannot read or write it (service role only, no policies).
--
-- Additive except three NOT NULLs relaxed on ai_message_feedback (draft rows have no conversation / message index, and an
-- outcome-only row has no rating). Every existing row already satisfies the new CHECKs.
--
-- Rollback:
--   drop function public.set_ai_training(uuid, uuid, boolean); drop table public.ai_training_consent;
--   delete from public.ai_message_feedback where audit_id is not null;
--   alter table public.ai_message_feedback drop constraint ai_message_feedback_audit_user_key,
--     drop constraint ai_message_feedback_subject_chk, drop constraint ai_message_feedback_signal_chk,
--     drop constraint ai_message_feedback_reason_chk, drop constraint ai_message_feedback_outcome_chk,
--     drop column audit_id, drop column reason, drop column outcome, drop column updated_at,
--     alter column conversation_id set not null, alter column message_index set not null, alter column rating set not null;
--   (plan_entitlement_log rows with feature 'aiTraining' are history; leave them.)

-- 1. Draft feedback on the existing feedback table ----------------------------------------------------------------------
ALTER TABLE public.ai_message_feedback
  ALTER COLUMN conversation_id DROP NOT NULL,
  ALTER COLUMN message_index DROP NOT NULL,
  ALTER COLUMN rating DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS audit_id bigint REFERENCES public.ai_audit_log(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS reason text,
  ADD COLUMN IF NOT EXISTS outcome text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_message_feedback_audit_user_key') THEN
    ALTER TABLE public.ai_message_feedback ADD CONSTRAINT ai_message_feedback_audit_user_key UNIQUE (org_id, audit_id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_message_feedback_subject_chk') THEN
    ALTER TABLE public.ai_message_feedback ADD CONSTRAINT ai_message_feedback_subject_chk
      CHECK (conversation_id IS NOT NULL OR audit_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_message_feedback_signal_chk') THEN
    ALTER TABLE public.ai_message_feedback ADD CONSTRAINT ai_message_feedback_signal_chk
      CHECK (rating IS NOT NULL OR outcome IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_message_feedback_reason_chk') THEN
    ALTER TABLE public.ai_message_feedback ADD CONSTRAINT ai_message_feedback_reason_chk
      CHECK (reason IS NULL OR char_length(reason) <= 200);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_message_feedback_outcome_chk') THEN
    ALTER TABLE public.ai_message_feedback ADD CONSTRAINT ai_message_feedback_outcome_chk
      CHECK (outcome IS NULL OR outcome IN ('used', 'used_edited', 'not_used'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS ai_message_feedback_org_audit_idx ON public.ai_message_feedback (org_id, audit_id) WHERE audit_id IS NOT NULL;

-- 2. Training consent, platform-set ---------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_training_consent (
  org_id         uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  allowed        boolean NOT NULL,
  staff_user_id  uuid NOT NULL,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_training_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_training_consent FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_training_consent TO service_role;
COMMENT ON TABLE public.ai_training_consent IS
  'Per company: may ARX Capitol use its AI activity to improve The Gopher. Missing row = allowed. Written only by set_ai_training() (platform staff, /support). Service role only.';

CREATE OR REPLACE FUNCTION public.set_ai_training(p_org uuid, p_staff uuid, p_allowed boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_was boolean;
BEGIN
  IF p_org IS NULL OR p_staff IS NULL OR p_allowed IS NULL THEN
    RAISE EXCEPTION 'company, staff and allowed are required' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.orgs WHERE id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such company' USING ERRCODE = 'P0002';
  END IF;
  SELECT allowed INTO v_was FROM public.ai_training_consent WHERE org_id = p_org;
  v_was := COALESCE(v_was, true);
  INSERT INTO public.ai_training_consent (org_id, allowed, staff_user_id, changed_at)
  VALUES (p_org, p_allowed, p_staff, now())
  ON CONFLICT (org_id) DO UPDATE SET allowed = EXCLUDED.allowed, staff_user_id = EXCLUDED.staff_user_id, changed_at = now();
  INSERT INTO public.plan_entitlement_log (org_id, staff_user_id, feature, was_entitled, entitled, source)
  VALUES (p_org, p_staff, 'aiTraining', v_was, p_allowed, 'support');
  RETURN p_allowed;
END;
$$;
REVOKE ALL ON FUNCTION public.set_ai_training(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_ai_training(uuid, uuid, boolean) TO service_role;
