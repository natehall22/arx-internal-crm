-- Undo 202612300300_lead_doors.sql. The people still listed under "Turned away" are lost with the table: add them as leads first.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.lead_turned_away;
DROP TABLE IF EXISTS public.lead_source_old_links;
COMMIT;
