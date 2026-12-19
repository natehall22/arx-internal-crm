/** @jest-environment node */
/** Door soft wash signed copy: the drawn signature is printed, the line reads one wash on its day, due after the wash, and no first-season sentence. */
jest.mock('@react-pdf/renderer', () => ({ Document: 'pdf-document', Page: 'pdf-page', Text: 'pdf-text', View: 'pdf-view', Image: 'pdf-image', StyleSheet: { create: (s: unknown) => s } }))
import { renderToStaticMarkup } from 'react-dom/server'
import { QuoteApprovalPDF } from '@/components/QuoteApprovalPDF'
import { approvalPdfData } from '@/lib/quotes/pdf'

const PNG = `data:image/png;base64,iVBORw0KGgo${'A'.repeat(300)}`
const base = { id: 'a1', typed_name: 'Pat Doe', approved_at: '2026-12-10T12:00:00Z', approved_ip: '1.2.3.4', subtotal_cents: 0, discount_cents: 0, tax_cents: 0, total_cents: 30000, deposit_cents: 0 }
const line = { lineId: 'r1', name: 'Siding soft wash', templateId: 't1', templateName: 'Siding soft wash', templateVersion: 1, startDate: '2027-04-06', weekday: null, priceCents: 30000, billingBasis: 'per_visit', detail: '$300 · one wash on Tuesday, April 6, 2027 · due after the wash', termsLine: 'Due after the wash.', optional: false, chosen: true, estimatedVisits: 1, firstSeasonCents: 30000, oneVisit: { subId: 's1' } }
const snap = (extra: Record<string, unknown>) => ({ proposalNumber: 'P-9', title: 'Siding soft wash', terms: 'Payment is due after the wash.', customer: { name: 'Pat Doe', address: '12 Maple Ct' }, lines: [], declinedIds: [], taxLines: [], taxableCents: 0, legacyTax: true, deposit: { mode: 'none', percent: 0, cents: 0 }, planOnly: true, recurring: [line], ...extra })

it('prints the drawing, the day, the price and "due after the wash"; never a first-season estimate or "Cancel anytime"', () => {
  const html = renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: snap({ drawnSignature: PNG }) } as never, { name: 'Co' }, { name: '', address: '' })} />)
  expect(html).toContain(`src="${PNG}"`)
  expect(html).toContain('Service approved')
  expect(html).toContain('$300 · one wash on Tuesday, April 6, 2027 · due after the wash')
  expect(html).toContain('Due after the wash.')
  expect(html).toContain('signed with a finger on screen')
  expect(html).toContain('Pat Doe')
  expect(html).toContain('12 Maple Ct')
  expect(html).not.toMatch(/first-season|Cancel anytime/i)
})

it('an approval without a drawing (every other quote) prints exactly the typed-name line as before', () => {
  const html = renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: snap({ recurring: [{ ...line, oneVisit: undefined, detail: '$45 per visit', termsLine: 'Billed after each visit. Cancel anytime.' }] }) } as never, { name: 'Co' }, { name: '', address: '' })} />)
  expect(html).not.toContain('pdf-image')
  expect(html).toContain('The customer typed their name and agreed to the terms above.')
  expect(html).toContain('Recurring service approved')
})
