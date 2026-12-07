-- orgs.settings.mail (2026-12-07): how a company's email is sent. Additive; NOTHING changes until the data fix below is applied.
--   { "via": "resend", "from_domain": "<the company's own domain, verified in Resend>" }
-- Read only by lib/company-mail.ts (readCompanyMailSetting). Unset = today's behavior: the original company on the shared SMTP
-- login, every other company on Resend from no-reply@<COMPANY_MAIL_FROM_DOMAIN>.
--
-- This file:
--   1. A guard trigger: only the server (service role / SQL session) may add, change or remove settings.mail. Defense in depth:
--      live orgs has no UPDATE policy for app roles today, and the app gate is mergeOrgSettings (refuses the key at any path).
--      The trigger keeps it server-only if an UPDATE policy is ever added.
--   2. A reversible data fix (release_backups) that sets or clears it for ONE company:
--        Look:  SELECT * FROM release_backups.company_mail_setting('<org id>', 'preview', 'resend', '<domain>');
--        Apply: SELECT * FROM release_backups.company_mail_setting('<org id>', 'apply',   'resend', '<domain>');
--        Undo:  SELECT * FROM release_backups.undo_company_mail_setting('<org id>');   -- that company's newest run: the way back
--      For the original company (only AFTER arxroofing.com shows Verified in Resend and RESEND_API_KEY may send for it):
--        SELECT * FROM release_backups.company_mail_setting('9089d4ad-f46c-405b-9798-6751d45a7051', 'apply', 'resend', 'arxroofing.com');
--      Undo restores the previous value only where settings.mail still equals what was applied, and only for the org named.
--      Refused: the original company with via 'resend' and no domain (its From would become no-reply); a from_domain that
--      another company already holds.
--
-- DEPLOY ORDER: apply before deploying the code; the guard trigger is what stops other companies writing settings.mail at the
-- database (mergeOrgSettings stops it in the app).

-- 1. Guard ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION guard_orgs_settings_mail()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_role TEXT := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''),
                          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
                          '');
BEGIN
  IF v_role IN ('service_role', '') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.settings ? 'mail' THEN
      RAISE EXCEPTION 'settings.mail can only be set by the server' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.settings -> 'mail') IS DISTINCT FROM (OLD.settings -> 'mail') THEN
    RAISE EXCEPTION 'settings.mail can only be changed by the server' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_orgs_settings_mail ON orgs;
CREATE TRIGGER trg_guard_orgs_settings_mail
  BEFORE INSERT OR UPDATE ON orgs
  FOR EACH ROW EXECUTE FUNCTION guard_orgs_settings_mail();

-- 2. Data fix ------------------------------------------------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.company_mail_setting_rows (
  run_id       uuid        NOT NULL,
  org_id       uuid        NOT NULL,
  prev_mail    jsonb       NULL,
  applied_mail jsonb       NULL,
  applied_at   timestamptz NOT NULL DEFAULT now(),
  undone_at    timestamptz NULL,
  PRIMARY KEY (run_id, org_id)
);

-- p_via 'resend' sets { via, from_domain }; p_via NULL removes the key (back to unset). 'preview' (default) reads only.
CREATE OR REPLACE FUNCTION release_backups.company_mail_setting(p_org uuid, p_mode text DEFAULT 'preview', p_via text DEFAULT 'resend', p_from_domain text DEFAULT NULL)
RETURNS TABLE (mode text, org_id uuid, org_name text, org_email text, original_brand boolean, prev_mail jsonb, new_mail jsonb, run_id uuid)
LANGUAGE plpgsql AS $$
DECLARE
  v_run    uuid := gen_random_uuid();
  v_domain text := NULLIF(lower(btrim(coalesce(p_from_domain, ''), ' @')), '');
  v_new    jsonb;
  v_prev   jsonb;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF p_via IS NOT NULL AND p_via <> 'resend' THEN RAISE EXCEPTION 'via must be resend or NULL (remove)'; END IF;
  IF v_domain IS NOT NULL AND v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$' THEN
    RAISE EXCEPTION 'from_domain is not a plain domain: %', v_domain;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_org) THEN RAISE EXCEPTION 'no such org'; END IF;
  IF p_via = 'resend' AND v_domain IS NULL AND EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_org AND o.original_brand) THEN
    RAISE EXCEPTION 'the original company needs its own from_domain with via resend (else its From becomes no-reply)';
  END IF;
  IF v_domain IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.orgs o WHERE o.id <> p_org AND lower(o.settings -> 'mail' ->> 'from_domain') = v_domain
  ) THEN
    RAISE EXCEPTION 'from_domain % is already held by another company', v_domain;
  END IF;
  v_new := CASE WHEN p_via IS NULL THEN NULL
                ELSE jsonb_strip_nulls(jsonb_build_object('via', p_via, 'from_domain', v_domain)) END;
  SELECT o.settings -> 'mail' INTO v_prev FROM public.orgs o WHERE o.id = p_org;

  IF p_mode = 'apply' THEN
    INSERT INTO release_backups.company_mail_setting_rows (run_id, org_id, prev_mail, applied_mail) VALUES (v_run, p_org, v_prev, v_new);
    UPDATE public.orgs o
       SET settings = CASE WHEN v_new IS NULL THEN coalesce(o.settings, '{}'::jsonb) - 'mail'
                           ELSE jsonb_set(coalesce(o.settings, '{}'::jsonb), '{mail}', v_new, true) END
     WHERE o.id = p_org;
  END IF;

  RETURN QUERY
    SELECT p_mode, o.id, o.name::text, o.email::text, o.original_brand, v_prev,
           CASE WHEN p_mode = 'apply' THEN o.settings -> 'mail' ELSE v_new END,
           CASE WHEN p_mode = 'apply' THEN v_run ELSE NULL::uuid END
      FROM public.orgs o WHERE o.id = p_org;
END;
$$;

-- Undo ONE company's newest not-yet-undone run (or the named run of that company). Never touches another company.
CREATE OR REPLACE FUNCTION release_backups.undo_company_mail_setting(p_org uuid, p_run uuid DEFAULT NULL)
RETURNS TABLE (restored bigint, left_alone bigint)
LANGUAGE plpgsql AS $$
DECLARE v_restored bigint; v_total bigint;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'name the company to undo'; END IF;
  -- Only restored while settings.mail still equals what that run applied.
  WITH target AS (
    SELECT r.*
      FROM release_backups.company_mail_setting_rows r
     WHERE r.org_id = p_org AND r.undone_at IS NULL AND (p_run IS NULL OR r.run_id = p_run)
     ORDER BY r.applied_at DESC
     LIMIT 1
  ), upd AS (
    UPDATE public.orgs o
       SET settings = CASE WHEN t.prev_mail IS NULL THEN coalesce(o.settings, '{}'::jsonb) - 'mail'
                           ELSE jsonb_set(coalesce(o.settings, '{}'::jsonb), '{mail}', t.prev_mail, true) END
      FROM target t
     WHERE o.id = t.org_id AND (o.settings -> 'mail') IS NOT DISTINCT FROM t.applied_mail
    RETURNING o.id
  ), mark AS (
    UPDATE release_backups.company_mail_setting_rows r SET undone_at = now()
      FROM target t WHERE r.run_id = t.run_id AND r.org_id = t.org_id RETURNING 1
  )
  SELECT (SELECT count(*) FROM upd), (SELECT count(*) FROM mark) INTO v_restored, v_total;
  RETURN QUERY SELECT v_restored, v_total - v_restored;
END;
$$;

REVOKE ALL ON FUNCTION release_backups.company_mail_setting(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_company_mail_setting(uuid, uuid) FROM PUBLIC;
