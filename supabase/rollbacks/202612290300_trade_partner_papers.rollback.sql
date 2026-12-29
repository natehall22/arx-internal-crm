-- Undoes 202612290300_trade_partner_papers.sql. Loses the workers' comp and license dates and the list of uploaded papers; the files
-- themselves stay in storage. The insurance date, the W-9 mark and the license number were there before and are kept.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.sub_contractor_papers;
ALTER TABLE public.sub_contractors DROP COLUMN IF EXISTS workers_comp_expiry, DROP COLUMN IF EXISTS license_expiry;
COMMIT;
