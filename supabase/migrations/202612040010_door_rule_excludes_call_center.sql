-- One door rule (lib/door-counts.ts): a call-center (phone) contact is never a door — not for pay and not on any
-- screen (owner decision, 2026-12-02). Same function, same signature, one more source in the "never a door even
-- with a disposition" list. Live definition checked with pg_get_functiondef before writing this (it matched
-- 202608250002). Prod held 0 call_center knocks on 2026-12-02, so no count restates.
-- Readers: rpt_canvass_doors and the dashboard_* door RPCs (all through this function).
-- Apply order: any time; safe before or after the code (the app's write gate already refuses these knocks, and
-- the TS twin knockIsDoor already excludes them).
CREATE OR REPLACE FUNCTION public.canvass_knock_is_door_eligible(p_source TEXT, p_disposition TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    lower(trim(COALESCE(p_source, ''))) IN ('door_to_door', 'canvass', 'door_knock', 'csv_import')
    OR (
      p_disposition IS NOT NULL
      AND lower(trim(COALESCE(p_source, ''))) NOT IN ('web', 'inbound', 'call_center')
    );
$$;
