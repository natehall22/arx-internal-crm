/**
 * The customer's pay page (`/pay/<token>`, no login) — what it shows and the one guard every public use of a link
 * passes: the token must be live AND the page must be opened on that company's own address (host fence,
 * lib/company-host.ts): a link opened on another company's address is "not found". Company brand only, never the product.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { clientViewOf } from '@/lib/funding/invoice-payer'
import { paperColorOf, settingsOfRow } from '@/lib/company-look'
import { fenceAllowsOrg } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import { orgLogoHref } from '@/lib/files/files-object'
import { findOrgInvoice } from '@/lib/invoices'
import { getDocumentBrand } from '@/lib/org-brand'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOnlinePayments, type OnlinePayments } from '@/lib/online-payments/accounts'
import { cardLabel, loadCardOnFile } from '@/lib/online-payments/cards'
import { doorCardConsent, doorCardPrice, doorCardsOn, doorCardState, doorCardWhen, loadDoorSale } from '@/lib/online-payments/door-card'
import { invoiceCustomerId, payableCents } from '@/lib/online-payments/checkout'
import { resolvePaymentLink, type PaymentLinkRow } from '@/lib/online-payments/links'
import { autopayConsentText, MIN_PARTIAL_CENTS } from '@/lib/online-payments/settings'

export type PayPageState = 'pay' | 'paid' | 'processing' | 'void' | 'unavailable' | 'save_card' | 'card_saved' | 'closed'

export type PayPageView = {
  kind: 'invoice' | 'save_card'
  state: PayPageState
  company: { name: string; phone: string; email: string; logoHref: string | null; color?: string }
  customerName: string
  invoice: { number: string; totalCents: number; balanceCents: number; payableCents: number; processingCents: number; /** What the bill is for (its first line) and when it is due. */ what?: string; dueAt?: string | null } | null
  allowPartial: boolean
  minPartialCents: number
  bankPayments: boolean
  canSaveCard: boolean
  consentText: string
  cardOnFile: string | null
  /** Saving a card for one door sale: what is charged and when. Never the card's brand or number (a rep may see this page). */
  door?: { price: string; when: string; what: string; day: string | null; /** Only with state 'closed'. */ done?: boolean } | null
}

/** The live link for this request, or null (bad token, expired, revoked, or the wrong company's address). */
export async function resolvePublicLink(admin: SupabaseClient, token: unknown): Promise<PaymentLinkRow | null> {
  const link = await resolvePaymentLink(admin, token)
  if (!link) return null
  const fence = await getRequestHostFence()
  return fenceAllowsOrg(fence, link.org_id) ? link : null
}

export async function loadPayPageView(admin: SupabaseClient, link: PaymentLinkRow, op?: OnlinePayments): Promise<PayPageView | null> {
  const orgId = link.org_id
  const online = op ?? (await loadOnlinePayments(admin, orgId))
  const brand = await getDocumentBrand(admin, orgId)
  const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
  const logoHref = orgLogoHref(orgId, (org ?? {}) as Parameters<typeof orgLogoHref>[1])
  // The same color as the Pay button in the invoice email that led here.
  const company = { name: brand.casualName || brand.name, phone: brand.phone, email: brand.email, logoHref, color: paperColorOf(settingsOfRow(org)) }
  const base = {
    company,
    allowPartial: online.settings.allowPartial,
    minPartialCents: MIN_PARTIAL_CENTS,
    bankPayments: online.settings.bankPayments,
    consentText: autopayConsentText(brand.name),
  }

  if (link.kind === 'save_card') {
    if (!link.customer_id) return null
    if (link.sale_id) {
      const sale = await loadDoorSale(admin, orgId, link.sale_id)
      if (!sale || sale.customerId !== link.customer_id) return null
      // Saved comes before the company's setting: a card already saved is still charged after the setting goes off, so the page keeps saying so.
      const saved = online.ready && online.settings.autopay && !!online.account && sale.state === 'open' && (await doorCardState(admin, orgId, sale, online.account.account_id)) !== 'ask'
      return {
        ...base,
        consentText: doorCardConsent(brand.name, sale),
        kind: 'save_card',
        state: sale.state !== 'open' ? 'closed' : saved ? 'card_saved' : doorCardsOn(online) ? 'save_card' : 'unavailable',
        customerName: sale.customerName,
        invoice: null,
        canSaveCard: true,
        cardOnFile: null,
        door: { price: doorCardPrice(sale), when: doorCardWhen(sale), what: sale.what, day: sale.day, done: sale.state === 'done' },
      }
    }
    const { data: c } = await orgDb(admin, orgId).from('customers').select('name').eq('id', link.customer_id).maybeSingle()
    if (!c) return null
    const card = await loadCardOnFile(admin, orgId, link.customer_id)
    return {
      ...base,
      kind: 'save_card',
      state: online.ready && online.settings.autopay ? 'save_card' : 'unavailable',
      customerName: (c as { name?: string | null }).name || '',
      invoice: null,
      canSaveCard: true,
      cardOnFile: card?.autopay ? cardLabel(card) : null,
    }
  }

  if (!link.invoice_id) return null
  const invoice = await findOrgInvoice(admin, link.invoice_id, orgId)
  const seen = invoice ? (await clientViewOf(admin, orgId, [invoice.id])).get(invoice.id) : undefined
  if (!invoice || seen?.outside) return null
  // org-scope-ok: invoice found in orgId by findOrgInvoice above
  const { data: inv } = await admin.from('job_invoices').select('invoice_number, total_cents, due_at').eq('id', invoice.id).maybeSingle()
  const i = (inv ?? {}) as { invoice_number?: string; total_cents?: number; due_at?: string | null }
  const rest = seen && !seen.outside ? seen.rest : null
  const what = rest ? rest.label : await invoiceWhat(admin, invoice.id)
  const pay = await payableCents(admin, orgId, invoice.id)
  const customerId = await invoiceCustomerId(admin, orgId, invoice)
  const { data: c } = customerId ? await orgDb(admin, orgId).from('customers').select('name').eq('id', customerId).maybeSingle() : { data: null }
  const state: PayPageState =
    invoice.status === 'void'
      ? 'void'
      : pay.balanceCents <= 0
        ? 'paid'
        : pay.payableCents <= 0
          ? 'processing'
          : !online.ready || (invoice.status === 'draft' && invoice.job_id)
            ? 'unavailable'
            : 'pay'
  return {
    ...base,
    kind: 'invoice',
    state,
    customerName: (c as { name?: string | null } | null)?.name || '',
    invoice: { number: i.invoice_number ?? '', totalCents: rest ? rest.totalCents : Number(i.total_cents) || 0, balanceCents: Math.max(0, pay.balanceCents), payableCents: pay.payableCents, processingCents: pay.processingCents, what, dueAt: i.due_at ?? null },
    canSaveCard: online.settings.autopay && !invoice.job_id && !!customerId,
    cardOnFile: null,
  }
}

/** "Weekly lawn care" or "Weekly lawn care and 2 more": the invoice's own line wording. '' when it cannot be read. */
async function invoiceWhat(admin: SupabaseClient, invoiceId: string): Promise<string> {
  try {
    // org-scope-ok: job_invoice_items has no org_id; the invoice was found in this company by findOrgInvoice above
    const { data } = await admin.from('job_invoice_items').select('description').eq('invoice_id', invoiceId).order('sort_order', { ascending: true }).limit(50)
    const lines = ((data ?? []) as Array<{ description?: string | null }>).map((l) => (l.description ?? '').trim()).filter(Boolean)
    return lines.length > 1 ? `${lines[0]} and ${lines.length - 1} more` : (lines[0] ?? '')
  } catch {
    return ''
  }
}
