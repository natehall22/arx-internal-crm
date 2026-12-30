-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (nothing about "Paid as" shows anywhere).
--
-- "Paid as": whether a person is an employee (W-2), a contractor (1099) or an owner who takes draws, and whether we have their W-9.
--
-- What it does, in plain words:
--   1. Adds one new empty list, user_paid_as: one line per answer, with the day it starts. A switch in the middle of a year is a
--      second line, so pay from before it keeps its old type. Lines are never edited: a mistake is taken off and stays on record.
--   2. Adds one new empty list, user_w9: yes or no, per person. Only the yes or no. Never a tax id, never the form itself.
-- What changes for existing data: nothing. No row is written, no value is changed, nobody is set to anything, no pay amount moves.
--
-- Not columns on `users` on purpose: everyone in a company can read each other's users row through the database API, and how somebody
-- is paid is not a colleague's business. Both lists are server only: RLS is on with no policy, and the browser roles are revoked.
-- Every read and write goes through lib/paid-as-db.ts (company-scoped, permission checked).
-- Not on user_comp_plans either: a pay plan starts by the day a job was SOLD and only after today, and a new plan line can move pay.
-- Rollback: supabase/rollbacks/202612300200_paid_as.rollback.sql

BEGIN;
-- Gives up after 5 seconds instead of holding up the live app behind a long-running query; then nothing has changed and it can be run again.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.user_paid_as (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  paid_as text NOT NULL CHECK (paid_as IN ('w2', '1099', 'owner')),
  -- Counts from the pay week this day falls in. 2000-01-01 = from the start.
  starts_on date NOT NULL CHECK (starts_on >= DATE '2000-01-01'),
  created_by uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Taken off, never erased.
  removed_at timestamptz NULL,
  removed_by uuid NULL REFERENCES public.users(id),
  CONSTRAINT user_paid_as_person_of_company FOREIGN KEY (org_id, user_id) REFERENCES public.users (org_id, id),
  CONSTRAINT user_paid_as_removed_complete CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS user_paid_as_live ON public.user_paid_as (org_id, user_id, starts_on DESC, created_at DESC) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.user_w9 (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  w9_on_file boolean NOT NULL,
  updated_by uuid NOT NULL REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT user_w9_person_of_company FOREIGN KEY (org_id, user_id) REFERENCES public.users (org_id, id)
);

ALTER TABLE public.user_paid_as ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_w9 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_paid_as FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.user_w9 FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_paid_as TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.user_w9 TO service_role;
-- Supabase gives the server everything on a new table: take erasing away, so an answer can only be taken off, never erased.
REVOKE DELETE, TRUNCATE ON public.user_paid_as, public.user_w9 FROM service_role;

COMMENT ON TABLE public.user_paid_as IS 'How a person is paid (w2 / 1099 / owner draws) and from which day. A label only: never read by a pay calculation. Server only, written by lib/paid-as-db.ts.';
COMMENT ON TABLE public.user_w9 IS 'Is a person''s W-9 on file: yes or no. Never a tax id. Server only, written by lib/paid-as-db.ts. Crews keep theirs in sub_contractors.w9_on_file.';

COMMIT;
