-- NOT APPLIED by the builder. Additive and nullable only; safe to apply any time after the code (the code works without it).
-- Service trades phase 1, part B (2026-12-22): the Emergency flag on a service visit.
--  - work_orders.emergency: true = an emergency call (red badge on the boards, first in Not assigned, the crew lead is alerted when it
--    is flagged on a crew's today). NULL / false = an ordinary visit.
-- The arrival window needs NO new column: it reuses the existing work_orders.scheduled_time_start / scheduled_time_end (the pair install
-- trades already use), as company-zone wall-clock times on scheduled_date; an end earlier than the start = overnight (ends next day).
-- Only service visits are written, and only through applyVisitAction 'time' (lib/service-plans-db.ts).
-- Before this migration: windows work; the Emergency box is hidden with a plain note and every visit reads as not an emergency.
-- Rollback: ALTER TABLE public.work_orders DROP COLUMN IF EXISTS emergency;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS emergency boolean NULL;

COMMENT ON COLUMN public.work_orders.emergency IS 'Service visit marked Emergency (board badge, first in Not assigned, crew lead alert when flagged on today).';
