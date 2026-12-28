/**
 * "Save a card at the door" (2026-12-28, Nathan): a card saved for ONE door sale that made a service plan. Today that is a soft wash;
 * a later door sale joins by adding its branch in `loadDoorSale`. Server only. This file knows the sale and what the card may pay;
 * the rep's step is lib/door-sale-card.ts.
 *
 * The customer agrees to one charge, for one agreement, after the work. So the card is stored with `autopay: false` (nothing that
 * charges "service invoices when sent" ever takes it) and its consent record starts with a mark naming the sale and the amount agreed
 * to. `doorCardPays` is the ONE rule that lets it pay an invoice: that sale's own visit, done, not cancelled, never more than agreed.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatMoney } from '@/lib/format'
import { cardExpired, loadCardOnFile } from '@/lib/online-payments/cards'
import { doorCardScope, type DoorCardScope } from '@/lib/online-payments/door-card-mark'
import { billsTax, readSalesTaxSettings } from '@/lib/sales-tax'
import { SERVICE_STEP, SERVICE_VISIT_TYPE } from '@/lib/service-plans'
import { isSoftWashKey } from '@/lib/soft-wash'
import { orgDb } from '@/lib/supabase/org-db'

/** `open` = signed, the work is still to do. `cancelled` = the plan was ended by a person, the visit skipped or taken off, or the deal lost. */
export type DoorSaleState = 'open' | 'done' | 'cancelled'

export type DoorSale = {
  /** The signed quote (`proposals.id`). */
  id: string
  number: string
  /** The person who made the sale. */
  soldBy: string | null
  customerId: string
  /** As signed, never the matched customer record's name. */
  customerName: string
  /** Lower case, reads after "your": "soft wash". */
  what: string
  /** The price signed for, before tax. */
  cents: number
  taxed: boolean
  day: string | null
  visitId: string | null
  state: DoorSaleState
}

type Plan = { id: string; customer_id: string; status: string; taxable: boolean | null }
type Visit = { id: string; status: string; scheduled_date: string | null }

/** The signed door sale, or null (not one, not signed yet, no plan yet, another company's). Read errors throw. */
export async function loadDoorSale(admin: SupabaseClient, orgId: string, saleId: string): Promise<DoorSale | null> {
  const db = orgDb(admin, orgId)
  const one = async <T>(what: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T | null> => {
    const { data, error } = await q
    if (error) throw new Error(`door sale: read ${what}: ${error.message}`)
    return (data as T | null) ?? null
  }
  const quote = await one<{ id: string; proposal_number: string | null; created_by: string | null; opportunity_id: string | null; estimate_source_key: string | null }>(
    'quote',
    db.from('proposals').select('id, proposal_number, created_by, opportunity_id, estimate_source_key').eq('id', saleId).maybeSingle()
  )
  if (!quote || !isSoftWashKey(quote.estimate_source_key)) return null
  const approval = await one<{ id: string; snapshot: { customer?: { name?: string }; recurring?: Array<{ chosen?: boolean; oneVisit?: unknown; priceCents?: number; startDate?: string }> } | null }>(
    'approval',
    db.from('quote_approvals').select('id, snapshot').eq('proposal_id', saleId).maybeSingle()
  )
  const line = approval?.snapshot?.recurring?.find((r) => r.chosen && r.oneVisit)
  const cents = Number(line?.priceCents)
  if (!approval || !line || !Number.isInteger(cents) || cents <= 0) return null
  const [plan, deal, org] = await Promise.all([
    one<Plan>('plan', db.from('service_plans').select('id, customer_id, status, taxable').eq('quote_approval_id', approval.id).maybeSingle()),
    quote.opportunity_id ? one<{ status: string }>('deal', db.from('opportunities').select('status').eq('id', quote.opportunity_id).maybeSingle()) : null,
    one<{ settings: unknown }>('company', admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()),
  ])
  if (!plan) return null
  const visit = await one<Visit>(
    'visit',
    db.from('work_orders').select('id, status, scheduled_date').eq('service_plan_id', plan.id).eq('work_order_type', SERVICE_VISIT_TYPE).eq('visit_step', SERVICE_STEP).maybeSingle()
  )
  return {
    id: quote.id,
    number: quote.proposal_number ?? '',
    soldBy: quote.created_by,
    customerId: plan.customer_id,
    customerName: approval.snapshot?.customer?.name ?? '',
    what: 'soft wash',
    cents,
    taxed: billsTax(readSalesTaxSettings(org?.settings), plan.taxable),
    day: visit?.scheduled_date ?? line.startDate ?? null,
    visitId: visit?.id ?? null,
    state: deal?.status === 'lost' ? 'cancelled' : await saleState(admin, orgId, plan, visit),
  }
}

/**
 * The nightly sweep also ends a one-off plan once its day has passed, so "ended" is a cancellation only when a person did it. That counts
 * after the work too: a customer may still cancel then, so a declined card is not tried again and the office settles it by hand.
 */
async function saleState(admin: SupabaseClient, orgId: string, plan: Plan, visit: Visit | null): Promise<DoorSaleState> {
  if (visit && (visit.status === 'skipped' || visit.status === 'cancelled')) return 'cancelled'
  if (plan.status === 'ended') {
    const { oneOffEndedByPerson } = await import('@/lib/service-plans-db')
    if (await oneOffEndedByPerson(admin, orgId, plan.id)) return 'cancelled'
  }
  return visit?.status === 'completed' ? 'done' : 'open'
}

/** "$300" / "$300 plus any sales tax". */
export function doorCardPrice(s: Pick<DoorSale, 'cents' | 'taxed'>): string {
  return `${formatMoney(s.cents / 100, { whole: s.cents % 100 === 0 })}${s.taxed ? ' plus any sales tax' : ''}`
}

/** What will be charged and when, the same words on every screen: "$300 when your soft wash is done". */
export function doorCardWhen(s: Pick<DoorSale, 'cents' | 'taxed' | 'what'>): string {
  return `${doorCardPrice(s)} when your ${s.what} is done`
}

/** The words the customer agrees to (shown on the page, stored with the card behind its mark). */
export function doorCardConsent(companyName: string, s: Pick<DoorSale, 'cents' | 'taxed' | 'what' | 'number'>): string {
  return `I authorize ${companyName.trim() || 'the company'} to charge this card once, ${doorCardWhen(s)}${s.number ? ` (agreement ${s.number})` : ''}. Nothing is charged today, and this card is not used for anything else.`
}

/**
 * How this sale will be paid: `saved` = a card saved for it; `on_file` = the customer already has a card on automatic payments, which
 * pays every service invoice when it is sent, this one included; `ask` = neither.
 */
export async function doorCardState(admin: SupabaseClient, orgId: string, sale: Pick<DoorSale, 'id' | 'customerId'>, accountId: string, now: Date = new Date()): Promise<'saved' | 'on_file' | 'ask'> {
  const card = await loadCardOnFile(admin, orgId, sale.customerId)
  if (!card || card.account_id !== accountId || cardExpired(card, now)) return 'ask'
  if (card.autopay) return 'on_file'
  return doorCardScope(card.consent_text)?.saleId === sale.id ? 'saved' : 'ask'
}

/** May a card saved for one door sale pay this invoice? Read errors throw (the caller then charges nothing). */
export async function doorCardPays(admin: SupabaseClient, orgId: string, scope: DoorCardScope, invoiceId: string): Promise<boolean> {
  const sale = await loadDoorSale(admin, orgId, scope.saleId)
  if (!sale?.visitId || sale.state !== 'done') return false
  const { data: inv, error } = await orgDb(admin, orgId).from('job_invoices').select('customer_id, total_cents, tax_cents').eq('id', invoiceId).maybeSingle()
  if (error) throw new Error(`door card: read invoice: ${error.message}`)
  const i = inv as { customer_id: string | null; total_cents: number; tax_cents: number | null } | null
  if (!i || i.customer_id !== sale.customerId) return false
  const tax = Number(i.tax_cents) || 0
  if (i.total_cents - tax > scope.cents || (tax > 0 && !scope.taxed)) return false
  // org-scope-ok: job_invoice_items has no org_id; the invoice was read in this company just above
  const { data: items, error: itemsError } = await admin.from('job_invoice_items').select('work_order_id').eq('invoice_id', invoiceId)
  if (itemsError) throw new Error(`door card: read invoice lines: ${itemsError.message}`)
  const lines = (items ?? []) as Array<{ work_order_id: string | null }>
  return lines.length > 0 && lines.every((l) => l.work_order_id === sale.visitId)
}
