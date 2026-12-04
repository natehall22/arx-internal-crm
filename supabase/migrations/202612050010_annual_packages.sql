-- Annual membership packages: a plan template (and the plan sold from it) can carry "included services".
-- Additive and nullable; ordinary plans and templates never read or write these columns (the app reads them apart from the
-- main column lists and says "Packages turn on once the database update is applied" until this is applied).
--   included_services: [{ key, name, item_id, per_year, months: [1..12] }]  (shape checked in the app: lib/service-packages.ts)
--   term_months: the package's term; a plan sold from it ends when the term does (the office can change the end date).
-- No visit-table change: a visit day with several services due is ONE visit (same idempotency key as today).

ALTER TABLE public.service_plan_templates
  ADD COLUMN IF NOT EXISTS included_services jsonb,
  ADD COLUMN IF NOT EXISTS term_months integer;

ALTER TABLE public.service_plans
  ADD COLUMN IF NOT EXISTS included_services jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_plan_templates_term_months_check') THEN
    ALTER TABLE public.service_plan_templates ADD CONSTRAINT service_plan_templates_term_months_check
      CHECK (term_months IS NULL OR (term_months BETWEEN 1 AND 60)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_plan_templates_included_services_array') THEN
    ALTER TABLE public.service_plan_templates ADD CONSTRAINT service_plan_templates_included_services_array
      CHECK (included_services IS NULL OR jsonb_typeof(included_services) = 'array') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_plans_included_services_array') THEN
    ALTER TABLE public.service_plans ADD CONSTRAINT service_plans_included_services_array
      CHECK (included_services IS NULL OR jsonb_typeof(included_services) = 'array') NOT VALID;
  END IF;
END $$;
