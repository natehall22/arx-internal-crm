/**
 * "Save a card for payment", the step after a door sale is signed (2026-12-28, Nathan). Server only. The person who made the sale shows
 * a QR code or texts a link; the customer saves the card on their own phone, on the existing save-card page. No money moves here, no
 * amount comes from the phone, and the answer says only whether a card is saved, never which.
 *
 * Who: whoever passes the door sale's own gate (`softWashGate`; setters and canvassers too), only for the sale THEY made, found by its
 * signing link, so only while that link lives (24 hours from the sale, `SOFT_WASH_HOLD_MS`). Nothing else in payments opens to them.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeAudit } from '@/lib/ai-connector/audit'
import { loadSendContext, sendPayLinkText } from '@/lib/customer-messages-db'
import { loadOnlinePayments, type OnlinePayments } from '@/lib/online-payments/accounts'
import { doorCardPrice, doorCardState, doorCardWhen, loadDoorSale, type DoorSale } from '@/lib/online-payments/door-card'
import { createPaymentLink, tooManyLinks } from '@/lib/online-payments/links'
import { payLinkTextMessage } from '@/lib/pay-link-text'
import { resolvePublicQuoteLink } from '@/lib/quotes/links'
import { softWashGate, type SoftWashActor } from '@/lib/soft-wash-db'

export type DoorCardAnswer = { status: number; body: Record<string, unknown> }

const no = (status: number, error: string): DoorCardAnswer => ({ status, body: { error } })
const NOT_FOUND = no(404, 'This sale isn’t open any more. The office can send the customer a card link.')

const usable = (op: OnlinePayments) => op.ready && op.settings.autopay && !!op.account

/** Is the step offered at this company at all? */
export async function doorCardOn(admin: SupabaseClient, orgId: string): Promise<boolean> {
  return usable(await loadOnlinePayments(admin, orgId))
}

async function saleOf(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<{ sale: DoorSale } | DoorCardAnswer> {
  const gate = await softWashGate(admin, who)
  if (!gate.ok) return no(gate.status, gate.error)
  const link = await resolvePublicQuoteLink(admin, token)
  if (!link || link.org_id !== who.org_id) return NOT_FOUND
  const sale = await loadDoorSale(admin, who.org_id, link.proposal_id)
  // Another person's sale: the same answer as one that does not exist.
  return sale && sale.soldBy === who.id ? { sale } : NOT_FOUND
}

/**
 * What the step shows. `state`: off (not offered) | ask | saved | on_file (already on automatic payments) | closed (work done or sale
 * cancelled). `check` = the open screen asking again: the state only.
 */
export async function doorCardStep(admin: SupabaseClient, who: SoftWashActor, token: unknown, check: boolean): Promise<DoorCardAnswer> {
  const found = await saleOf(admin, who, token)
  if ('status' in found) return found
  const { sale } = found
  const op = await loadOnlinePayments(admin, who.org_id)
  if (!usable(op)) return { status: 200, body: { state: 'off' } }
  const state = sale.state === 'open' ? await doorCardState(admin, who.org_id, sale, op.account!.account_id) : 'closed'
  if (check || state !== 'ask') return { status: 200, body: { state } }
  const text = await loadSendContext(admin, who.org_id, new Date(), { channel: 'sms', purpose: 'reply' })
  return { status: 200, body: { state, when: doorCardWhen(sale), canText: text.ok && !text.ctx.blocked } }
}

/** The rep taps "Show QR code" or "Text the link". Everything is checked again, and one audit row says who did it. */
export async function giveDoorCardLink(admin: SupabaseClient, who: SoftWashActor, token: unknown, mode: 'qr' | 'text'): Promise<DoorCardAnswer> {
  const found = await saleOf(admin, who, token)
  if ('status' in found) return found
  const { sale } = found
  const orgId = who.org_id
  const op = await loadOnlinePayments(admin, orgId)
  if (!usable(op)) return no(409, 'Saving a card isn’t available right now.')
  if (sale.state !== 'open') return no(409, 'This sale is finished or cancelled. No card is needed.')
  if ((await doorCardState(admin, orgId, sale, op.account!.account_id)) !== 'ask') return no(409, 'A card is already saved.')

  const audit = (result: 'ok' | 'rate_limited' | 'error', ids: string[] = []) =>
    writeAudit(admin, {
      orgId,
      userId: who.id,
      clientId: null,
      tool: 'door_sale.card_link',
      recordIds: [sale.id, ...ids],
      result,
      detail: `Save a card after a door sale, ${mode === 'qr' ? 'QR code' : 'text'}, agreement ${sale.number}: ${doorCardPrice(sale)}`,
    })
  if (mode === 'text') {
    const r = await sendPayLinkText(admin, orgId, { saleId: sale.id, customerId: sale.customerId, createdBy: who.id })
    // The text has already gone or been refused: a missing audit row is logged, never an error on the rep's screen.
    await audit(r.status === 'sent' ? 'ok' : r.status === 'too_many' ? 'rate_limited' : 'error').catch((e) => console.error('[door card] audit row not written for a text', { orgId, error: e }))
    if (r.status === 'sent') return { status: 200, body: { message: 'Link texted to the customer.' } }
    return no(r.status === 'too_many' ? 429 : 409, payLinkTextMessage(r))
  }
  if (await tooManyLinks(admin, orgId, { customerId: sale.customerId })) return no(429, 'Too many links for this customer this hour.')
  const link = await createPaymentLink(admin, orgId, { kind: 'save_card', customerId: sale.customerId, saleId: sale.id }, who.id)
  // A link nobody can be named for is not handed out (this throws).
  await audit('ok', [link.id])
  return { status: 200, body: { url: link.url } }
}
