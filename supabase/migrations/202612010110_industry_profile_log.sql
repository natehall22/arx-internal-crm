-- Industry profile changes are made by the platform (ARX Capitol staff on /support -> Plans), not by the company.
-- This is the append-only record of each change: who, when, which company, from -> to.
--
-- Why a new table: plan_entitlement_log holds boolean was/now columns for one module, and support_access_log's event list
-- is a CHECK of session events; neither can say "from profile X to profile Y" without bending its meaning.
--
-- Additive only (one new table, nothing existing is touched). Safe to apply before or after the code: the code writes the
-- log FIRST and refuses to change a profile if the log cannot be written, so before this migration the switch on /support
-- answers "could not log" and changes nothing. NOT applied by the builder.
-- Rollback: remove the table (its trigger goes with it), then the function.
-- No cascading keys on purpose: an audit trail must outlive the people and companies in it.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.industry_profile_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id          uuid NOT NULL,
  staff_user_id   uuid NOT NULL,
  from_profile    text NOT NULL,   -- the stored profile id (an unknown stored id is kept as written; no profile stored = 'roofing')
  to_profile      text NOT NULL,
  reset_features  boolean NOT NULL DEFAULT false,  -- "use this profile's switches" was ticked
  outcome         text NOT NULL CHECK (outcome IN ('applying', 'applied', 'failed')),
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- the error text on 'failed'
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS industry_profile_log_org_idx ON public.industry_profile_log (org_id, at DESC);
ALTER TABLE public.industry_profile_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.industry_profile_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.industry_profile_log TO service_role;
COMMENT ON TABLE public.industry_profile_log IS
  'Append-only record of industry profile changes made on /support. Service role only, no policies.';

CREATE OR REPLACE FUNCTION public.industry_profile_log_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'industry_profile_log is append-only' USING ERRCODE = '42501';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_industry_profile_log_append_only' AND tgrelid = 'public.industry_profile_log'::regclass) THEN
    CREATE TRIGGER trg_industry_profile_log_append_only
      BEFORE UPDATE OR DELETE ON public.industry_profile_log
      FOR EACH ROW EXECUTE FUNCTION public.industry_profile_log_append_only();
  END IF;
END
$$;

COMMIT;
