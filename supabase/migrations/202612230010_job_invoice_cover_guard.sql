-- A job can no longer be invoiced twice for the contract (Nathan's audit H5, 2026-12-23). Additive; NOT applied.
--
-- Live (read-only 2026-12-23): ARX job 26-0051 has two sent $5,145.60 invoices (INV-26-26-0051-001 / -003) and 26-0016
-- two sent $24,225.11 ones (INV-26-26-0016-004 / -006). Two people (or one double click) each pressed Create invoice;
-- the app checked nothing (standard) or checked and then inserted outside any lock (custom).
--
-- ONE writer of a job invoice made from the Create invoice sheet: public.create_job_invoice_checked. Inside one
-- transaction, with the job row locked (FOR UPDATE: a second request for the same job waits, then sees the first):
--   * a repeat of the same request (`p_request_key`, one per sheet opening) returns the first invoice, writes nothing;
--   * refused ('already_invoiced') when the job's non-void invoices ALREADY cover its contract total — sale_amount
--     (signed contract + signed change orders, written only by lib/job-commission-base.ts) — counted before invoice
--     sales tax (the getTotalInvoicedCentsForJob rule) and without lot-work extras (billed on top of the contract);
--     a job with no sale amount, or a time & materials job (p_check_cover false), is not checked;
--   * a full-contract or final invoice (p_fill_remaining) bills only what the contract has LEFT (sale amount − already
--     invoiced): a deposit then "Create invoice (full)", or a change order raising the sale amount, bills the difference,
--     never deposit + 100% (how 26-0010, 26-0012 and 26-0016-004 happened); nothing left = 'already_invoiced';
--   * refused ('over_contract') when p_cap_total and existing + this amount would pass the contract (custom amounts on a
--     non-insurance job: the rule the app already had, now under the lock);
--   * refused ('deposit_exists') for a second live deposit invoice;
--   * "Bill again anyway": p_bill_again_reason (required words) lifts the two cover checks; the reason, who and when go on
--     the invoice (bill_again_reason / bill_again_by) and one production_job_changes row ('billing', field 'billed_again').
-- The invoice and its single line go in together, so no $0 draft is ever left behind.
-- Insurance claim steps (ACV, deductible, depreciation, supplement — lib/insurance-claims/db.ts) do not call the cover check:
-- a supplement legitimately raises what is billed past the signed amount.
--
-- Also: public.apply_job_payment_to_open_invoices — money recorded on a job goes onto its open invoices, oldest due first,
-- through apply_job_invoice_payment. The payment row is locked (one run per payment at a time) and so are the invoices (in
-- one order), so two payments at once each see what the other applied; a retry applies only what is still unapplied.
--
-- Rollback: drop function public.create_job_invoice_checked(uuid, uuid, text, integer, text, text, date, uuid, text, text, boolean, boolean, boolean);
--           drop function public.apply_job_payment_to_open_invoices(uuid, uuid, uuid, uuid);
--           drop index if exists public.job_invoices_create_key_uidx;
--           alter table public.job_invoices drop column if exists create_key, drop column if exists bill_again_reason, drop column if exists bill_again_by;

alter table public.job_invoices add column if not exists create_key text null;
alter table public.job_invoices add column if not exists bill_again_reason text null;
alter table public.job_invoices add column if not exists bill_again_by uuid null references public.users(id) on delete restrict;

create unique index if not exists job_invoices_create_key_uidx on public.job_invoices (job_id, create_key) where create_key is not null;

create or replace function public.create_job_invoice_checked(
  p_org uuid,
  p_job uuid,
  p_kind text,
  p_amount_cents integer,
  p_description text,
  p_public_note text,
  p_issued_at date,
  p_created_by uuid,
  p_request_key text,
  p_bill_again_reason text,
  p_check_cover boolean,
  p_cap_total boolean,
  p_fill_remaining boolean
) returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_job record;
  v_sale_cents bigint;
  v_covered bigint;
  v_reason text := nullif(btrim(coalesce(p_bill_again_reason, '')), '');
  v_key text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_inv public.job_invoices%rowtype;
  v_amount integer := p_amount_cents;
  v_description text := coalesce(nullif(btrim(p_description), ''), 'Per contract');
begin
  if p_kind not in ('standard', 'deposit', 'final') then
    raise exception 'Unknown invoice kind %', p_kind using errcode = '22023';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Amount must be greater than zero' using errcode = '22023';
  end if;
  select id, org_id, sale_amount into v_job from public.production_jobs where id = p_job and org_id = p_org for update;
  if not found then
    raise exception 'Job not found' using errcode = 'P0002';
  end if;

  if v_key is not null then
    select * into v_inv from public.job_invoices where job_id = p_job and create_key = v_key;
    if found then
      return jsonb_build_object('invoice', to_jsonb(v_inv), 'duplicate', true);
    end if;
  end if;

  if p_kind = 'deposit' and exists (select 1 from public.job_invoices where job_id = p_job and invoice_kind = 'deposit' and status <> 'void') then
    raise exception 'deposit_exists' using errcode = 'P0001', detail = 'An active deposit invoice already exists for this job';
  end if;

  v_sale_cents := round(coalesce(v_job.sale_amount, 0) * 100);
  select coalesce(sum(i.total_cents - coalesce(i.tax_cents, 0)), 0) into v_covered
    from public.job_invoices i
   where i.job_id = p_job and i.status <> 'void'
     and not exists (select 1 from public.job_invoice_items it where it.invoice_id = i.id and it.lot_work_line_id is not null);

  if v_reason is null and v_sale_cents > 0 then
    if p_check_cover and v_covered >= v_sale_cents - 5 then
      raise exception 'already_invoiced' using errcode = 'P0001', detail = format('%s|%s', v_covered, v_sale_cents);
    end if;
    if p_fill_remaining and v_sale_cents - v_covered < p_amount_cents then
      -- Bill only what the contract has left (an earlier deposit / progress invoice, or a change order since).
      v_amount := (v_sale_cents - v_covered)::integer;
      if v_amount <= 5 then
        raise exception 'already_invoiced' using errcode = 'P0001', detail = format('%s|%s', v_covered, v_sale_cents);
      end if;
      v_description := left(v_description, 440) || ' (balance after earlier invoices)';
    end if;
    if p_cap_total and v_covered + v_amount > v_sale_cents then
      raise exception 'over_contract' using errcode = 'P0001', detail = format('%s|%s', v_covered, v_sale_cents);
    end if;
  end if;

  insert into public.job_invoices (job_id, created_by, status, invoice_kind, subtotal_cents, total_cents, public_note, issued_at, create_key, bill_again_reason, bill_again_by)
  values (p_job, p_created_by, 'draft', p_kind, v_amount, v_amount, p_public_note, p_issued_at, v_key, left(v_reason, 500), case when v_reason is null then null else p_created_by end)
  returning * into v_inv;

  insert into public.job_invoice_items (invoice_id, description, qty, unit_price_cents, line_total_cents, sort_order)
  values (v_inv.id, left(v_description, 500), 1, v_amount, v_amount, 0);

  if v_reason is not null then
    insert into public.production_job_changes (org_id, job_id, changed_by, source, changes, note)
    values (p_org, p_job, p_created_by, 'billing',
      jsonb_build_array(jsonb_build_object('field', 'billed_again', 'label', 'Billed again',
        'old', format('Already invoiced %s of %s', to_char(v_covered / 100.0, 'FM$999,999,990.00'), to_char(v_sale_cents / 100.0, 'FM$999,999,990.00')),
        'new', format('%s for %s', v_inv.invoice_number, to_char(v_amount / 100.0, 'FM$999,999,990.00')))),
      left(v_reason, 500));
  end if;

  return jsonb_build_object('invoice', to_jsonb(v_inv), 'duplicate', false);
end;
$$;

revoke all on function public.create_job_invoice_checked(uuid, uuid, text, integer, text, text, date, uuid, text, text, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.create_job_invoice_checked(uuid, uuid, text, integer, text, text, date, uuid, text, text, boolean, boolean, boolean) to service_role;

create or replace function public.apply_job_payment_to_open_invoices(p_org uuid, p_job uuid, p_payment uuid, p_created_by uuid)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_pay public.job_payments%rowtype;
  v_left integer;
  v_own integer;
  v_take integer;
  v_applied integer := 0;
  inv record;
begin
  -- The payment row is the lock: a retry or a second request for the same payment waits, then sees what was applied.
  select p.* into v_pay from public.job_payments p join public.production_jobs pj on pj.id = p.job_id
   where p.id = p_payment and p.job_id = p_job and pj.org_id = p_org for update of p;
  if not found then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  if v_pay.amount_cents <= 0 or v_pay.funding_status is not distinct from 'pending' then
    return 0;
  end if;
  select v_pay.amount_cents - coalesce(sum(applied_cents), 0) into v_left from public.invoice_payments where job_payment_id = p_payment;
  -- Lock the job's open invoices in ONE order (no deadlock between two payments), then read each balance fresh.
  perform 1 from public.job_invoices where job_id = p_job and status in ('sent', 'partially_paid') order by id for update;
  for inv in
    select ji.id, ji.total_cents, coalesce(ji.paid_outside_cents, 0) as outside
      from public.job_invoices ji
     where ji.job_id = p_job and ji.status in ('sent', 'partially_paid')
     order by ji.due_at nulls last, ji.created_at, ji.id
  loop
    exit when v_left <= 0;
    continue when exists (select 1 from public.invoice_payments where invoice_id = inv.id and job_payment_id = p_payment);
    select inv.total_cents - inv.outside - coalesce(sum(applied_cents), 0) into v_own from public.invoice_payments where invoice_id = inv.id;
    continue when v_own <= 0;
    v_take := least(v_left, v_own);
    perform public.apply_job_invoice_payment(p_org, inv.id, p_payment, v_take, p_created_by);
    v_left := v_left - v_take;
    v_applied := v_applied + v_take;
  end loop;
  return v_applied;
end;
$$;
revoke all on function public.apply_job_payment_to_open_invoices(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.apply_job_payment_to_open_invoices(uuid, uuid, uuid, uuid) to service_role;
