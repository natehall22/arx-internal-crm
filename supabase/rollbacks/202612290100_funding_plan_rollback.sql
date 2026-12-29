-- Undo of 202612290100_funding_plan.sql. Removes the funding plans typed in since; invoices and payments stay as they are.
begin;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'funding\_%' loop
    execute format('drop function %s cascade', f.sig);
  end loop;
end $$;
drop index if exists public.job_invoices_funding_line_uidx;
alter table public.job_invoices drop column if exists funding_line_id;
drop table if exists public.job_funding_lines;
drop table if exists public.job_funding_payers;
commit;
