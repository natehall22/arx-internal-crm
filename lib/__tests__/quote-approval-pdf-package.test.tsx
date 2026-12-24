/** @jest-environment node */
/** Approval PDF: a package prints its TERM total; an ordinary plan keeps the first-season estimate sentence (one rule: recurringValueLines). */
jest.mock('@react-pdf/renderer', () => ({ Document: 'pdf-document', Page: 'pdf-page', Text: 'pdf-text', View: 'pdf-view', Image: 'pdf-image', StyleSheet: { create: (s: unknown) => s } }))
import { renderToStaticMarkup } from 'react-dom/server'
import { QuoteApprovalPDF } from '@/components/QuoteApprovalPDF'
import { approvalPdfData } from '@/lib/quotes/pdf'
import { approvalHasPackage, recurringValueLines } from '@/lib/quotes/recurring'

const base = {
  id: 'a1', typed_name: 'Pat Doe', approved_at: '2026-12-10T12:00:00Z', approved_ip: '1.2.3.4', subtotal_cents: 0, discount_cents: 0, tax_cents: 0, total_cents: 0, deposit_cents: 0,
}
const snap = (recurring: unknown[]) => ({ proposalNumber: 'P-1', title: 'T', terms: '', customer: { name: 'Pat', address: '1 Oak' }, lines: [], declinedIds: [], taxLines: [], taxableCents: 0, legacyTax: true, deposit: { mode: 'none', percent: 0, cents: 0 }, planOnly: true, recurring })
const gold = { lineId: 'r1', name: 'Gold', description: '', templateId: 't', templateName: 'Gold', templateVersion: 1, startDate: '2027-01-01', weekday: null, priceCents: 16900, billingBasis: 'per_month', detail: 'd', termsLine: 'x', optional: false, chosen: true, estimatedVisits: 30, firstSeasonCents: 202800, package: { termMonths: 12, months: 12, taxable: true } }
const mow = { ...gold, lineId: 'r2', name: 'Mowing', priceCents: 4500, billingBasis: 'per_visit', firstSeasonCents: 72000, package: undefined }

const pdfText = (recurring: unknown[]) => {
  const data = approvalPdfData({ ...base, snapshot: snap(recurring) } as never, { name: 'Co' } as never, { name: 'Pat', address: '1 Oak' })
  return renderToStaticMarkup(<QuoteApprovalPDF data={data} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

describe('approval PDF recurring value line', () => {
  it('a package line prints "12-month membership: 12 × $169/mo = $2,028 + tax", never "first-season"', () => {
    const t = pdfText([gold])
    expect(t).toContain('12-month membership: 12 × $169/mo = $2,028 + tax')
    expect(t).not.toMatch(/first-season/)
  })
  it('a plain plan line keeps the first-season sentence, byte for byte', () => {
    const t = pdfText([mow])
    expect(t).toContain('Estimated first-season value of the recurring service (counted in the sale, billed as it is performed): $720.00')
    expect(t).not.toMatch(/membership/)
  })
  it('both on one approval: one line each; unchosen lines count for nothing', () => {
    expect(recurringValueLines([gold, mow, { ...mow, chosen: false, firstSeasonCents: 99999 }])).toEqual([
      '12-month membership: 12 × $169/mo = $2,028 + tax',
      'Estimated first-season value of the recurring service (counted in the sale, billed as it is performed): $720.00',
    ])
    expect(recurringValueLines([{ ...gold, package: { termMonths: 12, months: 12, taxable: false } }])).toEqual(['12-month membership: 12 × $169/mo = $2,028'])
  })
  it('the staff card label follows the snapshot (term total vs first season)', () => {
    expect(approvalHasPackage({ snapshot: { recurring: [gold] } })).toBe(true)
    expect(approvalHasPackage({ snapshot: { recurring: [mow] } })).toBe(false)
    expect(approvalHasPackage({ snapshot: { recurring: [{ ...gold, chosen: false }] } })).toBe(false)
  })
})

describe('approval PDF heading', () => {
  const heading = (extra: object) => renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: { ...snap([mow]), ...extra } } as never, { name: 'Co' }, { name: '', address: '' })} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  it('a company that named its agreement: that name, then the quote number and day', () => {
    const t = heading({ agreementName: 'Contractor Agreement', proposalNumber: 'P-12' })
    expect(t).toContain('Contractor Agreement Quote P-12, approved Dec 10, 2026')
    expect(t).not.toContain('Approved Quote')
  })
  it('no name on the snapshot: "Approved Quote P-12" exactly as before', () => expect(heading({ proposalNumber: 'P-12' })).toContain('Approved Quote P-12'))
})
