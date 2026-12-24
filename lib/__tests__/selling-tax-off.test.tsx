/** @jest-environment node */
/** A company with sales tax off prints no zero tax row on the customer PDF; a quote that carries tax still shows it. */
jest.mock('@react-pdf/renderer', () => ({ Document: 'document', Page: 'page', Text: 'text', View: 'view', StyleSheet: { create: (s: unknown) => s }, Image: 'image' }))

import { readFileSync } from 'fs'
import { join } from 'path'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProposalPDFv2, type ProposalPDFData } from '@/components/ProposalPDFv2'

const quote = (tax_rate: number, tax_amount: number, sales_tax_off?: boolean): ProposalPDFData => ({
  proposal: { id: 'p1', proposal_number: 'Q-1', customer_name: 'Pat', customer_address: '1 Main St', title: 'Quote', status: 'sent', subtotal: 1000, discount_amount: 0, discount_percent: 0, tax_rate, tax_amount, total: 1000 + tax_amount, created_at: '2026-11-01T12:00:00Z' },
  lineItems: [],
  company: { name: 'Company', ...(sales_tax_off ? { sales_tax_off } : {}) },
})
const text = (d: ProposalPDFData) => renderToStaticMarkup(<ProposalPDFv2 data={d} />)

describe('sales tax off: the customer PDF', () => {
  it('prints no zero tax row', () => expect(text(quote(0, 0, true))).not.toContain('Tax ('))
  it('still prints tax a quote really carries', () => expect(text(quote(6, 60, true))).toContain('Tax (6%)'))
  it('leaves a company with tax on as before', () => expect(text(quote(0, 0))).toContain('Tax (0%)'))
  it('the page is told only when the setting is off, and the builder hides the rate box then', () => {
    const src = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    expect(src('app/api/proposals/[id]/route.ts')).toContain('enabled === false ? { sales_tax_off: true } : {}')
    expect(src('app/proposals/builder/page.tsx')).toContain('taxRateIds === null ? (chargesTax || (savedQuote?.taxRate ?? 0) > 0) && (')
  })
})
