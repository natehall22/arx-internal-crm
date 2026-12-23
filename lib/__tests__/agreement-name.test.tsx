/**
 * Each company's own name for its main signed agreement (Nathan, 2026-12-23: Precision calls theirs "Contractor Agreement").
 * One word in the existing words system (`t(profile, 'agreement')`, set by an owner in Settings, `settings.terms.agreement`);
 * default "Installation Agreement" (the original company unchanged); a sent or signed document keeps the name its envelope froze.
 */
import { fireEvent, render, screen } from '@testing-library/react'

// jsdom would resolve jsPDF's browser ES build; use the Node build the server uses (it needs Node's TextEncoder).
jest.mock('jspdf', () => {
  const { TextEncoder, TextDecoder } = require('util')
  Object.assign(globalThis, { TextEncoder, TextDecoder })
  return jest.requireActual('jspdf/dist/jspdf.node.min.js')
})
jest.mock('@/components/contracts/SignaturePad', () => ({ __esModule: true, default: () => null }))

import pdfGolden from './fixtures/brand-documents-golden.json'
import ContractSigningForm from '@/app/contracts/sign/[token]/CustomerSigningForm'
import JobQuickLinks from '@/components/job/JobQuickLinks'
import { changeOrderDocumentNameFor, OTHER_CHANGE_ORDER_DOCUMENT } from '@/lib/contracts/change-order-wording'
import { buildContractReadyEmail, buildContractSignedEmail } from '@/lib/contracts/customer-emails'
import { generateContractPdf } from '@/lib/contracts/generatePdf'
import { agreementTitle, agreementTitleInLabel, contingencyTerms, CONTINGENCY_TERMS, DEFAULT_AGREEMENT_NAME, noticeOfCancellation, signedAgreementTitle } from '@/lib/contracts/terms'
import { brandDocument, resolveOrgBrand } from '@/lib/org-brand'
import { cleanAgreementName, clientOrgProfile, coerceClientOrgProfile, hasCustomAgreementName, resolveOrgProfile, t } from '@/lib/org-profile'
import { mergeOrgSettings } from '@/lib/org-settings'
import { resolveProposalContent } from '@/lib/proposal-content'
import { contractDocumentTitle, documentTitle, envelopeTitle } from '@/lib/signing/envelope'
import { DEFAULT_TIMEZONE as TZ } from '@/lib/timezone'

const NAME = 'Contractor Agreement'
const DOC = brandDocument(resolveOrgBrand({ name: 'Precision Maintenance', phone: '(407) 555-0100', email: 'office@example.com', address: '1 Main St\nOrlando, FL 32801', settings: { brand: null } }))
const renamed = (extra: Record<string, unknown> = {}) => resolveOrgProfile({ ...extra, terms: { agreement: NAME } })
const contract = (type: string) => ({ ...pdfGolden.contractBase, agreement_type: type, rep_signature_data: '', rep_name: 'Sam Rep' }) as never

/** Every text run jsPDF draws (uncompressed content streams). */
const runs = (buf: Buffer) => Array.from(buf.toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g), (m) => m[1].replace(/\\([()\\])/g, '$1'))

describe('the default is unchanged', () => {
  it('every profile with nothing stored says "Installation Agreement"', () => {
    expect(DEFAULT_AGREEMENT_NAME).toBe('Installation Agreement')
    for (const id of ['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder', 'service_trades']) {
      const p = resolveOrgProfile(id === 'roofing' ? {} : { profile: { id } })
      expect(t(p, 'agreement')).toBe('Installation Agreement')
      expect(hasCustomAgreementName(p)).toBe(false)
    }
    expect(agreementTitle('installation')).toBe('Installation Agreement')
    expect(agreementTitle('repair', NAME)).toBe('Repair Agreement')
    expect(agreementTitle('contingency', NAME)).toBe('Insurance Contingency Agreement')
    expect(agreementTitleInLabel('installation')).toBe('Installation agreement')
    expect(CONTINGENCY_TERMS).toEqual(contingencyTerms('Installation Agreement'))
    expect(changeOrderDocumentNameFor(resolveOrgProfile({}))).toBe('Installation Agreement')
    expect(changeOrderDocumentNameFor(resolveOrgProfile({ profile: { id: 'lawn_landscape' } }))).toBe(OTHER_CHANGE_ORDER_DOCUMENT)
    expect(signedAgreementTitle(DEFAULT_AGREEMENT_NAME, 'P-00012')).toBe('Signed agreement P-00012')
    // roofing proposal snapshots carry no new key
    expect('agreementWord' in resolveProposalContent({ settings: {} }, resolveOrgProfile({}))).toBe(false)
  })

  it('the default PDF has no title property and no extra cover line (golden hashes live in org-brand-documents)', async () => {
    const buf = await generateContractPdf(contract('installation'), DOC, TZ, { agreementName: DEFAULT_AGREEMENT_NAME })
    expect(buf.toString('latin1')).not.toMatch(/\/Title \(/)
    expect(runs(buf)).not.toContain('Installation Agreement')
  })
})

describe('validation', () => {
  it.each([
    ['Contractor Agreement', 'Contractor Agreement'],
    ['  Contractor   Agreement ', 'Contractor Agreement'],
    ["Owner's Service & Work Order (2027)", "Owner's Service & Work Order (2027)"],
    ['Job', 'Job'],
  ])('accepts %p', (v, out) => expect(cleanAgreementName(v)).toBe(out))

  it.each([['ab'], ['x'.repeat(41)], ['<b>Agreement</b>'], ['Agreement {x}'], ['123'], ['   '], [''], [null], [42], ['Line\u0000break']])('refuses %p', (v) => {
    expect(cleanAgreementName(v)).toBeNull()
  })

  it('a bad stored value is ignored, and the wire copy carries only a valid word', () => {
    expect(t(resolveOrgProfile({ terms: { agreement: '<script>' } }), 'agreement')).toBe(DEFAULT_AGREEMENT_NAME)
    expect(coerceClientOrgProfile({ id: 'lawn_landscape', terms: { agreement: NAME } }).terms.agreement).toBe(NAME)
    expect(coerceClientOrgProfile({ id: 'roofing', terms: { agreement: 'x' } }).terms.agreement).toBe(DEFAULT_AGREEMENT_NAME)
  })

  it('settings.terms is written only per key at path [terms]', async () => {
    const rpc = jest.fn()
    const r = await mergeOrgSettings({ rpc } as never, 'org-1', { terms: { agreement: NAME } })
    expect(r.error).toMatch(/path \[terms\]/)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('a custom name flows everywhere new', () => {
  it('words system, change orders, quote approvals, proposal footer', () => {
    const p = renamed({ profile: { id: 'lawn_landscape' } })
    expect(t(p, 'agreement')).toBe(NAME)
    expect(clientOrgProfile(p).terms.agreement).toBe(NAME)
    expect(changeOrderDocumentNameFor(p)).toBe(NAME)
    expect(signedAgreementTitle(NAME, 'P-00012')).toBe('Contractor Agreement P-00012')
    expect(resolveProposalContent({ settings: {} }, p).agreementWord).toBe(NAME)
  })

  it('PDF: named on the cover and as the document title', async () => {
    const buf = await generateContractPdf(contract('installation'), DOC, TZ, { agreementName: NAME })
    expect(runs(buf)).toContain(NAME)
    expect(buf.toString('latin1')).toContain(`/Title (${NAME})`)
  })

  it('signing page: heading is the document title; a contingency names the final agreement on screen and in its PDF alike', async () => {
    const notice = noticeOfCancellation(pdfGolden.contractBase.customer_signed_at, DOC, TZ)
    const a = render(<ContractSigningForm contract={contract('installation')} token="tok" brand={DOC} cancellationNotice={notice} agreementLabel={NAME} installName={NAME} />)
    expect(screen.getAllByText(NAME).length).toBeGreaterThan(0)
    expect(screen.queryByText('Installation Agreement')).toBeNull()
    a.unmount()

    render(<ContractSigningForm contract={contract('contingency')} token="tok" brand={DOC} cancellationNotice={notice} installName={NAME} />)
    expect(screen.getByText(/A final Contractor Agreement is required before work begins/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /View Full Terms and Conditions/ }))
    const shown = screen.getByTestId('agreement-terms').textContent ?? ''
    expect(shown).toContain('subject to a final Contractor Agreement before construction starts')
    const pdf = runs(await generateContractPdf(contract('contingency'), DOC, TZ, { agreementName: NAME })).join(' ')
    expect(pdf).toContain('final Contractor')
  })

  it('emails: subject and body', () => {
    const base = { brand: DOC, customerName: 'Jane', projectAddress: '12 Oak St', isContingency: false, projectCost: 1000 }
    const ready = buildContractReadyEmail({ ...base, agreementLabel: agreementTitle('installation', NAME), signingUrl: 'https://x/s', repName: 'Sam' })
    expect(ready.subject).toContain('Your Contractor Agreement is Ready to Sign')
    expect(ready.text).toContain('Your Contractor Agreement is ready')
    const signed = buildContractSignedEmail({ ...base, agreementLabel: NAME, customerPdfUrl: null })
    expect(signed.subject).toContain('Your Signed Contractor Agreement')
    const contingency = buildContractReadyEmail({ ...base, isContingency: true, agreementLabel: 'Insurance Contingency Agreement', signingUrl: 'https://x/s', repName: 'Sam', installName: NAME })
    expect(contingency.text).toContain('Not required until final Contractor Agreement')
  })

  it('staff labels: job quick links and labels follow the company word', () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => null })) as never
    expect(agreementTitleInLabel('installation', NAME)).toBe(NAME)
    const orgProfile = clientOrgProfile(renamed({ profile: { id: 'lawn_landscape' } }))
    const job = { id: 'j1', installation_agreement: { status: 'completed', pdf_url: 'org/o/contracts/c.pdf', agreement_type: 'installation' } }
    render(<JobQuickLinks job={job as never} orgProfile={orgProfile} />)
    expect(screen.getByRole('link', { name: /Contractor Agreement/ })).toBeTruthy()
  })
})

/** A tiny stand-in for the service client: signing_envelopes by doc, orgs.settings->terms. */
function fakeAdmin(opts: { envelopeTitle?: string | null; companyWord?: string | null }) {
  const from = (table: string) => {
    const chain: Record<string, unknown> = {}
    const self = () => chain
    Object.assign(chain, {
      select: self,
      eq: self,
      maybeSingle: async () => {
        if (table === 'signing_envelopes') return { data: opts.envelopeTitle ? { id: 'e1', documents: [{ role: 'agreement', title: opts.envelopeTitle }] } : null, error: null }
        if (table === 'orgs') return { data: { features: {}, profile: null, terms: opts.companyWord ? { agreement: opts.companyWord } : null, entitlements: null }, error: null }
        return { data: null, error: null }
      },
    })
    return chain
  }
  return { from } as never
}

describe('history: a document keeps the name it went out under', () => {
  const row = (extra: Record<string, unknown>) => ({ id: 'c1', org_id: 'o1', agreement_type: 'installation', ...extra })

  it('the envelope froze the old name: the signed record keeps it after a rename', async () => {
    const admin = fakeAdmin({ envelopeTitle: 'Installation Agreement', companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ customer_signed_at: '2026-12-01T12:00:00Z', status: 'completed' }))).toBe('Installation Agreement')
    expect(envelopeTitle({ documents: [{ role: 'agreement', title: 'Installation Agreement' }] } as never)).toBe('Installation Agreement')
  })

  it('signed before envelopes existed: the default name, whatever the company says today', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ customer_signed_at: '2026-06-01T12:00:00Z', status: 'completed' }))).toBe('Installation Agreement')
  })

  it('not yet sent / signed, or a quote approval just signed: the current name', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ status: 'pending_customer' }))).toBe(NAME)
    expect(await contractDocumentTitle(admin, 'contract', row({ customer_signed_at: '2026-12-23T12:00:00Z', status: 'completed', quote_approval_id: 'qa1' }))).toBe(NAME)
  })

  it('a renamed company sends new agreements under the new name; repair / contingency titles never change', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ agreement_type: 'repair', status: 'pending_customer' }))).toBe('Repair Agreement')
    expect(documentTitle('contract', row({}), NAME)).toBe(NAME)
    expect(documentTitle('change-order', { co_number: 'CO-2' })).toBe('Change Order CO-2')
  })
})
