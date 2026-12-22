-- NOT APPLIED by the builder. Additive and nullable only; safe to apply any time after the code (the code works without it).
-- Service trades phase 1, part B (2026-12-22): an arrival window and an Emergency flag on a service visit.
--  - work_orders.arrive_start / arrive_end: the window the customer was promised, as LOCAL wall-clock times in the company's
--    time zone (orgs.timezone) on the day the visit sits on (scheduled_date). Stored as wall-clock times on purpose: a DST change
--    never moves "8:00 – 10:00 AM", and a moved visit keeps its window. Both NULL = no window (the visit behaves exactly as before).
--  - work_orders.emergency: true = an emergency call (red badge on the boards, first in Not assigned, the crew lead is alerted when
--    it is booked for today). NULL / false = an ordinary visit.
-- Only service visits (work_order_type 'service_visit') are written, and only through applyVisitAction 'time'
-- (lib/service-plans-db.ts). Install trades never set them.
-- Before this migration: the window and Emergency fields are hidden with a plain note; reads treat every visit as "no window".
-- Rollback (nothing else depends on them):
--   ALTER TABLE public.work_orders DROP CONSTRAINT IF EXISTS work_orders_arrive_window_check;
--   ALTER TABLE public.work_orders DROP COLUMN IF EXISTS arrive_start, DROP COLUMN IF EXISTS arrive_end, DROP COLUMN IF EXISTS emergency;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS arrive_start time NULL;
ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS arrive_end time NULL;
ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS emergency boolean NULL;

-- Both or neither, and the end after the start. NOT VALID: the columns are new, so every existing row is NULL and passes; this
-- skips the full-table scan under the lock. New and updated rows are checked.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_orders_arrive_window_check') THEN
    ALTER TABLE public.work_orders
      ADD CONSTRAINT work_orders_arrive_window_check
      CHECK ((arrive_start IS NULL AND arrive_end IS NULL) OR (arrive_start IS NOT NULL AND arrive_end IS NOT NULL AND arrive_end > arrive_start))
      NOT VALID;
  END IF;
END $$;

COMMENT ON COLUMN public.work_orders.arrive_start IS 'Service visit arrival window start, local wall-clock time in the company zone on scheduled_date. NULL = no window.';
COMMENT ON COLUMN public.work_orders.arrive_end IS 'Service visit arrival window end, local wall-clock time in the company zone on scheduled_date. NULL = no window.';
COMMENT ON COLUMN public.work_orders.emergency IS 'Service visit marked Emergency (board badge, first in Not assigned, crew lead alert when booked for today).';
