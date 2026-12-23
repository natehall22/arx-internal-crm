-- Self-contained DB test (stub tables) for: the cover guard public.create_job_invoice_checked (migration 202612230010) and the
-- data fix release_backups.paid_job_invoice_apply / undo (supabase/data-fixes/2026-12-23_apply_job_payments_to_paid_job_invoices.sql).
-- Needs a THROWAWAY local Postgres 16+; it DROPS schemas public and release_backups. Run: supabase/tests/run-invoice-cover-and-apply.sh
\set ON_ERROR_STOP 1
drop schema if exists public cascade; drop schema if exists release_backups cascade; create schema public;
set search_path = public;
create type invoice_status as enum ('draft', 'sent', 'partially_paid', 'paid', 'void');
create table users (id uuid primary key);
create table production_jobs (id uuid primary key, org_id uuid not null, job_number text, sale_amount numeric, billing_mode text, allow_close_with_balance boolean, close_balance_by uuid);
create sequence inv_seq;
create table job_invoices (id uuid primary key default gen_random_uuid(), job_id uuid references production_jobs(id), org_id uuid, invoice_number text, status invoice_status not null default 'draft',
  invoice_kind text not null default 'standard', subtotal_cents integer not null default 0, total_cents integer not null default 0, tax_cents integer, paid_outside_cents integer,
  public_note text, issued_at date, due_at date, created_by uuid, created_at timestamptz not null default clock_timestamp());
create function set_invoice_number() returns trigger language plpgsql as $f$ begin new.invoice_number := coalesce(new.invoice_number, 'INV-T-' || nextval('inv_seq')); return new; end $f$;
create trigger trigger_set_invoice_number before insert on job_invoices for each row execute function set_invoice_number();
create table job_invoice_items (id uuid primary key default gen_random_uuid(), invoice_id uuid references job_invoices(id), description text, qty numeric, unit_price_cents integer, line_total_cents integer, sort_order integer, lot_work_line_id uuid);
create table job_payments (id uuid primary key default gen_random_uuid(), job_id uuid, amount_cents integer, paid_at date, funding_status text, created_at timestamptz default clock_timestamp());
create table invoice_payments (id uuid primary key default gen_random_uuid(), invoice_id uuid references job_invoices(id), job_payment_id uuid references job_payments(id), applied_cents integer, created_by uuid, created_at timestamptz default now());
create table production_job_changes (id uuid primary key default gen_random_uuid(), org_id uuid not null, job_id uuid not null, changed_by uuid, changed_at timestamptz not null default now(), source text not null, changes jsonb not null default '[]', note text);
do $r$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $r$;
create or replace function public.apply_job_invoice_payment(
  p_org uuid, p_invoice uuid, p_payment uuid, p_applied_cents integer, p_created_by uuid
) returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv public.job_invoices%rowtype;
  v_pay public.job_payments%rowtype;
  v_net integer;
  v_pay_applied integer;
  v_status invoice_status;
begin
  select ji.* into v_inv from public.job_invoices ji join public.production_jobs pj on pj.id = ji.job_id
   where ji.id = p_invoice and pj.org_id = p_org for update of ji;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  select * into v_pay from public.job_payments where id = p_payment and job_id = v_inv.job_id;
  if not found then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.invoice_payments where invoice_id = p_invoice and job_payment_id = p_payment) then
    return jsonb_build_object('applied_cents', 0, 'status', v_inv.status, 'duplicate', true);
  end if;
  if p_applied_cents is null or p_applied_cents = 0 then
    raise exception 'Applied amount must not be zero' using errcode = '22023';
  end if;
  select coalesce(sum(applied_cents), 0) into v_net from public.invoice_payments where invoice_id = p_invoice;
  if p_applied_cents > 0 then
    if v_inv.status = 'void' then raise exception 'Cannot apply payment to voided invoice' using errcode = '22023'; end if;
    if v_inv.status = 'draft' then raise exception 'Cannot apply payment to draft invoice. Send it first.' using errcode = '22023'; end if;
    select coalesce(sum(applied_cents), 0) into v_pay_applied from public.invoice_payments where job_payment_id = p_payment;
    if v_pay.amount_cents <= 0 or p_applied_cents > v_pay.amount_cents - v_pay_applied then
      raise exception 'Cannot apply % cents. Only % cents remaining from this payment.', p_applied_cents, greatest(v_pay.amount_cents - v_pay_applied, 0) using errcode = '22023';
    end if;
    if p_applied_cents > v_inv.total_cents - v_net then
      raise exception 'That is more than the invoice balance (% cents)', greatest(v_inv.total_cents - v_net, 0) using errcode = '22023';
    end if;
  else
    if v_pay.amount_cents >= 0 or -p_applied_cents > -v_pay.amount_cents then
      raise exception 'Only a refund can be taken back off an invoice, and only up to its amount' using errcode = '22023';
    end if;
    if -p_applied_cents > v_net then
      raise exception 'That is more than was paid on this invoice' using errcode = '22023';
    end if;
  end if;
  insert into public.invoice_payments (invoice_id, job_payment_id, applied_cents, created_by)
  values (p_invoice, p_payment, p_applied_cents, p_created_by);
  v_net := v_net + p_applied_cents;
  if v_inv.status = 'void' then
    v_status := 'void';
  else
    v_status := case when v_net >= v_inv.total_cents then 'paid'::invoice_status
                     when v_net > 0 then 'partially_paid'::invoice_status
                     else 'sent'::invoice_status end;
    update public.job_invoices set status = v_status where id = p_invoice and status is distinct from v_status;
  end if;
  return jsonb_build_object('applied_cents', p_applied_cents, 'status', v_status, 'duplicate', false);
end;
$$;

\ir ../migrations/202612230010_job_invoice_cover_guard.sql
\ir ../data-fixes/2026-12-23_apply_job_payments_to_paid_job_invoices.sql

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $f$ begin if not ok then raise exception 'ASSERT FAILED: %', what; end if; end $f$;

-- ===== cover guard =====
insert into users values ('00000000-0000-0000-0000-0000000000a1');
insert into production_jobs values ('10000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '26-0051', 5145.60, null, null, null);
-- first full invoice
select pg_temp.check((public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'standard', 514560, 'Per contract', null, null, '00000000-0000-0000-0000-0000000000a1', 'k1', null, true, false, false) ->> 'duplicate')::boolean = false, 'first invoice made');
-- double click (same key) returns the first
select pg_temp.check((public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'standard', 514560, 'Per contract', null, null, '00000000-0000-0000-0000-0000000000a1', 'k1', null, true, false, false) ->> 'duplicate')::boolean, 'same key = same invoice');
select pg_temp.check((select count(*) from job_invoices) = 1, 'double click made one invoice');
select pg_temp.check((select count(*) from job_invoice_items) = 1, 'one line');
-- second person (new key) is refused
do $t$ begin
  perform public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'standard', 514560, 'Per contract', null, null, '00000000-0000-0000-0000-0000000000a1', 'k2', null, true, false, false);
  raise exception 'ASSERT FAILED: covered job billed again';
exception when others then if sqlerrm <> 'already_invoiced' then raise; end if; end $t$;
-- bill again anyway with a reason: allowed + audited
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'standard', 10000, 'Extra downspout', null, null, '00000000-0000-0000-0000-0000000000a1', 'k3', 'Added work, customer agreed', true, false, false);
select pg_temp.check((select count(*) from job_invoices) = 2, 'billed again with reason');
select pg_temp.check((select bill_again_reason from job_invoices where create_key = 'k3') = 'Added work, customer agreed', 'reason kept on invoice');
select pg_temp.check((select count(*) from production_job_changes where source = 'billing' and note = 'Added work, customer agreed') = 1, 'audit row written');
-- custom amount past the contract left is refused; a void invoice frees the contract
insert into production_jobs values ('10000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', '26-0099', 1000.00, null, null, null);
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'standard', 60000, 'Progress', null, null, null, 'c1', null, true, true, false);
do $t$ begin
  perform public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'standard', 50000, 'Progress', null, null, null, 'c2', null, true, true, false);
  raise exception 'ASSERT FAILED: over contract allowed';
exception when others then if sqlerrm <> 'over_contract' then raise; end if; end $t$;
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'standard', 40000, 'Progress', null, null, null, 'c3', null, true, true, false);
update job_invoices set status = 'void' where create_key = 'c1';
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'standard', 60000, 'Progress', null, null, null, 'c4', null, true, true, false);
-- another company cannot use the job
do $t$ begin
  perform public.create_job_invoice_checked('bbbbbbbb-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'standard', 100, 'x', null, null, null, null, null, true, true, false);
  raise exception 'ASSERT FAILED: cross-company';
exception when sqlstate 'P0002' then null; end $t$;
-- a second deposit invoice is refused
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'deposit', 100, 'Deposit', null, null, null, 'd1', 'test', false, false, false);
do $t$ begin
  perform public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'deposit', 100, 'Deposit', null, null, null, 'd2', 'test', false, false, false);
  raise exception 'ASSERT FAILED: second deposit';
exception when others then if sqlerrm <> 'deposit_exists' then raise; end if; end $t$;

-- full invoice after a deposit bills only what is left; after a change order, the difference
insert into production_jobs values ('10000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', '26-0100', 1000.00, null, null, null);
select public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'deposit', 50000, 'Deposit', null, null, null, 'f1', null, true, true, false);
select pg_temp.check((public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'standard', 100000, 'Per contract', null, null, null, 'f2', null, true, false, true) -> 'invoice' ->> 'total_cents')::int = 50000, 'deposit then full bills the 50% left');
do $t$ begin
  perform public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'standard', 100000, 'Per contract', null, null, null, 'f3', null, true, false, true);
  raise exception 'ASSERT FAILED: third full invoice';
exception when others then if sqlerrm <> 'already_invoiced' then raise; end if; end $t$;
update production_jobs set sale_amount = 1250.00 where id = '10000000-0000-0000-0000-000000000003';
select pg_temp.check((public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'standard', 125000, 'Per contract', null, null, null, 'f4', null, true, false, true) -> 'invoice' ->> 'total_cents')::int = 25000, 'change order then full bills the $250 difference');
select pg_temp.check((select description from job_invoice_items it join job_invoices i on i.id = it.invoice_id where i.create_key = 'f4') like '%balance after earlier invoices%', 'line says it is the balance');
-- with a reason the full amount is billed
select pg_temp.check((public.create_job_invoice_checked('aaaaaaaa-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'standard', 125000, 'Per contract', null, null, null, 'f5', 'Re-issue for lender', true, false, true) -> 'invoice' ->> 'total_cents')::int = 125000, 'reason bills the full amount');

-- ===== job payment onto open invoices (locked, idempotent per payment) =====
truncate invoice_payments, job_invoice_items, production_job_changes, job_payments, job_invoices cascade; delete from production_jobs;
insert into production_jobs values ('50000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'P1', 120.00, null, null, null);
insert into job_invoices (id, job_id, invoice_number, status, total_cents, due_at) values ('51000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', 'late', 'sent', 6000, '2026-05-01'), ('51000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000001', 'early', 'sent', 6000, '2026-04-01'), ('51000000-0000-0000-0000-000000000003', '50000000-0000-0000-0000-000000000001', 'dr', 'draft', 6000, '2026-01-01');
insert into job_payments (id, job_id, amount_cents, paid_at, funding_status) values ('52000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', 9000, '2026-04-02', 'cleared'), ('52000000-0000-0000-0000-000000000002', '50000000-0000-0000-0000-000000000001', 5000, '2026-04-03', 'cleared'), ('52000000-0000-0000-0000-000000000003', '50000000-0000-0000-0000-000000000001', 5000, '2026-04-03', 'pending');
select pg_temp.check(public.apply_job_payment_to_open_invoices('aaaaaaaa-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', null) = 9000, 'first payment applied');
select pg_temp.check(public.apply_job_payment_to_open_invoices('aaaaaaaa-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', null) = 0, 'retry applies nothing new');
select pg_temp.check((select applied_cents from invoice_payments where invoice_id = '51000000-0000-0000-0000-000000000002') = 6000, 'oldest due first');
select pg_temp.check(public.apply_job_payment_to_open_invoices('aaaaaaaa-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000002', null) = 3000, 'second payment takes only what is left');
select pg_temp.check(public.apply_job_payment_to_open_invoices('aaaaaaaa-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000003', null) = 0, 'pending payment never applied');
select pg_temp.check((select status from job_invoices where invoice_number = 'late') = 'paid' and (select status from job_invoices where invoice_number = 'dr') = 'draft', 'statuses follow; draft untouched');
do $t$ begin perform public.apply_job_payment_to_open_invoices('bbbbbbbb-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', null); raise exception 'ASSERT FAILED: cross-company apply'; exception when sqlstate 'P0002' then null; end $t$;

-- ===== data fix =====
truncate invoice_payments, job_invoice_items, production_job_changes, job_payments, job_invoices cascade; delete from production_jobs;
-- J1 (clean, like 26-0011): sale 112.80, one invoice 109.76 sent, payments 75 + 37.80 unapplied
insert into production_jobs values ('20000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'J1', 112.80, null, null, null);
insert into job_invoices (id, job_id, invoice_number, status, total_cents, due_at) values ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'I1', 'sent', 10976, '2026-04-15');
insert into job_payments (id, job_id, amount_cents, paid_at, funding_status) values ('40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 7500, '2026-04-01', 'cleared'), ('40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 3780, '2026-04-20', 'cleared');
-- J2 (two full invoices, like 26-0051): sale 51.45, two sent 51.45 invoices, one payment 51.45
insert into production_jobs values ('20000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'J2', 51.45, null, null, null);
insert into job_invoices (id, job_id, invoice_number, status, total_cents, due_at) values ('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'I2a', 'sent', 5145, '2026-11-16'), ('30000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'I2b', 'sent', 5145, '2026-11-18');
insert into job_payments (id, job_id, amount_cents, paid_at, funding_status) values ('40000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 5145, '2026-11-20', 'cleared');
-- J3 not paid in full: untouched
insert into production_jobs values ('20000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'J3', 100.00, null, null, null);
insert into job_invoices (id, job_id, invoice_number, status, total_cents) values ('30000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000003', 'I3', 'sent', 10000);
insert into job_payments (job_id, amount_cents, paid_at, funding_status) values ('20000000-0000-0000-0000-000000000003', 5000, '2026-11-20', 'cleared');
-- J4 paid only with a pending payment: untouched
insert into production_jobs values ('20000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', 'J4', 100.00, null, null, null);
insert into job_invoices (id, job_id, invoice_number, status, total_cents) values ('30000000-0000-0000-0000-000000000005', '20000000-0000-0000-0000-000000000004', 'I4', 'sent', 10000);
insert into job_payments (job_id, amount_cents, paid_at, funding_status) values ('20000000-0000-0000-0000-000000000004', 10000, '2026-11-20', 'pending');

select pg_temp.check((select count(*) from release_backups.paid_job_invoice_apply('aaaaaaaa-0000-0000-0000-000000000001', 'preview')) = 3, 'preview lists I1, I2a, I2b');
select pg_temp.check((select count(*) from invoice_payments) = 0, 'preview wrote nothing');
select pg_temp.check((select status_after from release_backups.paid_job_invoice_apply('aaaaaaaa-0000-0000-0000-000000000001', 'preview') where invoice_number = 'I1') = 'paid', 'I1 will be paid');
select pg_temp.check((select still_open_cents from release_backups.paid_job_invoice_apply('aaaaaaaa-0000-0000-0000-000000000001', 'preview') where invoice_number = 'I2b') = 5145, 'I2b stays open (duplicate)');

create temp table run_ids as select distinct run_id from release_backups.paid_job_invoice_apply('aaaaaaaa-0000-0000-0000-000000000001', 'apply');
select pg_temp.check((select status from job_invoices where invoice_number = 'I1') = 'paid', 'I1 paid');
select pg_temp.check((select sum(applied_cents) from invoice_payments where invoice_id = '30000000-0000-0000-0000-000000000001') = 10976, 'I1 fully applied, oldest payment first');
select pg_temp.check((select applied_cents from invoice_payments where job_payment_id = '40000000-0000-0000-0000-000000000001') = 7500, 'oldest payment used first');
select pg_temp.check((select status from job_invoices where invoice_number = 'I2a') = 'paid', 'I2a (oldest due) paid');
select pg_temp.check((select status from job_invoices where invoice_number = 'I2b') = 'sent', 'I2b left for the owner');
select pg_temp.check((select status from job_invoices where invoice_number = 'I3') = 'sent' and (select status from job_invoices where invoice_number = 'I4') = 'sent', 'unpaid / pending jobs untouched');
-- re-running apply writes nothing new
select pg_temp.check((select count(*) from release_backups.paid_job_invoice_apply('aaaaaaaa-0000-0000-0000-000000000001', 'apply')) = 0, 'second apply is a no-op');
-- someone edits I2a after the run (adds a refund application): its status is left alone by undo
insert into job_payments (id, job_id, amount_cents, paid_at, funding_status) values ('40000000-0000-0000-0000-000000000009', '20000000-0000-0000-0000-000000000002', -100, '2026-12-01', 'cleared');
insert into invoice_payments (invoice_id, job_payment_id, applied_cents) values ('30000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000009', -100);
update job_invoices set status = 'partially_paid' where invoice_number = 'I2a';
select * from release_backups.undo_paid_job_invoice_apply((select run_id from run_ids));
select pg_temp.check((select status from job_invoices where invoice_number = 'I1') = 'sent', 'I1 back to sent');
select pg_temp.check((select count(*) from invoice_payments where invoice_id = '30000000-0000-0000-0000-000000000001') = 0, 'I1 applications removed');
select pg_temp.check((select status from job_invoices where invoice_number = 'I2a') = 'partially_paid', 'edited I2a status kept');
select pg_temp.check((select count(*) from release_backups.paid_job_invoice_apply_rows where undone_at is null) = 0, 'rows marked undone');
select pg_temp.check((select count(*) from release_backups.undo_paid_job_invoice_apply((select run_id from run_ids)) where applications_removed > 0 or statuses_restored > 0) = 0, 'second undo of the same run changes nothing');
do $t$ begin perform release_backups.undo_paid_job_invoice_apply(null); raise exception 'ASSERT FAILED: undo without run id'; exception when others then if sqlerrm not like 'pass the run id%' then raise; end if; end $t$;
\echo 'REPORT: all assertions passed'
