-- Undoes 202612300200_paid_as.sql. LOSES every "Paid as" answer and every W-9 yes / no typed since (nothing else is touched: no pay
-- amount, plan or person). Save them first if they matter:  \copy public.user_paid_as to 'paid_as.csv' csv header
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.user_paid_as;
DROP TABLE IF EXISTS public.user_w9;
COMMIT;
