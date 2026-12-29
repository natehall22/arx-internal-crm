-- PREPARED, NOT APPLIED: waits for Nathan's yes. The app works without it (the Supplier bills page says it is not ready yet; the bills
-- on a job work as before).
--
-- Supplier bills page, step 1: a bill can be typed in without a purchase order, and can be the paper for a cost already on the job.
--
-- IN PLAIN WORDS
--   1. A bill may have no purchase order (today it must have one).
--   2. A bill remembers the cost it was matched to, as that cost was before, so taking the bill off puts it back; and what was on the form
--      that made it, so one form is one bill.
--   3. A supplier can have payment terms: so many days after the bill, or a day of the next month. They only fill in a due date.
--   4. Functions: enter a bill, void one, save a supplier's terms, find a bill by its number, and list bills for the page.
-- EXISTING DATA: no row is changed or filled in. Every bill keeps its order; no supplier has terms until a person saves them.
-- A bill and its cost are saved together or not at all. The cost row comes from the app's one cost writer (lib/job-cost-ledger.ts
-- costLineRow); this file decides nothing about it.
-- WHAT IT NEVER DOES: move money, change a cost payroll approved, or touch commission, customer payments or QuickBooks.
-- ACCESS: like its neighbours. The tables keep row level security with no policies; every function is for the server only.
-- ROLLBACK: supabase/rollbacks/202612290520_all_bills.rollback.sql (refuses while live matched bills exist)

begin;
set local lock_timeout = '5s';

alter table public.purchase_order_bills alter column supplier_order_id drop not null;
alter table public.purchase_order_bills
  add column if not exists tied_cost jsonb null,
  add column if not exists entered_as jsonb null;
comment on column public.purchase_order_bills.tied_cost is 'Set when the bill was matched to a cost already on the job: that cost as it was before (line_id, amount, cost_code, vendor_id). Voiding the bill puts it back. part = true: the bill took only part of that cost and has a cost of its own. Null = the bill made its own cost.';
comment on column public.purchase_order_bills.entered_as is 'What was on the Supplier bills form that saved it. The same form again answers with this bill only when it says exactly the same.';

alter table public.vendors
  add column if not exists bill_due_days integer null,
  add column if not exists bill_due_day integer null;
do $$ begin
  alter table public.vendors add constraint vendors_bill_terms_check check (
    (bill_due_days is null or bill_due_days between 0 and 365) and (bill_due_day is null or bill_due_day between 1 and 31) and (bill_due_days is null or bill_due_day is null));
exception when duplicate_object then null; end $$;
comment on column public.vendors.bill_due_days is 'Bills are due this many days after the bill date. Only fills in a due date.';
comment on column public.vendors.bill_due_day is 'Bills are due on this day of the month after the bill date (31 = the last day).';

-- One form = one bill, also with no order (with an order, uq_po_bills_client_key already says so).
create unique index if not exists uq_po_bills_client_key_no_order on public.purchase_order_bills (org_id, client_key) where supplier_order_id is null and client_key is not null;
create index if not exists idx_po_bills_vendor on public.purchase_order_bills (org_id, vendor_id) where status = 'active';

-- An invoice number as people compare it: letters and digits only, no zeros in front of a number (00123 = 123, INV-055 = inv55).
create or replace function public.vendor_bill_number_key(p_number text) returns text language sql immutable set search_path = public, pg_temp as $$
  select lower(regexp_replace(regexp_replace(coalesce(p_number, ''), '(^|[^0-9])0+([0-9])', '\1\2', 'g'), '[^a-zA-Z0-9]', '', 'g'));
$$;

-- The live bill (or credit) with this supplier's invoice number. exact = the same but for capitals, spaces and a #; otherwise only nearly the
-- same, and never one of p_not (the person said it is another bill).
create or replace function public.find_vendor_bill(p_org uuid, p_vendor uuid, p_number text, p_not uuid[] default '{}') returns table (id uuid, exact boolean) language sql stable set search_path = public, pg_temp as $$
  select b.id, x.exact from public.purchase_order_bills b
  cross join lateral (select lower(regexp_replace(b.bill_number, '[\s#]', '', 'g')) = lower(regexp_replace(p_number, '[\s#]', '', 'g')) as exact) x
  where b.org_id = p_org and b.vendor_id = p_vendor and b.status = 'active' and b.bill_number is not null
    and public.vendor_bill_number_key(p_number) <> '' and public.vendor_bill_number_key(b.bill_number) = public.vendor_bill_number_key(p_number)
    and (x.exact or not b.id = any (p_not))
  order by x.exact desc, b.created_at, b.id limit 1;
$$;

-- Saves one bill on one job, whole or not at all: the bill, and either its own new cost (p_cost) or the match to a cost already there
-- (p_tie, with p_tie_amount = that cost as the person saw it). p_part = the bill is only part of that cost: it gets a cost of its own, of the
-- same kind, and the cost that was there drops by as much, so the job's total stays. The same p_key again answers with the bill already saved.
-- p_not = bills and costs the person said this is not. p_po_billed = what was billed on the order when they were asked about going over it.
create or replace function public.enter_vendor_bill(p_org uuid, p_user uuid, p_key text, p_bill jsonb, p_cost jsonb, p_tie uuid default null, p_tie_amount numeric default null, p_part boolean default false, p_not uuid[] default '{}', p_po_billed numeric default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v_vendor uuid := (p_bill->>'vendor_id')::uuid;
  v_job uuid := (p_bill->>'job_id')::uuid;
  v_order uuid := (p_bill->>'supplier_order_id')::uuid;
  v_number text := nullif(btrim(p_bill->>'bill_number'), '');
  v_amount numeric(12,2) := round((p_bill->>'amount')::numeric, 2);
  v_part boolean := p_tie is not null and coalesce(p_part, false);
  v_was public.purchase_order_bills%rowtype;
  v public.purchase_order_bills%rowtype;
  o public.supplier_orders%rowtype;
  l public.job_cost_lines%rowtype;
  f record;
  v_same uuid;
  v_line uuid;
begin
  if p_key is null or char_length(p_key) not between 8 and 64 or v_amount is null or v_amount <= 0 or v_job is null then raise exception 'bad_bill' using errcode = '22023'; end if;
  -- One form at a time, then one supplier's bills one after another, so the same bill typed twice at once is seen.
  perform pg_advisory_xact_lock(hashtext('vendor-bill-form:' || p_org::text || ':' || p_key));
  perform pg_advisory_xact_lock(hashtext('vendor-bill:' || p_org::text || ':' || v_vendor::text));

  select * into v_was from public.purchase_order_bills where org_id = p_org and client_key = p_key limit 1;
  if found then
    if v_was.status <> 'active' then raise exception 'bill_taken_off' using errcode = 'P0001'; end if;
    if v_was.entered_as is distinct from p_bill->'entered_as' or (p_tie is not null and (v_was.tied_cost->>'line_id')::uuid is distinct from p_tie) then raise exception 'bill_differs' using errcode = 'P0001'; end if;
    return jsonb_build_object('id', v_was.id, 'cost_line_id', v_was.cost_line_id, 'order_id', v_was.supplier_order_id, 'again', true);
  end if;

  perform 1 from public.vendors where id = v_vendor and org_id = p_org and deleted_at is null;
  if not found then raise exception 'supplier_gone' using errcode = 'P0002'; end if;
  perform 1 from public.production_jobs where id = v_job and org_id = p_org for key share;
  if not found then raise exception 'job_gone' using errcode = 'P0002'; end if;
  if v_order is not null then
    select * into o from public.supplier_orders where id = v_order and org_id = p_org for update;
    if not found or o.job_id is distinct from v_job or o.vendor_id <> v_vendor or o.kind <> 'general' or o.first_sent_at is null or o.cancelled_at is not null
      or (select coalesce(sum(case when is_credit then -amount else amount end), 0) from public.purchase_order_bills where supplier_order_id = v_order and status = 'active') is distinct from p_po_billed then
      raise exception 'order_changed' using errcode = 'P0001';
    end if;
  end if;
  -- Saved by somebody else since the person was asked: look (and ask) again.
  if v_number is not null then
    select * into f from public.find_vendor_bill(p_org, v_vendor, v_number, p_not);
    if found then raise exception 'look_again' using errcode = 'P0001'; end if;
  end if;
  select b.id into v_same from public.purchase_order_bills b where b.org_id = p_org and b.vendor_id = v_vendor and b.job_id = v_job and b.status = 'active' and not b.is_credit
    and b.amount = v_amount and (b.bill_number is null or v_number is null) and not b.id = any (p_not) limit 1;
  if v_same is not null and p_tie is null then raise exception 'look_again' using errcode = 'P0001'; end if;

  if p_tie is not null then
    select * into l from public.job_cost_lines where id = p_tie and org_id = p_org and job_id = v_job for update;
    if not found or l.status <> 'active' or l.deleted_at is not null or l.amount <= 0 or l.source in ('vendor_bill', 'time_entries', 'dealer_fee_sync') then raise exception 'cost_gone' using errcode = 'P0001'; end if;
    if l.purchase_order_bill_id is not null then raise exception 'cost_taken' using errcode = 'P0001'; end if;
    if l.amount is distinct from round(p_tie_amount, 2) then raise exception 'cost_changed' using errcode = 'P0001'; end if;
    if l.amount <> v_amount and l.approved then raise exception 'cost_approved' using errcode = 'P0001', detail = l.amount::text; end if;
    if v_part and v_amount >= l.amount then raise exception 'bad_part' using errcode = '22023'; end if;
  end if;
  -- The cost comes from the app's one cost writer. It must be this bill's, and as every bill's cost is born.
  if (p_tie is null or v_part) and (p_cost is null or (p_cost->>'org_id')::uuid is distinct from p_org or (p_cost->>'job_id')::uuid is distinct from v_job or (p_cost->>'vendor_id')::uuid is distinct from v_vendor
    or (p_cost->>'amount')::numeric is distinct from v_amount or p_cost->>'source' is distinct from 'vendor_bill' or p_cost->>'status' is distinct from 'active'
    or (p_cost->>'approved')::boolean is distinct from false or (p_cost->>'deduct_from_commission_base')::boolean is distinct from false) then
    raise exception 'bad_cost' using errcode = '22023';
  end if;

  insert into public.purchase_order_bills (org_id, supplier_order_id, vendor_id, job_id, bill_number, bill_date, due_date, amount, cost_type, cost_code, client_key, created_by, entered_as, tied_cost)
  values (p_org, v_order, v_vendor, v_job, v_number, (p_bill->>'bill_date')::date, (p_bill->>'due_date')::date, v_amount,
    case when p_tie is null then p_bill->>'cost_type' else l.cost_type end, case when p_tie is null then p_bill->>'cost_code' else l.cost_code end, p_key, p_user, p_bill->'entered_as',
    case when p_tie is null then null else jsonb_build_object('line_id', l.id, 'amount', l.amount, 'cost_code', l.cost_code, 'vendor_id', l.vendor_id) || case when v_part then '{"part": true}'::jsonb else '{}'::jsonb end end)
  returning * into v;

  if p_tie is not null and not v_part then
    v_line := l.id;
    update public.job_cost_lines set purchase_order_bill_id = v.id, amount = v_amount, vendor_id = coalesce(vendor_id, v_vendor) where id = l.id;
  else
    if v_part then update public.job_cost_lines set amount = amount - v_amount where id = l.id; end if;
    insert into public.job_cost_lines (org_id, job_id, purchase_order_bill_id, description, vendor_id, source, amount, cost_type, status, incurred_on, created_by, cost_code, approved, deduct_from_commission_base)
    values (p_org, v_job, v.id, p_cost->>'description', v_vendor, (p_cost->>'source')::public.job_cost_line_source, (p_cost->>'amount')::numeric, v.cost_type, p_cost->>'status', (p_cost->>'incurred_on')::date, p_user,
      v.cost_code, (p_cost->>'approved')::boolean, (p_cost->>'deduct_from_commission_base')::boolean)
    returning id into v_line;
  end if;
  update public.purchase_order_bills set cost_line_id = v_line where id = v.id;

  perform public.vendor_bill_log(v, p_user, 'entered', null, to_char(v_amount, 'FM$999,999,990.00'));
  if p_tie is not null and l.amount <> v_amount then perform public.vendor_bill_log(v, p_user, 'cost on the job', to_char(l.amount, 'FM$999,999,990.00'), to_char(case when v_part then l.amount - v_amount else v_amount end, 'FM$999,999,990.00')); end if;
  return jsonb_build_object('id', v.id, 'cost_line_id', v_line, 'order_id', v_order, 'again', false);
end $$;

-- Voids a bill (entered by mistake). Its own cost comes off the job; a cost it was matched to goes back to what it was, except a part
-- somebody has changed since; a cost it took a part of gets that part back. Twice does nothing more. Refused while a payment is on the bill (vendor_bill_void_guard).
create or replace function public.void_vendor_bill(p_org uuid, p_user uuid, p_bill uuid) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare
  v public.purchase_order_bills%rowtype;
  l public.job_cost_lines%rowtype;
  v_back numeric(12,2);
begin
  select * into v from public.purchase_order_bills where id = p_bill and org_id = p_org for update;
  if not found then raise exception 'bill_not_found' using errcode = 'P0002'; end if;
  if v.status = 'void' then return jsonb_build_object('changed', false, 'order_id', v.supplier_order_id); end if;
  update public.purchase_order_bills set status = 'void', voided_at = now(), voided_by = p_user, version = version + 1 where id = v.id;
  select * into l from public.job_cost_lines where id = v.cost_line_id and org_id = p_org for update;
  if found and (v.tied_cost is null or v.tied_cost ? 'part') then
    update public.job_cost_lines set status = 'archived', deleted_at = now(), deleted_by = p_user where id = l.id and status <> 'archived';
    if v.tied_cost ? 'part' then
      select * into l from public.job_cost_lines where id = (v.tied_cost->>'line_id')::uuid and org_id = p_org and status = 'active' for update;
      if found and l.purchase_order_bill_id is not null then
        -- Another bill is now the bill for what was left: the part goes back to the cost as it will be when that bill is voided.
        update public.purchase_order_bills set tied_cost = jsonb_set(tied_cost, '{amount}', to_jsonb((tied_cost->>'amount')::numeric + v.amount)) where id = l.purchase_order_bill_id;
      elsif found then
        update public.job_cost_lines set amount = amount + v.amount, approved = false, approved_by = null, approved_at = null where id = l.id;
      end if;
    end if;
  elsif found and l.purchase_order_bill_id = v.id then
    v_back := case when l.amount = v.amount then (v.tied_cost->>'amount')::numeric else l.amount end;
    update public.job_cost_lines set
      purchase_order_bill_id = null, amount = v_back,
      vendor_id = case when l.vendor_id is not distinct from v.vendor_id then (v.tied_cost->>'vendor_id')::uuid else l.vendor_id end,
      cost_code = case when l.cost_code is not distinct from v.cost_code then v.tied_cost->>'cost_code' else l.cost_code end,
      -- An approval is for the amount on screen: a new amount goes back for review, as for any other cost.
      approved = case when v_back <> l.amount then false else l.approved end,
      approved_by = case when v_back <> l.amount then null else l.approved_by end,
      approved_at = case when v_back <> l.amount then null else l.approved_at end
    where id = l.id;
  end if;
  perform public.vendor_bill_log(v, p_user, 'voided', to_char(v.amount, 'FM$999,999,990.00'), null);
  return jsonb_build_object('changed', true, 'order_id', v.supplier_order_id);
end $$;

-- A supplier's payment terms (both null = none), with a line in the supplier's change log.
create or replace function public.set_vendor_bill_terms(p_org uuid, p_user uuid, p_vendor uuid, p_days integer, p_day integer) returns jsonb
language plpgsql set search_path = public, pg_temp as $$
declare v public.vendors%rowtype;
begin
  select * into v from public.vendors where id = p_vendor and org_id = p_org and deleted_at is null for update;
  if not found then raise exception 'supplier_gone' using errcode = 'P0002'; end if;
  if v.bill_due_days is not distinct from p_days and v.bill_due_day is not distinct from p_day then return jsonb_build_object('changed', false); end if;
  update public.vendors set bill_due_days = p_days, bill_due_day = p_day where id = v.id;
  insert into public.supplier_audit_log (org_id, vendor_id, action, changed_by, changes) values (p_org, v.id, 'updated', p_user, jsonb_build_array(jsonb_build_object('field', 'bill_terms', 'label', 'Bills due',
    'old', case when v.bill_due_days is not null then v.bill_due_days || ' days after the bill' when v.bill_due_day is not null then 'day ' || v.bill_due_day || ' of the next month' end,
    'new', case when p_days is not null then p_days || ' days after the bill' when p_day is not null then 'day ' || p_day || ' of the next month' end)));
  return jsonb_build_object('changed', true);
end $$;

-- The page's list: every live bill still owed on, or a credit with something left (p_paid false); or the settled ones (p_paid true).
-- A read only. Bills on a visit's order are here too.
create or replace function public.vendor_bill_list(p_org uuid, p_paid boolean) returns table (
  id uuid, vendor_id uuid, vendor_name text, bill_number text, bill_date date, due_date date, amount numeric, held_amount numeric, settled numeric, is_credit boolean, ok_to_pay boolean, waits_on_draw boolean, created_at timestamptz,
  job_id uuid, job_number text, job_customer_id uuid, job_customer text, job_address text, visit_id uuid, visit_number text, visit_customer_id uuid, visit_customer text)
language sql stable set search_path = public, pg_temp as $$
  select b.id, b.vendor_id, v.name, b.bill_number, b.bill_date, b.due_date, b.amount, b.held_amount, x.settled, b.is_credit, b.ok_to_pay_at is not null, b.waits_on_line_id is not null, b.created_at,
    b.job_id, j.job_number, j.customer_id, jc.name, j.address_text, w.id, w.work_order_number::text, w.customer_id, wc.name
  from public.purchase_order_bills b
  join public.vendors v on v.id = b.vendor_id
  cross join lateral (select public.vendor_bill_settled(b.id) as settled) x
  left join public.production_jobs j on j.id = b.job_id
  left join public.customers jc on jc.id = j.customer_id
  left join public.supplier_orders o on o.id = b.supplier_order_id
  left join public.work_orders w on w.id = o.work_order_id
  left join public.customers wc on wc.id = w.customer_id
  where b.org_id = p_org and b.status = 'active' and (b.amount <= x.settled) = p_paid;
$$;

revoke all on function public.vendor_bill_number_key(text) from public, anon, authenticated;
revoke all on function public.find_vendor_bill(uuid, uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.enter_vendor_bill(uuid, uuid, text, jsonb, jsonb, uuid, numeric, boolean, uuid[], numeric) from public, anon, authenticated;
revoke all on function public.void_vendor_bill(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.set_vendor_bill_terms(uuid, uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.vendor_bill_list(uuid, boolean) from public, anon, authenticated;
grant execute on function public.vendor_bill_number_key(text) to service_role;
grant execute on function public.find_vendor_bill(uuid, uuid, text, uuid[]) to service_role;
grant execute on function public.enter_vendor_bill(uuid, uuid, text, jsonb, jsonb, uuid, numeric, boolean, uuid[], numeric) to service_role;
grant execute on function public.void_vendor_bill(uuid, uuid, uuid) to service_role;
grant execute on function public.set_vendor_bill_terms(uuid, uuid, uuid, integer, integer) to service_role;
grant execute on function public.vendor_bill_list(uuid, boolean) to service_role;

commit;
