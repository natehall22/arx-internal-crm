-- Undoes 202612290520_all_bills.sql. Turn the Supplier bills switch off (or roll the code back) first. Loses suppliers' payment terms.
-- IT REFUSES while live bills are matched to a cost that was already on the job: without tied_cost, voiding such a bill later would take that
-- cost off the job instead of putting it back. Void those bills first, then run this. Bills entered with no purchase order keep existing, so
-- the "must have an order" rule is NOT put back while there are any: the last step says so and leaves it off.
begin;
set local lock_timeout = '5s';
do $$ declare n integer; begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_order_bills' and column_name = 'tied_cost') then
    execute 'select count(*) from public.purchase_order_bills where status = ''active'' and tied_cost is not null' into n;
    if n > 0 then raise exception 'Not rolled back: % live bill(s) are matched to a cost. Void them first.', n; end if;
  end if;
end $$;
drop function if exists public.vendor_bill_list(uuid, boolean);
drop function if exists public.set_vendor_bill_terms(uuid, uuid, uuid, integer, integer);
drop function if exists public.void_vendor_bill(uuid, uuid, uuid);
drop function if exists public.enter_vendor_bill(uuid, uuid, text, jsonb, jsonb, uuid, numeric, boolean, uuid[], numeric);
drop function if exists public.find_vendor_bill(uuid, uuid, text, uuid[]);
drop function if exists public.vendor_bill_number_key(text);
drop index if exists public.idx_po_bills_vendor;
drop index if exists public.uq_po_bills_client_key_no_order;
alter table public.vendors drop constraint if exists vendors_bill_terms_check, drop column if exists bill_due_days, drop column if exists bill_due_day;
alter table public.purchase_order_bills drop column if exists tied_cost, drop column if exists entered_as;
do $$ begin
  if exists (select 1 from public.purchase_order_bills where supplier_order_id is null) then
    raise notice 'Bills with no purchase order exist: supplier_order_id stays optional.';
  else
    alter table public.purchase_order_bills alter column supplier_order_id set not null;
  end if;
end $$;
commit;
