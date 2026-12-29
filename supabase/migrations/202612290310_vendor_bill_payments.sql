-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (the bills card stays hidden).
--
-- Trade bills for home builders: when a vendor bill is due, whether it is OK to pay, what was paid on it, what is held back.
--
-- IN PLAIN WORDS
--   1. Vendor bills (purchase_order_bills) get blank fields: due date, OK to pay (when and by whom), amount held back, cost code,
--      the waiver file, the draw it waits on, and a version number so two people never overwrite each other.
--   2. One new empty list, vendor_bill_payments: each payment a person RECORDS on a bill (date, amount, how, check number), or a
--      vendor credit used on it. A payment taken off stays in the list, marked.
--   3. Functions that write them, one step at a time per bill, each leaving a line in the job's history, and one that lists the bills due.
-- EXISTING DATA: no value is changed or filled in. Every existing bill starts with no due date, not marked OK to pay, nothing held and
--   nothing recorded as paid.
-- WHAT IT NEVER DOES: move money, keep books, write a cost line's amount, or touch commission, sale amount, customer payments, payroll or
--   QuickBooks. A bill's cost still counts once, when the bill is recorded, exactly as now. Marking it paid adds no cost.
--
-- OK to pay, waiting on a draw and paid are three separate facts: none of them sets or needs another.
-- waits_on_line_id holds a job_funding_lines id (migration 202612290100). No foreign key on purpose: the two updates may run in either
-- order. Once both are live, a later small update can add it.
-- ACCESS: row level security on, no policies, browser roles revoked: server only, like purchase_order_bills.
-- ROLLBACK: supabase/rollbacks/202612290310_vendor_bill_payments.rollback.sql

begin;
set local lock_timeout = '5s';

alter table public.purchase_order_bills
  add column if not exists due_date date null,
  add column if not exists ok_to_pay_at timestamptz null,
  add column if not exists ok_to_pay_by uuid null references public.users(id) on delete set null,
  add column if not exists held_amount numeric(12,2) not null default 0,
  add column if not exists cost_code text null,
  add column if not exists waits_on_line_id uuid null,
  add column if not exists waiver_document_id uuid null references public.documents(id) on delete set null,
  add column if not exists version integer not null default 1;

do $$ begin
  alter table public.purchase_order_bills add constraint purchase_order_bills_held_check check (held_amount >= 0 and held_amount <= amount) not valid;
exception when duplicate_object then null; end $$;

create index if not exists idx_po_bills_due on public.purchase_order_bills (org_id, due_date) where status = 'active' and not is_credit and due_date is not null;

create table if not exists public.vendor_bill_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  bill_id uuid not null references public.purchase_order_bills(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null,
  method text not null check (method in ('check', 'ach', 'card', 'cash', 'other', 'credit')),
  check_number text null check (check_number is null or char_length(check_number) <= 40),
  note text null check (note is null or char_length(note) <= 300),
  -- method 'credit': the vendor credit (a bill row with is_credit) used here instead of money.
  credit_bill_id uuid null references public.purchase_order_bills(id) on delete cascade,
  client_key text not null check (char_length(client_key) between 8 and 64),
  created_by uuid null references public.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  voided_at timestamptz null,
  voided_by uuid null references public.users(id) on delete set null,
  check ((method = 'credit') = (credit_bill_id is not null)),
  unique (bill_id, client_key)
);
create index if not exists vendor_bill_payments_bill on public.vendor_bill_payments (org_id, bill_id);
create index if not exists vendor_bill_payments_credit on public.vendor_bill_payments (credit_bill_id) where credit_bill_id is not null;
alter table public.vendor_bill_payments enable row level security;
revoke all on public.vendor_bill_payments from public, anon, authenticated;
grant select, insert, update, delete on public.vendor_bill_payments to service_role;
comment on table public.vendor_bill_payments is 'Payments a person recorded on a vendor bill. A record only: the CRM moves no money. Written only by record_vendor_bill_payment / void_vendor_bill_payment.';

-- What is settled on a bill, or used of a credit.
create or replace function public.vendor_bill_settled(p_bill uuid) returns numeric language sql stable set search_path = public, pg_temp as $$
  select coalesce(sum(amount), 0) from public.vendor_bill_payments where voided_at is null and (bill_id = p_bill or credit_bill_id = p_bill);
$$;

-- One line of job history. Shown only to people who may see the job's money (lib/job-changes.ts JOB_MONEY_FIELDS).
create or replace function public.vendor_bill_log(p_bill public.purchase_order_bills, p_user uuid, p_what text, p_old text, p_new text) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_vendor text;
begin
  if p_bill.job_id is null then return; end if;
  select name into v_vendor from public.vendors where id = p_bill.vendor_id;
  insert into public.production_job_changes (org_id, job_id, changed_by, source, changes)
  values (p_bill.org_id, p_bill.job_id, p_user, 'billing', jsonb_build_array(jsonb_build_object(
    'field', 'vendor_bill', 'label', left(coalesce(v_vendor, 'Vendor') || ' bill' || coalesce(' #' || p_bill.bill_number, '') || ': ' || p_what, 160), 'old', p_old, 'new', p_new)));
end $$;

create or replace function public.vendor_bill_lock(p_org uuid, p_bill uuid) returns public.purchase_order_bills
language plpgsql set search_path = public, pg_temp as $$
declare v public.purchase_order_bills%rowtype;
begin
  select * into v from public.purchase_order_bills where id = p_bill and org_id = p_org for update;
  if not found then raise exception 'bill_not_found' using errcode = 'P0002'; end if;
  if v.status <> 'active' then raise exception 'bill_void' using errcode = 'P0001'; end if;
  return v;
end $$;

-- Changes the facts on one bill. Only the keys in p_patch change. p_version = the bill as the person saw it.
create or replace function public.set_vendor_bill(p_org uuid, p_user uuid, p_bill uuid, p_version integer, p_patch jsonb) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.purchase_order_bills%rowtype;
  n public.purchase_order_bills%rowtype;
begin
  v := public.vendor_bill_lock(p_org, p_bill);
  if v.version <> p_version then raise exception 'bill_changed' using errcode = 'P0001'; end if;
  n := v;
  if p_patch ? 'due_date' then n.due_date := (p_patch->>'due_date')::date; end if;
  if p_patch ? 'cost_code' then n.cost_code := nullif(p_patch->>'cost_code', ''); end if;
  if p_patch ? 'waits_on_line_id' then n.waits_on_line_id := (p_patch->>'waits_on_line_id')::uuid; end if;
  if p_patch ? 'waiver_document_id' then n.waiver_document_id := (p_patch->>'waiver_document_id')::uuid; end if;
  if p_patch ? 'held_amount' then
    n.held_amount := round((p_patch->>'held_amount')::numeric, 2);
    if v.is_credit and n.held_amount <> 0 then raise exception 'is_credit' using errcode = 'P0001'; end if;
    if n.held_amount is null or n.held_amount < 0 or n.held_amount > v.amount - public.vendor_bill_settled(v.id) then raise exception 'held_too_much' using errcode = 'P0001'; end if;
  end if;
  if p_patch ? 'ok_to_pay' then
    if v.is_credit then raise exception 'is_credit' using errcode = 'P0001'; end if;
    if (p_patch->>'ok_to_pay')::boolean then
      if v.ok_to_pay_at is null then n.ok_to_pay_at := now(); n.ok_to_pay_by := p_user; end if;
    else n.ok_to_pay_at := null; n.ok_to_pay_by := null; end if;
  end if;
  if n is not distinct from v then return jsonb_build_object('changed', false, 'version', v.version); end if;

  update public.purchase_order_bills set due_date = n.due_date, cost_code = n.cost_code, waits_on_line_id = n.waits_on_line_id, waiver_document_id = n.waiver_document_id,
    held_amount = n.held_amount, ok_to_pay_at = n.ok_to_pay_at, ok_to_pay_by = n.ok_to_pay_by, version = v.version + 1 where id = v.id;
  -- The bill's one cost line follows its code. Its amount, type and date are never touched, so cost and profit stay as they are.
  if n.cost_code is distinct from v.cost_code and v.cost_line_id is not null then
    update public.job_cost_lines set cost_code = n.cost_code where id = v.cost_line_id and org_id = p_org;
  end if;

  if n.due_date is distinct from v.due_date then perform public.vendor_bill_log(v, p_user, 'due', to_char(v.due_date, 'FMMon FMDD, YYYY'), to_char(n.due_date, 'FMMon FMDD, YYYY')); end if;
  if (n.ok_to_pay_at is null) <> (v.ok_to_pay_at is null) then perform public.vendor_bill_log(v, p_user, 'OK to pay', case when v.ok_to_pay_at is null then 'No' else 'Yes' end, case when n.ok_to_pay_at is null then 'No' else 'Yes' end); end if;
  if n.held_amount <> v.held_amount then perform public.vendor_bill_log(v, p_user, 'held back', to_char(v.held_amount, 'FM$999,999,990.00'), to_char(n.held_amount, 'FM$999,999,990.00')); end if;
  if n.cost_code is distinct from v.cost_code then perform public.vendor_bill_log(v, p_user, 'cost code', v.cost_code, n.cost_code); end if;
  if n.waits_on_line_id is distinct from v.waits_on_line_id then perform public.vendor_bill_log(v, p_user, 'waits on', case when v.waits_on_line_id is null then null else coalesce(p_patch->>'waits_on_was', 'A draw') end, case when n.waits_on_line_id is null then null else coalesce(p_patch->>'waits_on_label', 'A draw') end); end if;
  if n.waiver_document_id is distinct from v.waiver_document_id then perform public.vendor_bill_log(v, p_user, 'waiver', case when v.waiver_document_id is null then 'Missing' else 'On file' end, case when n.waiver_document_id is null then 'Missing' else 'On file' end); end if;
  return jsonb_build_object('changed', true, 'version', v.version + 1);
end $$;

-- Records a payment (or a vendor credit used). The same p_key and the same payment twice records once; the same p_key with
-- anything changed, or for a payment since taken off, is refused. Never more than the bill still owes less what is held.
create or replace function public.record_vendor_bill_payment(p_org uuid, p_user uuid, p_bill uuid, p_amount numeric, p_paid_on date, p_method text, p_check text, p_note text, p_key text, p_credit_bill uuid default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v public.purchase_order_bills%rowtype;
  c public.purchase_order_bills%rowtype;
  v_amount numeric(12,2) := round(p_amount, 2);
  v_was public.vendor_bill_payments%rowtype;
  v_id uuid;
  v_open numeric;
begin
  -- Two bills are always locked in the same order, so two people never wait on each other for good.
  if p_credit_bill is not null and p_credit_bill < p_bill then c := public.vendor_bill_lock(p_org, p_credit_bill); end if;
  v := public.vendor_bill_lock(p_org, p_bill);
  if p_credit_bill is not null and p_credit_bill >= p_bill then c := public.vendor_bill_lock(p_org, p_credit_bill); end if;

  select * into v_was from public.vendor_bill_payments where bill_id = p_bill and client_key = p_key;
  if found then
    -- The very same payment again is already recorded. Anything else under this key was never saved, so it never answers "recorded".
    if v_was.voided_at is not null then raise exception 'payment_taken_off' using errcode = 'P0001'; end if;
    if (v_was.amount, v_was.paid_on, v_was.method, v_was.check_number, v_was.note, v_was.credit_bill_id) is distinct from (v_amount, p_paid_on, p_method, nullif(btrim(p_check), ''), nullif(btrim(p_note), ''), p_credit_bill) then
      raise exception 'payment_differs' using errcode = 'P0001';
    end if;
    return jsonb_build_object('id', v_was.id, 'again', true);
  end if;

  if v.is_credit then raise exception 'is_credit' using errcode = 'P0001'; end if;
  if v_amount is null or v_amount <= 0 or p_paid_on is null then raise exception 'bad_payment' using errcode = '22023'; end if;
  if (p_method = 'credit') <> (p_credit_bill is not null) then raise exception 'bad_payment' using errcode = '22023'; end if;
  v_open := v.amount - public.vendor_bill_settled(v.id) - v.held_amount;
  if v_amount > v_open then raise exception 'over_open' using errcode = 'P0001', detail = v_open::text; end if;
  if p_credit_bill is not null then
    if not c.is_credit or c.vendor_id <> v.vendor_id or c.job_id is distinct from v.job_id then raise exception 'bad_credit' using errcode = 'P0001'; end if;
    if v_amount > c.amount - public.vendor_bill_settled(c.id) then raise exception 'over_credit' using errcode = 'P0001', detail = (c.amount - public.vendor_bill_settled(c.id))::text; end if;
  end if;

  insert into public.vendor_bill_payments (org_id, bill_id, amount, paid_on, method, check_number, note, credit_bill_id, client_key, created_by)
  values (p_org, p_bill, v_amount, p_paid_on, p_method, nullif(btrim(p_check), ''), nullif(btrim(p_note), ''), p_credit_bill, p_key, p_user) returning id into v_id;
  update public.purchase_order_bills set version = version + 1 where id in (p_bill, p_credit_bill);
  perform public.vendor_bill_log(v, p_user, case when p_method = 'credit' then 'vendor credit used' else 'payment recorded' end, null,
    to_char(v_amount, 'FM$999,999,990.00') || ' on ' || to_char(p_paid_on, 'FMMon FMDD, YYYY') || coalesce(', check ' || nullif(btrim(p_check), ''), ''));
  return jsonb_build_object('id', v_id, 'again', false);
end $$;

-- Takes a recorded payment off (it was entered by mistake). The row stays, marked. Twice does nothing more.
create or replace function public.void_vendor_bill_payment(p_org uuid, p_user uuid, p_bill uuid, p_payment uuid) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.purchase_order_bills%rowtype;
  p public.vendor_bill_payments%rowtype;
begin
  v := public.vendor_bill_lock(p_org, p_bill);
  select * into p from public.vendor_bill_payments where id = p_payment and bill_id = p_bill and org_id = p_org for update;
  if not found then raise exception 'payment_not_found' using errcode = 'P0002'; end if;
  if p.voided_at is not null then return jsonb_build_object('changed', false); end if;
  update public.vendor_bill_payments set voided_at = now(), voided_by = p_user where id = p.id;
  update public.purchase_order_bills set version = version + 1 where id in (p_bill, p.credit_bill_id);
  perform public.vendor_bill_log(v, p_user, 'payment taken off', to_char(p.amount, 'FM$999,999,990.00') || ' on ' || to_char(p.paid_on, 'FMMon FMDD, YYYY'), null);
  return jsonb_build_object('changed', true);
end $$;

-- A bill (or credit) with a live payment cannot be voided: take the payment off first. The row lock makes this hold against a payment
-- being recorded at the same moment.
create or replace function public.vendor_bill_void_guard() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.vendor_bill_payments where voided_at is null and (bill_id = new.id or credit_bill_id = new.id)) then
    raise exception 'bill_has_payments' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists vendor_bill_void_guard on public.purchase_order_bills;
create trigger vendor_bill_void_guard before update of status on public.purchase_order_bills
  for each row when (new.status = 'void' and old.status is distinct from 'void') execute function public.vendor_bill_void_guard();

-- Today's list: bills still owed whose due date is p_through or earlier, oldest first. A read only.
create or replace function public.vendor_bills_due(p_org uuid, p_through date) returns table (
  id uuid, job_id uuid, job_number text, address_text text, customer_name text, vendor_name text, bill_number text, due_date date, open_cents bigint, ok_to_pay boolean, waits_on_draw boolean)
language sql stable set search_path = public, pg_temp as $$
  select b.id, b.job_id, j.job_number, j.address_text, c.name, v.name, b.bill_number, b.due_date, (x.open * 100)::bigint, b.ok_to_pay_at is not null, b.waits_on_line_id is not null
  from public.purchase_order_bills b
  join public.production_jobs j on j.id = b.job_id
  left join public.customers c on c.id = j.customer_id
  left join public.vendors v on v.id = b.vendor_id
  cross join lateral (select b.amount - b.held_amount - public.vendor_bill_settled(b.id) as open) x
  where b.org_id = p_org and b.status = 'active' and not b.is_credit and b.due_date <= p_through and x.open > 0
  order by b.due_date, b.created_at, b.id;
$$;

revoke all on function public.vendor_bill_settled(uuid) from public, anon, authenticated;
revoke all on function public.vendor_bill_log(public.purchase_order_bills, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.vendor_bill_lock(uuid, uuid) from public, anon, authenticated;
revoke all on function public.set_vendor_bill(uuid, uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.record_vendor_bill_payment(uuid, uuid, uuid, numeric, date, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.void_vendor_bill_payment(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.vendor_bill_void_guard() from public, anon, authenticated;
revoke all on function public.vendor_bills_due(uuid, date) from public, anon, authenticated;
grant execute on function public.vendor_bills_due(uuid, date) to service_role;
grant execute on function public.vendor_bill_settled(uuid) to service_role;
grant execute on function public.vendor_bill_log(public.purchase_order_bills, uuid, text, text, text) to service_role;
grant execute on function public.vendor_bill_lock(uuid, uuid) to service_role;
grant execute on function public.set_vendor_bill(uuid, uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.record_vendor_bill_payment(uuid, uuid, uuid, numeric, date, text, text, text, text, uuid) to service_role;
grant execute on function public.void_vendor_bill_payment(uuid, uuid, uuid, uuid) to service_role;

commit;
