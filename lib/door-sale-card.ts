/**
 * "Save a card for payment", the step after a door sale is signed (2026-12-28, Nathan). Server only. The person who made the sale shows
 * a QR code; the customer saves the card on their own phone, on the existing save-card page. No money moves here, no
 * amount comes from the phone, and the answer says only whether a card is saved, never which.
 *
 * Who: whoever passes the door sale's own gate (`softWashGate`; setters and canvassers too), only for the sale THEY made, found by its
 * signing link, so only while that link lives (24 hours from the sale, `SOFT_WASH_HOLD_MS`). Nothing else in payments opens to them.
 * Only while the company's setting `cardAtSigning` is on (`doorCardsOn`, default OFF): off = no step and no link, whatever a phone asks.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeAudit } from '@/lib/ai-connector/audit'
import { loadOnlinePayments } from '@/lib/online-payments/accounts'
import { doorCardPrice, doorCardsOn, doorCardState, doorCardWhen, loadDoorSale, type DoorSale } from '@/lib/online-payments/door-card'
import { doorCardMarkStart } from '@/lib/online-payments/door-card-mark'
import { createPaymentLink, tooManyLinks } from '@/lib/online-payments/links'
import { resolvePublicQuoteLink } from '@/lib/quotes/links'
import { softWashGate, type SoftWashActor } from '@/lib/soft-wash-db'
import { orgDb } from '@/lib/supabase/org-db'

export type DoorCardAnswer = { status: number; body: Record<string, unknown> }

const no = (status: number, error: string): DoorCardAnswer => ({ status, body: { error } })
const NOT_FOUND = no(404, 'This sale isn’t open any more. The office can send the customer a card link.')

async function saleOf(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<{ sale: DoorSale } | DoorCardAnswer> {
  const gate = await softWashGate(admin, who)
  if (!gate.ok) return no(gate.status, gate.error)
  const link = await resolvePublicQuoteLink(admin, token)
  if (!link || link.org_id !== who.org_id) return NOT_FOUND
  const sale = await loadDoorSale(admin, who.org_id, link.proposal_id)
  // Another person's sale: the same answer as one that does not exist.
  return sale && sale.soldBy === who.id ? { sale } : NOT_FOUND
}

/** What the step shows. `state`: off (not offered) | ask | saved | on_file (already on automatic payments) | closed (work done or sale cancelled). */
export async function doorCardStep(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<DoorCardAnswer> {
  const op = await loadOnlinePayments(admin, who.org_id)
  if (!doorCardsOn(op)) return { status: 200, body: { state: 'off' } }
  const found = await saleOf(admin, who, token)
  if ('status' in found) return found
  const { sale } = found
  const state = sale.state === 'open' ? await doorCardState(admin, who.org_id, sale, op.account!.account_id) : 'closed'
  return { status: 200, body: state === 'ask' ? { state, when: doorCardWhen(sale) } : { state } }
}

/** The open screen asking again: only "is a card saved for this sale yet". Three small reads, no more; the link and the page re-check the rest. */
export async function doorCardCheck(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<DoorCardAnswer> {
  const link = await resolvePublicQuoteLink(admin, token)
  if (!link || link.org_id !== who.org_id) return NOT_FOUND
  const db = orgDb(admin, who.org_id)
  const [quote, card] = await Promise.all([
    db.from('proposals').select('created_by').eq('id', link.proposal_id).maybeSingle(),
    db.from('customer_payment_methods').select('id').is('removed_at', null).like('consent_text', `${doorCardMarkStart(link.proposal_id)}%`).limit(1),
  ])
  if (quote.error || card.error) throw new Error(`door card check: ${(quote.error ?? card.error)?.message}`)
  if ((quote.data as { created_by: string | null } | null)?.created_by !== who.id) return NOT_FOUND
  return { status: 200, body: { state: ((card.data ?? []) as unknown[]).length > 0 ? 'saved' : 'ask' } }
}

/** The rep taps "Show QR code". Everything is checked again, and one audit row says who did it. */
export async function giveDoorCardLink(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<DoorCardAnswer> {
  const orgId = who.org_id
  const op = await loadOnlinePayments(admin, orgId)
  if (!doorCardsOn(op)) return no(409, 'Saving a card isn’t available right now.')
  const found = await saleOf(admin, who, token)
  if ('status' in found) return found
  const { sale } = found
  if (sale.state !== 'open') return no(409, 'This sale is finished or cancelled. No card is needed.')
  if ((await doorCardState(admin, orgId, sale, op.account!.account_id)) !== 'ask') return no(409, 'A card is already saved.')
  if (await tooManyLinks(admin, orgId, { customerId: sale.customerId })) return no(429, 'Too many links for this customer this hour.')
  const link = await createPaymentLink(admin, orgId, { kind: 'save_card', customerId: sale.customerId, saleId: sale.id }, who.id)
  // A link nobody can be named for is not handed out (this throws).
  await writeAudit(admin, {
    orgId,
    userId: who.id,
    clientId: null,
    tool: 'door_sale.card_link',
    recordIds: [sale.id, link.id],
    result: 'ok',
    detail: `Save a card after a door sale, QR code, agreement ${sale.number}: ${doorCardPrice(sale)}`,
  })
  return { status: 200, body: { url: link.url } }
}
