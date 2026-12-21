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

describe('door sale (16 CFR 429): cancel statement by the signature, Notice of Cancellation twice, bold and 10pt or more', () => {
  const facts = { transactionDate: '2026-12-21', cancelBy: '2026-12-24', sellerName: 'Clean Co LLC', sellerAddress: ['1 Main St', 'Concord, NC 28025'] }
  const html = renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: snap({ drawnSignature: PNG, doorSaleCancel: facts }) } as never, { name: 'Co' }, { name: '', address: '' })} />)
  const count = (needle: string) => html.split(needle).length - 1

  it('prints the statement once, beside the signature, in bold type of 10pt or more', () => {
    expect(count('You, the buyer, may cancel this transaction at any time prior to midnight of the third business day after the date of this transaction.')).toBe(1)
    const at = html.indexOf('You, the buyer, may cancel')
    const tag = html.slice(html.lastIndexOf('<pdf-text', at), at)
    expect(tag).toMatch(/font-family:Helvetica-Bold/)
    expect(Number(/font-size:([\d.]+)px/.exec(tag)?.[1])).toBeGreaterThanOrEqual(10)
    expect(at).toBeLessThan(html.indexOf('signed with a finger on screen'))
  })

  it('the filled-in notice follows on two pages of its own, every line bold and 10pt or more', () => {
    expect(count('pdf-page')).toBe(2 * 3) // agreement + two notice copies (open + close tags)
    expect(count('>Notice of Cancellation<')).toBe(2)
    expect(count('Date of transaction: Monday, December 21, 2026')).toBe(2)
    expect(count('NOT LATER THAN MIDNIGHT OF Thursday, December 24, 2026')).toBe(2)
    expect(count('Clean Co LLC')).toBe(2)
    expect(count('I HEREBY CANCEL THIS TRANSACTION.')).toBe(2)
    const notice = html.slice(html.indexOf('>Notice of Cancellation<'))
    for (const m of Array.from(notice.matchAll(/<pdf-text style="([^"]*)"/g))) {
      expect(m[1]).toMatch(/font-family:Helvetica-Bold/)
      expect(Number(/font-size:([\d.]+)px/.exec(m[1])?.[1])).toBeGreaterThanOrEqual(10)
    }
  })

  it('signed on the rep\u2019s phone: says so, and names the representative', () => {
    const ev = { version: 1, repUserId: 'u1', repName: 'Riley Rep', customerEmail: 'pat@x.test', customerPhone: null, readAloudAt: 'x', consentVersion: 'v1', consentAt: 'x', gps: null, ip: null, userAgent: null, codeVerifiedAt: '2026-12-21T15:00:00Z', codeSentTo: 'p•••@x.test', photoPath: null }
    const h = renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: snap({ drawnSignature: PNG, doorSaleCancel: facts, inPerson: ev }) } as never, { name: 'Co' }, { name: '', address: '' })} />)
    expect(h).toContain('Signed in person by Pat Doe')
    expect(h).toContain('Riley Rep')
    expect(h).toContain('a code sent to their own email')
  })

  it('every other approval has no statement and no notice pages', () => {
    const plain = renderToStaticMarkup(<QuoteApprovalPDF data={approvalPdfData({ ...base, snapshot: snap({ drawnSignature: PNG }) } as never, { name: 'Co' }, { name: '', address: '' })} />)
    expect(plain).not.toMatch(/may cancel this transaction|Notice of Cancellation/)
    expect(plain.split('pdf-page').length - 1).toBe(2)
  })
})
