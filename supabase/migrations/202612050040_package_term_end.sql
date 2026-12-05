-- Package renewal (Nathan, 2026-12-05): a membership package no longer ENDS when its term does; it continues month to month at the
-- same price until cancelled. The plan keeps only a record of where its first term ends (shown on the portal as
-- "Membership · month to month since <day after>"). Additive and nullable; billing and visits never read it.
-- Only plans sold from this deploy on get a value; a plan whose end_date is already set (or that already ended) is untouched,
-- so nothing that ended restarts. Apply with/after 202612050010. Before it is applied the app sells packages without the column
-- (they still continue month to month; only the portal line is missing for those plans).
ALTER TABLE public.service_plans
  ADD COLUMN IF NOT EXISTS term_end_date date;
