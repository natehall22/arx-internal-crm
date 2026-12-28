/** @jest-environment node */
/**
 * One document, one line list: a non-roofing company's proposal PDF lists every line like its quote page does (whatever the
 * line's show_to_customer says); roofing keeps the flag. The default is no per-line prices (`linePrices: false`, an owner setting), so content
 * carries that key; a company that turned prices on, and snapshots saved before it, have no key and print them.
 */
jest.mock('@react-pdf/renderer', () => ({ Document: 'document', Page: 'page', Text: 'text', View: 'view', StyleSheet: { create: (s: unknown) => s }, Image: 'image' }))

import { renderToStaticMarkup } from 'react-dom/server'

import { ProposalPDFv2, type ProposalPDFData } from '@/components/ProposalPDFv2'
import { approvalAuthorizesWork, resolveOrgProfile } from '@/lib/org-profile'
import { resolveProposalContent } from '@/lib/proposal-content'

const li = (name: string, show: boolean, adder: boolean) => ({ id: name, category: 'addons', name, unit: 'home', quantity: 1, unit_price: 400, line_total: 400, is_adder: adder, show_to_customer: show })
const data = (settings: unknown): ProposalPDFData => ({
  proposal: { id: 'p1', proposal_number: 'P-2', customer_name: 'Pat', customer_address: '1 Oak', title: 'Wash', status: 'sent', subtotal: 800, discount_amount: 0, discount_percent: 0, tax_rate: 0, tax_amount: 0, total: 800, created_at: '2026-11-01T12:00:00Z' },
  lineItems: [li('Soft wash', false, true), li('Shown line', true, false)],
  company: { name: 'Precision', short_name: 'Precision', original: false },
  content: resolveProposalContent({ settings }, resolveOrgProfile(settings)),
})
const html = (d: ProposalPDFData) => renderToStaticMarkup(<ProposalPDFv2 data={d} />)

describe('proposal PDF line list', () => {
  it('non-roofing lists a hidden-flag add-on with no category-based filtering', () => {
    const d = data({ profile: { id: 'lawn_landscape', version: 1 } })
    expect(d.content?.listAllLines).toBe(true)
    expect(html(d)).toContain('Soft wash')
  })
  it('roofing still hides a flagged line, and its content has no listAllLines key', () => {
    const d = data({})
    expect('listAllLines' in (d.content ?? {})).toBe(false)
    const out = html(d)
    expect(out).not.toContain('Soft wash')
    expect(out).toContain('Shown line')
  })
})

describe('proposal PDF per-line prices', () => {
  // A line amount nothing else on the page equals, so a match can only be the line's own price.
  const priced = (settings: unknown): ProposalPDFData => {
    const d = data(settings)
    return { ...d, lineItems: [{ ...li('Shown line', true, false), unit_price: 437, line_total: 437 }] }
  }
  it('roofing: Project Includes has no Total column or line amount, the investment total still prints', () => {
    const d = priced({})
    expect(d.content?.linePrices).toBe(false)
    const out = html(d)
    expect(out).toContain('Shown line')
    expect(out).toContain('Project Includes')
    expect(out).not.toContain('437')
    expect(out).not.toMatch(/>Total</)
    expect(out).toContain('800')
  })
  it('lawn and cleaning print the per-line price once the owner turns it on', () => {
    for (const id of ['lawn_landscape', 'exterior_cleaning']) {
      const d = priced({ profile: { id, version: 1 }, proposalContent: { showLinePrices: true } })
      expect('linePrices' in (d.content ?? {})).toBe(false)
      const out = html(d)
      expect(out).toContain('437')
      expect(out).toMatch(/>Total</)
    }
  })
  it('prices off: a shown discount line still prints its amount; a percent line prints without its rate; positives stay unpriced', () => {
    const d = priced({})
    const lines = [
      { ...li('Tear off', true, false), unit: 'sq', quantity: 20, unit_price: 437, line_total: 8740 },
      { ...li('Overhead', true, false), unit: 'percent', quantity: 10, unit_price: 10, line_total: 874 },
      { ...li('Loyalty credit', true, false), unit: 'ea', quantity: 1, unit_price: -251, line_total: -251 },
    ]
    const out = html({ ...d, lineItems: lines })
    expect(out).toContain('251')
    expect(out).not.toContain('8,740')
    expect(out).not.toContain('874')
    expect(out).toContain('Overhead')
    expect(out).not.toMatch(/>10</)
    expect(out).toContain('Tear off')
  })
  it('prices off: no Subtotal on the investment page; the quote switch cannot bring it or line prices back', () => {
    const d = priced({})
    expect(html(d)).not.toContain('Subtotal')
    expect(html({ ...d, proposal: { ...d.proposal, show_only_total_investment: false } })).not.toContain('Subtotal')
    expect(html(priced({ proposalContent: { showLinePrices: true } }))).toContain('Subtotal')
    expect(html({ ...priced({ proposalContent: { showLinePrices: true } }), proposal: { ...d.proposal, show_only_total_investment: true } })).not.toContain('Subtotal')
  })
  it('a snapshot saved before this (no linePrices key) still prints the price, so a rebuilt old PDF is unchanged', () => {
    const d = priced({})
    const old = { ...d, content: { ...d.content!, linePrices: undefined } }
    expect(html(old)).toContain('437')
  })
})

import { defaultShowToCustomer, defaultOrgProfile } from '@/lib/org-profile'

describe('new price-book add-on default', () => {
  it('roofing keeps hidden-by-default; every other profile lists the line', () => {
    expect(defaultShowToCustomer(defaultOrgProfile())).toBe(false)
    expect(defaultShowToCustomer(resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 1 } }))).toBe(true)
    expect(defaultShowToCustomer(resolveOrgProfile({ profile: { id: 'exterior_cleaning', version: 1 } }))).toBe(true)
  })
})

describe('proposal PDF note', () => {
  const note = (settings: unknown) => html(data(settings)).match(/This is a [^<]*/)?.[0]
  const LAWN = { profile: { id: 'lawn_landscape' }, terms: { agreement: 'Contractor Agreement' } }
  it('roofing says exactly what it always said; a company without online approval uses its own words', () => {
    expect(note({})).toBe('This is a proposal, not a contract. Work is authorized on the Installation Agreement.')
    expect(note(LAWN)).toBe('This is a quote, not a contract. Work is authorized on the Contractor Agreement.')
  })
  it('a company whose customers approve online: approving authorizes the work, in its own word', () => {
    const content = resolveProposalContent({ settings: LAWN }, resolveOrgProfile(LAWN), { approvalAuthorizes: true })
    const out = html({ ...data(LAWN), content })
    expect(out).toContain('Work is authorized when you approve this quote.')
    expect(out).not.toMatch(/not a contract|Contractor Agreement|Installation Agreement/)
    expect('approvalAuthorizes' in resolveProposalContent({ settings: {} }, resolveOrgProfile({}))).toBe(false)
  })
  it('which companies: online approval and no built-in contracts, never the original company', () => {
    const lawn = resolveOrgProfile(LAWN)
    expect(approvalAuthorizesWork(lawn, true)).toBe(true)
    expect(approvalAuthorizesWork(lawn, false)).toBe(false)
    expect(approvalAuthorizesWork(resolveOrgProfile({}), true, true)).toBe(false)
    expect(approvalAuthorizesWork(resolveOrgProfile({}), false, true)).toBe(false)
  })
  it('a copy saved before the word was stored rebuilds as it was sent', () => {
    const d = data({ profile: { id: 'lawn_landscape' } })
    const { noteWord: _dropped, ...content } = d.content!
    expect(html({ ...d, content })).toContain('This is a proposal, not a contract.')
  })
})

describe('a quote with nothing to charge', () => {
  it('its PDF says "Draft, not priced"; every other PDF does not', () => {
    const d = data({})
    expect(html(d)).not.toContain('Draft, not priced')
    expect(html({ ...d, unpriced: true })).toContain('Draft, not priced')
  })
})
