-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (the papers screen stays hidden).
--
-- Trade partner papers: when a crew's insurance and workers' comp run out, their license, and a copy of each paper.
--
-- What it does, in plain words:
--   1. Adds two blank dates to each trade partner: workers' comp end date and license end date. The insurance date, the "W-9 on file"
--      mark and the license number are already in the database and are used as they are.
--   2. Adds one new empty list, sub_contractor_papers: the uploaded copies (insurance, workers' comp, license, W-9).
--   3. A crew that has papers can no longer be deleted, only deactivated.
-- What changes for existing data: nothing. No row is written, no value is changed. Every new field starts blank.
--
-- A W-9 carries a tax id, so the new list is server only: RLS is on with no policy, and the browser roles are revoked. Every read and
-- write goes through lib/trade-papers-db.ts (company-scoped, permission checked, history in ai_audit_log).
-- Rollback: supabase/rollbacks/202612290300_trade_partner_papers.rollback.sql

BEGIN;
-- Gives up after 5 seconds instead of holding up the live app behind a long-running query; then nothing has changed and it can be run again.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.sub_contractors
  ADD COLUMN IF NOT EXISTS workers_comp_expiry date NULL,
  ADD COLUMN IF NOT EXISTS license_expiry date NULL;

COMMENT ON COLUMN public.sub_contractors.workers_comp_expiry IS 'Last day the workers'' comp policy covers. Blank = not on file.';
COMMENT ON COLUMN public.sub_contractors.license_expiry IS 'Last day the license is good. Blank = not known.';

CREATE TABLE IF NOT EXISTS public.sub_contractor_papers (
  -- The id is given out when the upload starts and is part of the file's name, so a retry never makes a second row.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  -- A crew with papers cannot be deleted (deactivate it instead).
  sub_contractor_id uuid NOT NULL REFERENCES public.sub_contractors(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('insurance', 'workers_comp', 'license', 'w9')),
  storage_path text NOT NULL CHECK (char_length(storage_path) <= 500),
  filename text NOT NULL CHECK (char_length(filename) <= 200),
  mime_type text NULL CHECK (mime_type IS NULL OR char_length(mime_type) <= 120),
  file_size bigint NULL CHECK (file_size IS NULL OR file_size >= 0),
  uploaded_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The row is made when an upload starts; blank until the file is really there. Never-arrived rows are cleared by the nightly cleanup.
  arrived_at timestamptz NULL,
  -- This W-9 upload is what turned on "W-9 on file". A mark set by hand is never cleared by removing a file.
  marked_w9 boolean NOT NULL DEFAULT false,
  -- Taken off the list, never erased.
  removed_at timestamptz NULL,
  removed_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS sub_contractor_papers_live ON public.sub_contractor_papers (org_id, sub_contractor_id, created_at DESC) WHERE removed_at IS NULL AND arrived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS sub_contractor_papers_waiting ON public.sub_contractor_papers (created_at) WHERE arrived_at IS NULL;

ALTER TABLE public.sub_contractor_papers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sub_contractor_papers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sub_contractor_papers TO service_role;

COMMENT ON TABLE public.sub_contractor_papers IS 'Copies of a trade partner''s papers. Server only: a W-9 carries a tax id. Written only by lib/trade-papers-db.ts.';

COMMIT;
