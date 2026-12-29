-- Undoes 202612290520_all_bills.sql. Turn the Trade bills switch off (or roll the code back) first. Loses suppliers' payment terms and which
-- cost a bill was matched to (the bill and the cost stay, still linked). Bills entered with no purchase order keep existing, so the
-- "must have an order" rule is NOT put back while there are any: the last step says so and leaves it off.
begin;
set local lock_timeout = '5s';
drop function if exists public.vendor_bill_list(uuid, boolean);
drop function if exists public.set_vendor_bill_terms(uuid, uuid, uuid, integer, integer);
drop function if exists public.void_vendor_bill(uuid, uuid, uuid);
drop function if exists public.enter_vendor_bill(uuid, uuid, text, jsonb, jsonb, uuid, numeric, numeric);
drop function if exists public.find_vendor_bill(uuid, uuid, text);
drop index if exists public.idx_po_bills_vendor;
drop index if exists public.uq_po_bills_client_key_no_order;
alter table public.vendors drop constraint if exists vendors_bill_terms_check, drop column if exists bill_due_days, drop column if exists bill_due_day;
alter table public.purchase_order_bills drop column if exists tied_cost;
do $$ begin
  if exists (select 1 from public.purchase_order_bills where supplier_order_id is null) then
    raise notice 'Bills with no purchase order exist: supplier_order_id stays optional.';
  else
    alter table public.purchase_order_bills alter column supplier_order_id set not null;
  end if;
end $$;
commit;
