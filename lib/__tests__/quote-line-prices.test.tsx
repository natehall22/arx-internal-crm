/** @jest-environment node */
/**
 * "This shouldn't show pricing, it should show the items though" (Nathan, 2026-12-23). One setting decides line prices on the
 * customer's quote page and approval copy (and the proposal PDF): off unless the owner turned it on.
 */
jest.mock('@react-pdf/renderer', () => ({ Document: 'document', Page: 'page', Text: 'text', View: 'view', StyleSheet: { create: (s: unknown) => s }, Image: 'image', renderToBuffer: jest.fn() }))

const opened = jest.fn()
jest.mock('@/lib/quotes/customer-quote', () => ({ openCustomerQuote: (...a: unknown[]) => opened(...a) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/portal/server', () => ({ takePortalAttempt: async () => true }))
const approved = jest.fn()
jest.mock('@/lib/quotes/approve', () => ({ loadApproval: (...a: unknown[]) => approved(...a) }))

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { POST } from '@/app/api/q/[token]/price/route'
import QuoteClient from '@/components/quotes/QuoteClient'
import { QuoteApprovalPDF } from '@/components/QuoteApprovalPDF'
import { showsLinePrices } from '@/lib/proposal-content'
import { approvalPdfData } from '@/lib/quotes/pdf'
import { buildQuoteView, type QuoteContext, type QuoteLineRow } from '@/lib/quotes/load'

const line = (id: string, name: string, total: number, over: Partial<QuoteLineRow> = {}): QuoteLineRow =>
  ({ id, name, description: null, category: null, quantity: 1, unit: 'each', unit_price: total, line_total: total, taxable: null, show_to_customer: true, sort_order: 0, is_optional: null, optional_default_on: null, ...over }) as QuoteLineRow

const lines = [
  line('a', '3-gallon plants', 167.5, { quantity: 5, unit_price: 33.5, description: 'Front bed' }),
  line('b', 'Soft wash', 300),
  line('c', 'Loyalty credit', -25),
  line('d', 'Mulch refresh', 480, { is_optional: true, optional_default_on: true }),
]

const context = (showLinePrices?: boolean) =>
  ({
      proposal: { id: 'p1', status: 'sent', title: 'Beds', proposal_number: 'P-1', customer_name: 'Pat', customer_address: '1 Oak', discount_amount: 0, discount_percent: 0, tax_rate: 0, scope_of_work: '', terms_conditions: '', deposit_mode: 'percent', deposit_value: 50 },
      lines,
      tax: { kind: 'legacy', percent: 0 },
      settings: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0, linkDays: 30, terms: '' },
      customerId: null,
      today: '2026-12-23',
      recurring: {},
      ...(showLinePrices === undefined ? {} : { showLinePrices }),
  }) as unknown as QuoteContext
const view = (showLinePrices?: boolean) =>
  buildQuoteView({ ctx: context(showLinePrices), state: 'open', company: { name: 'Precision', phone: '', email: '', logoHref: null }, approval: null })

/** Every price-bearing key anywhere in what is sent. */
function keysIn(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysIn(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysIn(x, out) }
  return out
}
/** Line and unit amounts of this quote, as cents and as dollars. The discount line (-25) is meant to show. */
const LINE_AMOUNTS = /(?<![\d.])(16750|30000|48000|3350|167\.5|33\.5|300|480)(?![\d.])/

/** The text a react-pdf element tree prints. */
function text(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  const el = node as React.ReactElement<{ children?: unknown }>
  if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)(el.props))
  return `${text(el.props?.children)}\n`
}

const approval = (linePrices?: false) => ({
  snapshot: {
    proposalNumber: 'P-1', title: 'Beds', terms: '', declinedIds: [], taxLines: [], taxableCents: 0, legacyTax: true,
    deposit: { mode: 'percent', percent: 50, cents: 46125 },
    lines: lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, unit: l.unit ?? '', optional: false, chosen: true, cents: Math.round((l.line_total ?? 0) * 100) })),
    ...(linePrices === false ? { linePrices } : {}),
  },
  typed_name: 'Pat', approved_at: '2026-12-23T12:00:00Z', approved_ip: null,
  subtotal_cents: 92250, discount_cents: 0, tax_cents: 0, total_cents: 92250, deposit_cents: 46125,
})
const pdf = (linePrices?: false) => text(<QuoteApprovalPDF data={approvalPdfData(approval(linePrices), { name: 'Precision' }, { name: 'Pat', address: '1 Oak' })} />)

describe('customer line prices', () => {
  it('the price API refuses a quote that is expired, closed or already approved', async () => {
    const ask = async (patch: Record<string, unknown>, approval: unknown = null) => {
      const c = context()
      Object.assign(c.proposal, patch)
      opened.mockResolvedValue({ link: { org_id: 'o' }, ctx: c })
      approved.mockResolvedValue(approval)
      return (await POST(new Request('http://x', { method: 'POST', body: '{"selectedIds":[]}' }), { params: { token: 't' } })).status
    }
    expect(await ask({})).toBe(200)
    expect(await ask({ expires_at: '2020-01-01' })).toBe(409)
    expect(await ask({ status: 'accepted' })).toBe(409)
    expect(await ask({}, { id: 'a' })).toBe(409)
    approved.mockResolvedValue(null)
  })

  it('the fingerprint sent to the browser is keyed with the server secret, not a plain hash of the prices', () => {
    const before = process.env.SUPABASE_SERVICE_ROLE_KEY
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'key-one'
    const one = view().fingerprint
    expect(view().fingerprint).toBe(one)
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'key-two'
    expect(view().fingerprint).not.toBe(one)
    process.env.SUPABASE_SERVICE_ROLE_KEY = before
    expect(one).toMatch(/^[0-9a-f]{32}$/)
  })

  it('off: the page data holds no line or unit price at all', () => {
    const v = view()
    expect(v.lines).toEqual([])
    expect(v.smallOrderRules).toBeUndefined()
    expect([...v.required, ...v.options].filter((l) => 'cents' in l).map((l) => l.id)).toEqual(['c'])
    for (const k of ['unit_price', 'line_total', 'lineCents', 'subtotalCents', 'priceCents']) expect(Array.from(keysIn(v))).not.toContain(k)
    expect(JSON.stringify({ ...v, fingerprint: '' })).not.toMatch(LINE_AMOUNTS)
    expect(v.price).toEqual({ totalCents: 92250, discountCents: 0, taxRows: expect.any(Array), autoLines: [] })
  })

  it('off: the price API answers totals only, and follows the ticked options', async () => {
    const ask = async (selectedIds: string[]) => {
      opened.mockResolvedValue({ link: {}, ctx: context() })
      const res = await POST(new Request('http://x/api/q/t/price', { method: 'POST', body: JSON.stringify({ selectedIds }) }), { params: { token: 't' } })
      return (await res.json()) as { price: { totalCents: number }; fingerprint: string }
    }
    const without = await ask([])
    expect(without.price.totalCents).toBe(44250)
    expect((await ask(['d'])).price.totalCents).toBe(92250)
    for (const k of ['cents_each', 'unit_price', 'line_total', 'lineCents', 'subtotalCents', 'lines']) expect(Array.from(keysIn(without))).not.toContain(k)
    expect(JSON.stringify({ ...without, fingerprint: '' })).not.toMatch(LINE_AMOUNTS)
  })

  it('are off unless the owner turned them on', () => {
    expect(showsLinePrices(null)).toBe(false)
    expect(showsLinePrices({ profile: { id: 'lawn_landscape' } })).toBe(false)
    expect(showsLinePrices({ proposalContent: { showLinePrices: 'yes' } })).toBe(false)
    expect(showsLinePrices({ proposalContent: { showLinePrices: true } })).toBe(true)
  })

  it('off: the quote page lists the items with no line price or subtotal, and the total is right', () => {
    for (const v of [view(), view(false)]) {
      const html = renderToStaticMarkup(<QuoteClient token="t" view={v} />)
      for (const s of ['3-gallon plants', 'Quantity: 5', 'Front bed', 'Soft wash', 'Mulch refresh']) expect(html).toContain(s)
      for (const s of ['$167.50', '$300.00', '$480.00', 'Subtotal']) expect(html).not.toContain(s)
      expect(html).toContain('-$25.00') // a discount line still shows what it saves
      expect(html).toMatch(/data-testid="quote-total"[^>]*>\$922\.50</)
      expect(html).toContain('$461.25') // deposit
    }
  })

  it('on: the quote page prints them as before', () => {
    const html = renderToStaticMarkup(<QuoteClient token="t" view={view(true)} />)
    for (const s of ['$167.50', '$300.00', '$480.00', 'Subtotal', '$922.50']) expect(html).toContain(s)
  })

  it('the approval copy follows what was signed; one signed before this still prints its prices', () => {
    const off = pdf(false)
    for (const s of ['3-gallon plants (5)', 'Soft wash', '$922.50', '$461.25', '-$25.00']) expect(off).toContain(s)
    for (const s of ['$167.50', '$300.00', 'Subtotal']) expect(off).not.toContain(s)
    const old = pdf()
    for (const s of ['$167.50', '$300.00', 'Subtotal']) expect(old).toContain(s)
  })
})

describe('the agreement name before approving', () => {
  const page = (agreementName?: string) =>
    renderToStaticMarkup(<QuoteClient token="t" view={buildQuoteView({ ctx: { ...context(), ...(agreementName ? { agreementName } : {}) }, state: 'open', company: { name: 'Precision', phone: '', email: '', logoHref: null }, approval: null })} />)
  it('says what the signed copy will be titled, only when the company named it', () => {
    expect(page('Contractor Agreement')).toContain('Your signed copy will be titled “Contractor Agreement”.')
    expect(page()).not.toContain('signed copy will be titled')
  })
})
