-- orgs.brand_kit (2026-12-07, Nathan: "ARX is treated like any subscriber company"). Additive and nullable only. NOT APPLIED by the
-- builder: Nathan applies it.
--
-- WHAT: each company's own document wording and artwork, read ONLY through lib/org-brand-kit.ts (resolveBrandKit / loadBrandKit):
--   contractTerms   { installation: [{title, content[]}], contingency[], repair[] }  built-in agreements (all three or none)
--   proposalCopy    { warranties[], waysToPay{...} | null, insuranceNote }         proposal PDF promise copy
--   printCard       { cardTagline, cardRole, sampleMarketer{name, phone} }         appointment card words
--   certificateSigner  text                                                         completion certificate signature line
--   documentLogo / reportLogo  'org/<this org id>/logo-document|logo-report.<ext>'  (any other path reads as none)
--   whatsNewShots   boolean                                                         /whats-new screenshots were taken here
-- What a company prints is what ITS kit holds; NULL = nothing (no built-in contracts, no promise copy, its uploaded logo).
--
-- WHY its own column (not orgs.settings): the contract terms are ~16 KB and settings is read on nearly every request; and the kit
-- must be server-only (a company must not give itself built-in contracts or another company's screenshots), like original_brand.
--
-- Also adds order_form_contracts.terms_sha256 (nullable; see the end of this file).
--
-- DEPLOY ORDER: the code may deploy before this migration. Until a company has a kit stored, the ORIGINAL company (original_brand)
-- reads its bundled kit (byte-identical output, console.error logged) and every other company reads an empty kit.
--   1. Deploy the code (any time).
--   2. Apply this migration.
--   3. Upload the two logos and run the seed: supabase/data-fixes/2026-12-07_brand_kit_original_company.sql (preview → apply).
--   4. Check /api/me/effective-permissions, a proposal PDF, a completion certificate: the console.error stops for ARX.
-- Undo: the seed has its own undo; this column can stay (NULL everywhere = the code's fallback behaviour).

ALTER TABLE orgs ADD COLUMN IF NOT EXISTS brand_kit JSONB NULL;

COMMENT ON COLUMN orgs.brand_kit IS
  'The company''s own document wording and artwork (lib/org-brand-kit.ts). Server-only: written by the service role or a migration/SQL session, never by an app user (trigger guard_orgs_brand_kit).';

-- Admins/managers can UPDATE orgs through RLS, so without this guard a manager could write a kit with a direct API call.
CREATE OR REPLACE FUNCTION guard_orgs_brand_kit()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_role TEXT := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''),
                          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
                          '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.brand_kit IS NOT NULL AND v_role NOT IN ('service_role', '') THEN
      RAISE EXCEPTION 'brand_kit can only be set by the server' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.brand_kit IS DISTINCT FROM OLD.brand_kit AND v_role NOT IN ('service_role', '') THEN
    RAISE EXCEPTION 'brand_kit can only be changed by the server' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_orgs_brand_kit ON orgs;
CREATE TRIGGER trg_guard_orgs_brand_kit
  BEFORE INSERT OR UPDATE ON orgs
  FOR EACH ROW EXECUTE FUNCTION guard_orgs_brand_kit();

-- Fingerprint of the agreement terms a customer signed (lib/contracts/terms-hash.ts): sha256 of the clause list of the contract's
-- agreement type from the company's brand kit at signing. A PDF made later refuses when the company's current terms no longer
-- match. NULL = signed before this existed (or a quote approval): today's behaviour.
ALTER TABLE order_form_contracts ADD COLUMN IF NOT EXISTS terms_sha256 TEXT NULL;
COMMENT ON COLUMN order_form_contracts.terms_sha256 IS
  'sha256 of the agreement terms signed (company brand kit at signing); a later PDF refuses if the terms changed. NULL = before 2026-12-07 or a quote approval.';
