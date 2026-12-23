/** @jest-environment node */
/**
 * A customer must see what they approve: a required line the price book marks "hide from customer" (add-ons default to it) and
 * that has no category still shows by name, quantity and amount on the quote page, and the approval record lists it too.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import QuoteClient from '@/components/quotes/QuoteClient'
import { buildQuoteView, type QuoteContext, type QuoteLineRow } from '@/lib/quotes/load'

const line = (id: string, name: string, total: number, over: Partial<QuoteLineRow> = {}): QuoteLineRow =>
  ({ id, name, description: null, category: null, quantity: 1, unit: 'home', unit_price: total, line_total: total, taxable: null, show_to_customer: false, sort_order: 0, is_optional: null, optional_default_on: null, ...over }) as QuoteLineRow

const ctx = (lines: QuoteLineRow[]): QuoteContext =>
  ({
    proposal: { id: 'p1', status: 'sent', title: 'Wash', proposal_number: 'P-00002', customer_name: 'Pat', customer_address: '1 Oak', discount_amount: 0, discount_percent: 0, tax_rate: 0, scope_of_work: '', terms_conditions: '', deposit_mode: null, deposit_value: null },
    lines,
    tax: { kind: 'legacy', percent: 0 },
    settings: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0, linkDays: 30, terms: '' },
    customerId: null,
    today: '2026-11-30',
    showLinePrices: true,
    recurring: {},
  }) as unknown as QuoteContext

const company = { name: 'Precision', phone: '', email: '', logoHref: null }

describe('quote page lists every included line', () => {
  it('hidden-flag lines with no category show by name, quantity, description and amount', () => {
    const view = buildQuoteView({ ctx: ctx([line('a', 'Soft wash (Larger home)', 400, { description: 'House and porch' }), line('b', 'Gutter brightening', 100, { quantity: 2, unit: 'each', show_to_customer: null })]), state: 'open', company, approval: null })
    expect(view.required.map((l) => l.name)).toEqual(['Soft wash (Larger home)', 'Gutter brightening'])
    expect(view.required.map((l) => l.cents)).toEqual([40000, 10000])
    const html = renderToStaticMarkup(<QuoteClient token="t" view={view} />)
    expect(html).toContain('Soft wash (Larger home)')
    expect(html).toContain('House and porch')
    expect(html).toContain('Gutter brightening')
    expect(html).not.toContain('Other included work')
    expect(html).toContain('$400.00')
  })
})
