-- Undoes 202612290310_vendor_bill_payments.sql. Loses the recorded payments, due dates, OK to pay, held amounts, waits-on links and which
-- file is the waiver (the files stay). Bills, their amounts and job costs are untouched; a cost line keeps the code it was given.
begin;
set local lock_timeout = '5s';
drop trigger if exists vendor_bill_void_guard on public.purchase_order_bills;
drop function if exists public.vendor_bill_void_guard();
drop function if exists public.void_vendor_bill_payment(uuid, uuid, uuid, uuid);
drop function if exists public.record_vendor_bill_payment(uuid, uuid, uuid, numeric, date, text, text, text, text, uuid);
drop function if exists public.set_vendor_bill(uuid, uuid, uuid, integer, jsonb);
drop function if exists public.vendor_bills_due(uuid, date);
drop function if exists public.vendor_bill_log(public.purchase_order_bills, uuid, text, text, text);
drop function if exists public.vendor_bill_lock(uuid, uuid);
drop function if exists public.vendor_bill_settled(uuid);
drop table if exists public.vendor_bill_payments;
drop index if exists public.idx_po_bills_due;
alter table public.purchase_order_bills
  drop constraint if exists purchase_order_bills_held_check,
  drop column if exists due_date, drop column if exists ok_to_pay_at, drop column if exists ok_to_pay_by, drop column if exists held_amount,
  drop column if exists cost_code, drop column if exists waits_on_line_id, drop column if exists waiver_document_id, drop column if exists version;
commit;
