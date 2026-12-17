-- Win rate "closed this month" (owner decision, 2026-12-17) needs WHEN a deal was closed. Opportunities had no such date:
-- inside sales' "mark lost" clears inspection_outcome_at and updated_at moves on any edit. Additive and nullable (live system).
--
-- closed_at = the moment the deal last moved to won or lost; cleared when it is reopened (open / in_progress). Stamped by the
-- database on every writer (opportunity page, inside sales, close appointments, inspection outcomes, contract signing), so no
-- writer can forget it. Deals closed before this migration keep NULL (no trustworthy date exists); the win-rate card counts a
-- lost deal only from its closed_at, and says so. A backfill from activity notes, if ever wanted, is a separate
-- release_backups preview/apply/undo fix.
--
-- Code reads the column tolerantly (missing column = "lost deals are not dated yet"), so deploy order does not matter.

ALTER TABLE public.opportunities ADD COLUMN IF NOT EXISTS closed_at timestamptz NULL;

CREATE OR REPLACE FUNCTION public.opportunity_stamp_closed_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('won', 'lost') THEN
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
      NEW.closed_at := now();
    END IF;
  ELSE
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS opportunity_closed_at ON public.opportunities;
CREATE TRIGGER opportunity_closed_at
  BEFORE INSERT OR UPDATE OF status ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.opportunity_stamp_closed_at();

CREATE INDEX IF NOT EXISTS opportunities_org_closed_at_idx ON public.opportunities (org_id, closed_at) WHERE closed_at IS NOT NULL;
