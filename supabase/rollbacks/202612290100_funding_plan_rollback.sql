-- ROLL BACK 202612290110_change_order_days.sql FIRST (its ROLLBACK lines are in that file): it points at the payers removed here.
-- Undo of 202612290100_funding_plan.sql. Removes the funding plans typed in since; invoices and payments stay as they are.
begin;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('funding_lock_job', 'funding_log', 'funding_money', 'funding_held_for', 'funding_get_payer', 'funding_get_line', 'funding_live_invoice', 'funding_held_left', 'funding_save_payer', 'funding_remove_payer', 'funding_add_lines', 'funding_edit_line', 'funding_remove_line', 'funding_release_held', 'funding_make_invoice', 'funding_ask', 'funding_pull_back', 'funding_approve', 'funding_bill', 'funding_adopt_invoice', 'funding_start', 'funding_mark_short', 'funding_match_invoice', 'funding_relink_copy', 'funding_lower_held') loop
    execute format('drop function %s cascade', f.sig);
  end loop;
end $$;
drop index if exists public.job_invoices_funding_line_uidx;
alter table public.job_invoices drop column if exists funding_line_id;
drop table if exists public.job_funding_lines;
drop table if exists public.job_funding_payers;
commit;
