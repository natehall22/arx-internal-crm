/**
 * JS mirror of SQL `create_job_invoice_checked` (migration 202612230010) for the in-memory fake db (KR pattern of
 * fake-payment-rpc.ts: a SQL rule change must change here too; the real SQL runs in supabase/tests/invoice_cover_and_apply.test.sql).
 */
import { FAKE_PAYMENT_RPC } from './fake-payment-rpc'

type Row = Record<string, unknown>

function refuse(message: string, code: string): never {
  throw Object.assign(new Error(message), { code })
}

export function fakeCreateJobInvoiceChecked(args: Record<string, unknown>, tables: Record<string, Row[]>): unknown {
  const kind = String(args.p_kind)
  const amount = Number(args.p_amount_cents)
  if (!['standard', 'deposit', 'final'].includes(kind)) refuse(`Unknown invoice kind ${kind}`, '22023')
  if (!(amount > 0)) refuse('Amount must be greater than zero', '22023')
  const job = (tables.production_jobs ?? []).find((j) => j.id === args.p_job && (j.org_id == null || j.org_id === args.p_org))
  if (!job) refuse('Job not found', 'P0002')
  tables.job_invoices = tables.job_invoices ?? []
  tables.job_invoice_items = tables.job_invoice_items ?? []
  const key = typeof args.p_request_key === 'string' && args.p_request_key.trim() ? args.p_request_key.trim() : null
  const reason = typeof args.p_bill_again_reason === 'string' && args.p_bill_again_reason.trim() ? args.p_bill_again_reason.trim() : null
  if (key) {
    const first = tables.job_invoices.find((i) => i.job_id === args.p_job && i.create_key === key)
    if (first) return { invoice: first, duplicate: true }
  }
  const live = tables.job_invoices.filter((i) => i.job_id === args.p_job && i.status !== 'void')
  if (kind === 'deposit' && live.some((i) => i.invoice_kind === 'deposit')) refuse('deposit_exists', 'P0001')
  const lot = new Set(tables.job_invoice_items.filter((it) => it.lot_work_line_id != null).map((it) => it.invoice_id))
  const covered = live.filter((i) => !lot.has(i.id)).reduce((t, i) => t + Number(i.total_cents ?? 0) - Number(i.tax_cents ?? 0), 0)
  const sale = Math.round(Number(job!.sale_amount ?? 0) * 100)
  let billed = amount
  let description = String(args.p_description ?? 'Per contract')
  if (!reason && sale > 0) {
    if (args.p_check_cover && covered >= sale - 5) refuse('already_invoiced', 'P0001')
    if (args.p_fill_remaining && sale - covered < amount) {
      billed = sale - covered
      if (billed <= 5) refuse('already_invoiced', 'P0001')
      description = `${description.slice(0, 440)} (balance after earlier invoices)`
    }
    if (args.p_cap_total && covered + billed > sale) refuse('over_contract', 'P0001')
  }
  const id = `inv-${tables.job_invoices.length + 1}-${Math.random().toString(36).slice(2, 8)}`
  const invoice: Row = {
    id,
    org_id: job!.org_id ?? args.p_org,
    job_id: args.p_job,
    invoice_number: `INV-FAKE-${tables.job_invoices.length + 1}`,
    status: 'draft',
    invoice_kind: kind,
    subtotal_cents: billed,
    total_cents: billed,
    tax_cents: 0,
    public_note: args.p_public_note ?? null,
    issued_at: args.p_issued_at ?? null,
    created_by: args.p_created_by ?? null,
    create_key: key,
    bill_again_reason: reason,
    bill_again_by: reason ? args.p_created_by ?? null : null,
    created_at: new Date().toISOString(),
  }
  tables.job_invoices.push(invoice)
  tables.job_invoice_items.push({ id: `${id}-line`, invoice_id: id, description, qty: 1, unit_price_cents: billed, line_total_cents: billed, sort_order: 0 })
  if (reason) {
    tables.production_job_changes = tables.production_job_changes ?? []
    tables.production_job_changes.push({ id: `${id}-chg`, org_id: args.p_org, job_id: args.p_job, changed_by: args.p_created_by ?? null, source: 'billing', changes: [{ field: 'billed_again', label: 'Billed again' }], note: reason })
  }
  return { invoice, duplicate: false }
}

/** JS mirror of SQL `apply_job_payment_to_open_invoices` (same migration): unapplied cents onto open invoices, oldest due first. */
export function fakeApplyJobPaymentToOpenInvoices(args: Record<string, unknown>, tables: Record<string, Row[]>): unknown {
  const job = (tables.production_jobs ?? []).find((j) => j.id === args.p_job && j.org_id === args.p_org)
  const pay = (tables.job_payments ?? []).find((p) => p.id === args.p_payment && p.job_id === args.p_job)
  if (!job || !pay) refuse('Payment not found', 'P0002')
  if (!(Number(pay!.amount_cents) > 0) || pay!.funding_status === 'pending') return 0
  const apps = (tables.invoice_payments ??= [])
  let left = Number(pay!.amount_cents) - apps.filter((a) => a.job_payment_id === pay!.id).reduce((t, a) => t + Number(a.applied_cents), 0)
  let applied = 0
  const open = (tables.job_invoices ?? [])
    .filter((i) => i.job_id === args.p_job && (i.status === 'sent' || i.status === 'partially_paid'))
    .sort((a, b) => String(a.due_at ?? '9999').localeCompare(String(b.due_at ?? '9999')) || String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
  for (const inv of open) {
    if (left <= 0) break
    if (apps.some((a) => a.invoice_id === inv.id && a.job_payment_id === pay!.id)) continue
    const own = Number(inv.total_cents) - Number(inv.paid_outside_cents ?? 0) - apps.filter((a) => a.invoice_id === inv.id).reduce((t, a) => t + Number(a.applied_cents), 0)
    if (own <= 0) continue
    const take = Math.min(left, own)
    FAKE_PAYMENT_RPC.apply_job_invoice_payment({ p_org: args.p_org, p_invoice: inv.id, p_payment: pay!.id, p_applied_cents: take, p_created_by: args.p_created_by ?? null }, tables)
    left -= take
    applied += take
  }
  return applied
}
