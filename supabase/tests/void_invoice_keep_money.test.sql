-- DB test (stub tables) for migration 202612290050: void a job invoice and keep its money on the job, in one step.
-- Needs a THROWAWAY local Postgres 16+; it DROPS schema public. Run: supabase/tests/run-void-invoice-keep-money.sh
\set ON_ERROR_STOP 1
drop schema if exists public cascade; create schema public;
set search_path = public;
create type invoice_status as enum ('draft', 'sent', 'partially_paid', 'paid', 'void');
create table users (id uuid primary key);
create table production_jobs (id uuid primary key, org_id uuid not null, billing_mode text);
create table lot_work_lines (id uuid primary key default gen_random_uuid(), job_id uuid not null references production_jobs(id));
create table job_invoices (id uuid primary key, job_id uuid references production_jobs(id), org_id uuid, invoice_number text, status invoice_status not null, total_cents integer not null, paid_outside_cents integer, voided_at timestamptz, void_reason text);
create table job_payments (id uuid primary key, job_id uuid, amount_cents integer);
create table invoice_payments (id uuid primary key default gen_random_uuid(), invoice_id uuid not null references job_invoices(id), job_payment_id uuid not null references job_payments(id), applied_cents integer not null check (applied_cents <> 0), created_by uuid, created_at timestamptz not null default clock_timestamp(), unique (invoice_id, job_payment_id));
create table production_job_changes (id uuid primary key default gen_random_uuid(), org_id uuid not null, job_id uuid not null, changed_by uuid references users(id), source text not null check (source in ('job_edit', 'status', 'schedule', 'cancel', 'uncancel', 'billing', 'owner', 'category')), changes jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'), note text check (note is null or char_length(note) <= 500));
do $r$ declare r text; begin foreach r in array array['anon', 'authenticated', 'service_role'] loop if not exists (select 1 from pg_roles where rolname = r) then execute 'create role ' || r; end if; end loop; end $r$;
grant usage on schema public to anon, authenticated, service_role; grant all on all tables in schema public to service_role;
\i supabase/migrations/202612290050_void_invoice_keep_money.sql
\i supabase/migrations/202612290050_void_invoice_keep_money.sql

do $t$
declare
  o1 uuid := gen_random_uuid(); o2 uuid := gen_random_uuid(); u uuid := gen_random_uuid(); j uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); paid uuid := gen_random_uuid(); draft uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); back uuid := gen_random_uuid(); p3 uuid := gen_random_uuid();
  r jsonb; ok boolean; before jsonb;
begin
  insert into users values (u); insert into production_jobs (id, org_id) values (j, o1);
  insert into job_invoices values (a, j, o1, 'INV-A', 'partially_paid', 12000), (b, j, o1, 'INV-B', 'partially_paid', 9000), (paid, j, o1, 'INV-P', 'paid', 100), (draft, j, o1, 'INV-D', 'draft', 100);
  insert into job_payments values (p1, j, 5000), (p2, j, 3000), (back, j, -1000), (p3, j, 100);
  insert into invoice_payments (invoice_id, job_payment_id, applied_cents, created_by) values (a, p1, 5000, u), (a, p2, 2000, u), (a, back, -1000, null), (b, p2, 1000, u), (paid, p3, 100, u);
  select jsonb_agg(to_jsonb(x) order by x.id) into before from job_payments x;

  -- the app calls it as the server's role
  set local role service_role;
  -- V1 only asking writes nothing
  r := void_job_invoice_keep_money(o1, a, null, 'x', u);
  assert (r->>'on_invoice_cents')::int = 6000 and (select status from job_invoices where id = a) = 'partially_paid' and (select count(*) from invoice_payments where invoice_id = a) = 3, 'V1 ask';
  -- V2 refusals write nothing: another company, a different amount, no reason, a draft invoice
  ok := false; begin perform void_job_invoice_keep_money(o2, a, 6000, 'x', u); exception when no_data_found then ok := true; end; assert ok, 'V2 other company';
  ok := false; begin perform void_job_invoice_keep_money(o1, a, 5000, 'x', u); exception when raise_exception then ok := sqlerrm = 'invoice_changed'; end; assert ok, 'V2 amount changed';
  ok := false; begin perform void_job_invoice_keep_money(o1, a, 6000, '  ', u); exception when invalid_parameter_value then ok := true; end; assert ok, 'V2 reason';
  ok := false; begin perform void_job_invoice_keep_money(o1, draft, 0, 'x', u); exception when raise_exception then ok := true; end; assert ok, 'V2 draft';
  assert (select count(*) from invoice_payments) = 5 and (select count(*) from production_job_changes) = 0, 'V2 nothing written';
  -- V3 the void: links gone, invoice void, payments and the other invoice untouched, links kept in the history row
  r := void_job_invoice_keep_money(o1, a, 6000, 'Wrong invoice', u);
  assert r->>'status' = 'void' and (select status = 'void' and void_reason = 'Wrong invoice' and voided_at is not null from job_invoices where id = a), 'V3 void';
  assert (select count(*) from invoice_payments where invoice_id = a) = 0 and (select sum(applied_cents) from invoice_payments where invoice_id = b) = 1000, 'V3 links';
  assert (select jsonb_agg(to_jsonb(x) order by x.id) from job_payments x) = before, 'V3 payments untouched';
  assert (select org_id = o1 and job_id = j and changed_by = u and source = 'billing' and note = 'Wrong invoice' and jsonb_array_length(changes->0->'links') = 3 and changes->0->>'old' = '$60.00 on INV-A' from production_job_changes), 'V3 history';
  -- V4 the same tap again
  r := void_job_invoice_keep_money(o1, a, 6000, 'Wrong invoice', u);
  assert (r->>'already_void')::boolean and (select count(*) from production_job_changes) = 1, 'V4 repeat';
  reset role;
  -- V5 fully paid, by job kind: by the hour and lot work are refused (asking too), fixed price goes through
  update production_jobs set billing_mode = 'time_materials' where id = j; set local role service_role;
  ok := false; begin perform void_job_invoice_keep_money(o1, paid, null, 'x', u); exception when raise_exception then ok := sqlerrm = 'paid_not_fixed_price'; end; assert ok, 'V5 by the hour, asking';
  ok := false; begin perform void_job_invoice_keep_money(o1, paid, 100, 'x', u); exception when raise_exception then ok := sqlerrm = 'paid_not_fixed_price'; end; assert ok, 'V5 by the hour';
  reset role; update production_jobs set billing_mode = 'fixed' where id = j; insert into lot_work_lines (job_id) values (j); set local role service_role;
  ok := false; begin perform void_job_invoice_keep_money(o1, paid, 100, 'x', u); exception when raise_exception then ok := sqlerrm = 'paid_not_fixed_price'; end; assert ok, 'V5 lot work';
  reset role; delete from lot_work_lines; update job_invoices set paid_outside_cents = 50 where id in (paid, b); set local role service_role;
  -- V6 partly paid before an import: refused whatever its status
  ok := false; begin perform void_job_invoice_keep_money(o1, paid, 100, 'x', u); exception when raise_exception then ok := sqlerrm = 'paid_before_import'; end; assert ok, 'V6 paid';
  ok := false; begin perform void_job_invoice_keep_money(o1, b, 1000, 'x', u); exception when raise_exception then ok := sqlerrm = 'paid_before_import'; end; assert ok, 'V6 partly paid';
  assert (select status from job_invoices where id = paid) = 'paid' and (select count(*) from invoice_payments where invoice_id in (paid, b)) = 2, 'V5 V6 nothing written';
  reset role; update job_invoices set paid_outside_cents = null; set local role service_role;
  assert (void_job_invoice_keep_money(o1, paid, null, 'x', u)->>'on_invoice_cents')::int = 100, 'V5 paid asks';
  r := void_job_invoice_keep_money(o1, paid, 100, 'Paid the wrong one', u);
  assert r->>'status' = 'void' and (select status from job_invoices where id = paid) = 'void' and (select count(*) from invoice_payments where invoice_id = paid) = 0, 'V5 fixed price paid';
  assert (select jsonb_agg(to_jsonb(x) order by x.id) from job_payments x) = before, 'V5 payments untouched';
  reset role;
  assert not has_function_privilege('authenticated', 'public.void_job_invoice_keep_money(uuid, uuid, integer, text, uuid)', 'execute') and not has_function_privilege('anon', 'public.void_job_invoice_keep_money(uuid, uuid, integer, text, uuid)', 'execute'), 'V7 server only';
  raise notice 'REPORT: all assertions passed';
end $t$;
