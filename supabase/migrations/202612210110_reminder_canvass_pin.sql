-- Pin follow-ups (owner, 2026-12-21, "like Terros"): a task (reminder) made from a canvass pin links to that pin, so the task opens
-- the pin on the map and the pin lists its open follow-ups. Canvass pins live in public.leads.
--
-- Additive and nullable: NULL = a task about no pin (every row today). The table stays service-role only (RLS on, no policies).
-- The link is same-company only (trigger below, same pattern as crew_day_links_same_org).
--
-- Deploy order: either. The code (lib/reminders.ts `withOptionalCols`, lib/pin-follow-up.ts) falls back without the column: a pin
-- follow-up still saves as a timed task (its text names the house) and syncs to the calendar; only the link and the pin's
-- follow-up list wait for this.
--
-- Rollback: DROP TRIGGER IF EXISTS reminders_lead_same_org ON public.reminders; DROP FUNCTION IF EXISTS public.reminders_lead_same_org();
--   DROP INDEX IF EXISTS public.reminders_open_by_lead; ALTER TABLE public.reminders DROP COLUMN IF EXISTS lead_id;

BEGIN;

ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS lead_id uuid NULL REFERENCES public.leads(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.reminders.lead_id IS 'The canvass pin (leads row) a pin follow-up is about (lib/pin-follow-up.ts). NULL = no pin.';

-- The pin's open follow-ups; also serves the FK's ON DELETE SET NULL lookup.
CREATE INDEX IF NOT EXISTS reminders_open_by_lead ON public.reminders (org_id, lead_id) WHERE lead_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.reminders_lead_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.lead_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.id = NEW.lead_id AND l.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'pin is not in this company' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.reminders_lead_same_org() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS reminders_lead_same_org ON public.reminders;
CREATE TRIGGER reminders_lead_same_org BEFORE INSERT OR UPDATE OF lead_id, org_id ON public.reminders
  FOR EACH ROW EXECUTE FUNCTION public.reminders_lead_same_org();

COMMIT;
