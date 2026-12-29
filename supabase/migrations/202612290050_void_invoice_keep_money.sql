-- Void an invoice that has money on it, without losing or moving the money. Additive: ONE new function. APPLIED on live 2026-12-29.
--
-- In plain words: when the office voids an invoice someone already paid (part of it or all of it), the payment comes off that invoice and stays
-- on the job, ready to go on another invoice. The payment itself is not changed, undone or refunded, so the job total, paid in
-- full and commission stay as they are, and nothing is sent to QuickBooks as a new payment or a refund.
-- Existing data: nothing changes when this runs. It only acts when a person confirms a void.
-- Where it has not run: the app refuses to void such an invoice and says what to do instead (lib/invoices.ts voidInvoice).
--
-- One transaction, invoice row locked (the same lock apply_job_invoice_payment takes, so a payment landing at the same moment
-- either comes first and changes the amount, or finds the invoice void):
--   * p_expected_cents null = only asks: answers how much is on the invoice and writes nothing;
--   * p_expected_cents = the amount the person saw and confirmed. A different amount now = 'invoice_changed', nothing written;
--   * every link between a payment and this invoice (invoice_payments) is removed, refunds taken back off it included, so
--     nothing stays on a dead invoice. The removed links are kept word for word in the job's history row (`links`);
--   * the invoice becomes void with the reason. Already void = answers so and writes nothing (a double tap).
-- Which invoices:
--   * a job's invoice that is sent, partly paid or fully paid. An invoice without a job keeps its own guard (job_invoices_void_guard);
--   * fully paid = only on a FIXED-PRICE job with no lot work ('paid_not_fixed_price' otherwise). On a job billed by the hour, or with lot
--     work, commission follows the invoices, so voiding a paid one would move commission and payroll;
--   * never one partly paid before it was imported ('paid_before_import'): that money is no payment row, so it could not stay on the job.
--
-- Rollback: drop function public.void_job_invoice_keep_money(uuid, uuid, integer, text, uuid);

begin;
set local lock_timeout = '5s';

create or replace function public.void_job_invoice_keep_money(
  p_org uuid,
  p_invoice uuid,
  p_expected_cents integer,
  p_reason text,
  p_user uuid
) returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv public.job_invoices%rowtype;
  v_net integer;
  v_links jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select ji.* into v_inv from public.job_invoices ji join public.production_jobs pj on pj.id = ji.job_id
   where ji.id = p_invoice and pj.org_id = p_org for update of ji;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  select coalesce(sum(applied_cents), 0),
         coalesce(jsonb_agg(jsonb_build_object('payment', job_payment_id, 'cents', applied_cents, 'by', created_by, 'at', created_at) order by created_at), '[]'::jsonb)
    into v_net, v_links from public.invoice_payments where invoice_id = p_invoice;

  if v_inv.status = 'void' then
    return jsonb_build_object('status', 'void', 'on_invoice_cents', 0, 'already_void', true);
  end if;
  if v_net > 0 and coalesce(v_inv.paid_outside_cents, 0) > 0 then
    raise exception 'paid_before_import' using errcode = 'P0001';
  end if;
  if v_inv.status = 'paid' and (
       exists (select 1 from public.production_jobs j where j.id = v_inv.job_id and j.billing_mode = 'time_materials')
       or exists (select 1 from public.lot_work_lines l where l.job_id = v_inv.job_id)) then
    raise exception 'paid_not_fixed_price' using errcode = 'P0001';
  end if;
  if p_expected_cents is null then
    return jsonb_build_object('status', v_inv.status, 'on_invoice_cents', v_net, 'already_void', false);
  end if;
  if v_reason is null then
    raise exception 'Void reason is required' using errcode = '22023';
  end if;
  if v_inv.status not in ('sent', 'partially_paid', 'paid') or v_net <= 0 or v_net <> p_expected_cents then
    raise exception 'invoice_changed' using errcode = 'P0001';
  end if;

  delete from public.invoice_payments where invoice_id = p_invoice;
  update public.job_invoices set status = 'void', voided_at = now(), void_reason = v_reason where id = p_invoice;
  insert into public.production_job_changes (org_id, job_id, changed_by, source, changes, note)
  values (p_org, v_inv.job_id, p_user, 'billing',
    jsonb_build_array(jsonb_build_object('field', 'invoice_money_kept', 'label', 'Invoice voided, money kept on the job',
      'old', format('%s on %s', to_char(v_net / 100.0, 'FM$999,999,990.00'), v_inv.invoice_number),
      'new', format('%s ready for another invoice', to_char(v_net / 100.0, 'FM$999,999,990.00')),
      'links', v_links)),
    left(v_reason, 500));
  return jsonb_build_object('status', 'void', 'on_invoice_cents', v_net, 'already_void', false);
end;
$$;

revoke all on function public.void_job_invoice_keep_money(uuid, uuid, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.void_job_invoice_keep_money(uuid, uuid, integer, text, uuid) to service_role;

commit;
