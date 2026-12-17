-- Driving miles from the company's office to a job address, cached for the quote travel rule (lib/drive-distance.ts,
-- lib/quote-margin.ts; owner decision 2026-12-16: 70 driving miles or more from the office gets the travel fee).
-- ADDITIVE ONLY. Safe before or after the code: until this is applied the code keeps answers in server memory only.
-- One row per (company, office address, job address); a changed address is a new key, so it is looked up again. miles NULL = the
-- lookup failed (no route / API off), kept so the address is not billed on every open; the code retries it after 24 hours.
-- RLS on, no policies, no grants (service role only, like lot_work_lines).
-- Rollback: DROP TABLE public.quote_drive_distances;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.quote_drive_distances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  from_key text NOT NULL CHECK (length(from_key) BETWEEN 1 AND 500),
  to_key text NOT NULL CHECK (length(to_key) BETWEEN 1 AND 500),
  miles numeric NULL CHECK (miles IS NULL OR (miles >= 0 AND miles < 100000)), -- NULL = the lookup failed (retried after 24 h)
  computed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quote_drive_distances_once UNIQUE (org_id, from_key, to_key)
);

ALTER TABLE public.quote_drive_distances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_drive_distances FROM anon, authenticated;
