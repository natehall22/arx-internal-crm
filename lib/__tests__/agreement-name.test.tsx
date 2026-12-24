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
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/components/signing/SigningStatus', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/contracts/SignaturePad', () => ({ __esModule: true, default: () => null }))

import pdfGolden from './fixtures/brand-documents-golden.json'
import ContractSigningForm from '@/app/contracts/sign/[token]/CustomerSigningForm'
import JobQuickLinks from '@/components/job/JobQuickLinks'
import ContractListItem from '@/components/contracts/ContractListItem'
import { agreementNamesFor, withAgreementNames } from '@/lib/contracts/agreement-names'
import { changeOrderDocumentName, OTHER_CHANGE_ORDER_DOCUMENT } from '@/lib/contracts/change-order-wording'
import { buildContractReadyEmail, buildContractSignedEmail } from '@/lib/contracts/customer-emails'
import { generateContractPdf } from '@/lib/contracts/generatePdf'
import { agreementNameWhere, agreementTitle, agreementTitleInLabel, DEFAULT_AGREEMENT_NAME, noticeOfCancellation, signedAgreementTitle } from '@/lib/contracts/terms'
import { brandDocument, resolveOrgBrand } from '@/lib/org-brand'
import { cleanAgreementName, clientOrgProfile, coerceClientOrgProfile, ownAgreementName, resolveOrgProfile, t } from '@/lib/org-profile'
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
      expect(ownAgreementName(id === 'roofing' ? {} : { profile: { id } })).toBeNull()
    }
    expect(agreementTitle('installation')).toBe('Installation Agreement')
    expect(agreementTitle('repair', NAME)).toBe('Repair Agreement')
    expect(agreementTitle('contingency', NAME)).toBe('Insurance Contingency Agreement')
    expect(agreementTitleInLabel('installation')).toBe('Installation agreement')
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

  it.each([['ab'], ['x'.repeat(41)], ['<b>Agreement</b>'], ['Agreement {x}'], ['Install/Service Agreement'], ['123'], ['   '], [''], [null], [42], ['Line\u0000break']])('refuses %p', (v) => {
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
  it('words system, quote approvals, proposal footer', () => {
    const p = renamed({ profile: { id: 'lawn_landscape' } })
    expect(t(p, 'agreement')).toBe(NAME)
    expect(clientOrgProfile(p).terms.agreement).toBe(NAME)
    expect(signedAgreementTitle(NAME, 'P-00012')).toBe('Contractor Agreement P-00012')
    expect(resolveProposalContent({ settings: {} }, p).agreementWord).toBe(NAME)
  })

  it('PDF: named on the cover and as the document title', async () => {
    const buf = await generateContractPdf(contract('installation'), DOC, TZ, { agreementName: NAME })
    expect(runs(buf)).toContain(NAME)
    expect(buf.toString('latin1')).toContain(`/Title (${NAME})`)
  })

  it('signing page: heading is the document title', () => {
    const notice = noticeOfCancellation(pdfGolden.contractBase.customer_signed_at, DOC, TZ)
    render(<ContractSigningForm contract={contract('installation')} token="tok" brand={DOC} cancellationNotice={notice} agreementLabel={NAME} />)
    expect(screen.getAllByText(NAME).length).toBeGreaterThan(0)
    expect(screen.queryByText('Installation Agreement')).toBeNull()
  })

  it('no clause changes: a contingency PDF is the same bytes, an installation PDF differs only by its title', async () => {
    const text = async (type: string, agreementName: string) => runs(await generateContractPdf(contract(type), DOC, TZ, { agreementName }))
    expect(await text('contingency', NAME)).toEqual(await text('contingency', DEFAULT_AGREEMENT_NAME))
    expect((await text('installation', NAME)).filter((r) => r !== NAME)).toEqual(await text('installation', DEFAULT_AGREEMENT_NAME))
  })

  it('emails: subject and body', () => {
    const base = { brand: DOC, customerName: 'Jane', projectAddress: '12 Oak St', isContingency: false, projectCost: 1000 }
    const ready = buildContractReadyEmail({ ...base, agreementLabel: agreementTitle('installation', NAME), signingUrl: 'https://x/s', repName: 'Sam' })
    expect(ready.subject).toContain('Your Contractor Agreement is Ready to Sign')
    expect(ready.text).toContain('Your Contractor Agreement is ready')
    const signed = buildContractSignedEmail({ ...base, agreementLabel: NAME, customerPdfUrl: null })
    expect(signed.subject).toContain('Your Signed Contractor Agreement')
  })

  it('staff labels show the name each document went out under', () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => null })) as never
    const job = (name?: string) => ({ id: 'j1', installation_agreement: { status: 'completed', pdf_url: 'org/o/contracts/c.pdf', agreement_type: 'installation', agreement_name: name } })
    const a = render(<JobQuickLinks job={job(NAME) as never} />)
    expect(screen.getByRole('link', { name: /Contractor Agreement/ })).toBeTruthy()
    a.unmount()
    const b = render(<JobQuickLinks job={job() as never} />)
    expect(screen.getByRole('link', { name: /Installation agreement/ })).toBeTruthy()
    b.unmount()
    render(<ContractListItem contract={{ id: 'c1', status: 'completed', customer_signed_at: null, pdf_url: null, created_at: '2026-12-01T12:00:00Z', agreement_type: 'installation', agreement_name: NAME }} />)
    expect(screen.getByText(/Contractor Agreement created/)).toBeTruthy()
  })
})

/** A tiny stand-in for the service client: signing_envelopes, quote_approvals, orgs.settings->terms. */
function fakeAdmin(opts: { envelopeTitle?: string | null; companyWord?: string | null; failTable?: string; approval?: { agreementName?: string }; profileId?: string }) {
  const from = (table: string) => {
    const envelope = opts.envelopeTitle ? { id: 'e1', doc_id: 'c1', documents: [{ role: 'agreement', title: opts.envelopeTitle }] } : null
    const one = table === 'signing_envelopes' ? envelope
      : table === 'quote_approvals' ? (opts.approval ? { contract_id: 'c1', snapshot: opts.approval } : null)
      : table === 'orgs' ? { features: {}, profile: opts.profileId ? { id: opts.profileId } : null, terms: opts.companyWord ? { agreement: opts.companyWord } : null, entitlements: null }
      : null
    const error = opts.failTable === table ? { message: 'down', code: '500' } : null
    const chain: Record<string, unknown> = {}
    const self = () => chain
    Object.assign(chain, { select: self, eq: self, in: async () => ({ data: error ? null : one ? [one] : [], error }), maybeSingle: async () => ({ data: error ? null : one, error }) })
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

  it('not yet sent: the current name; a quote approval: the name its snapshot recorded', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ status: 'pending_customer' }))).toBe(NAME)
    const signed = row({ customer_signed_at: '2026-12-23T12:00:00Z', status: 'completed', quote_approval_id: 'qa1' })
    expect(await contractDocumentTitle(fakeAdmin({ companyWord: 'Work Order', approval: { agreementName: NAME } }), 'contract', signed)).toBe(NAME)
    expect(await contractDocumentTitle(fakeAdmin({ companyWord: NAME, approval: {} }), 'contract', signed)).toBe('Installation Agreement')
  })

  it('a renamed company sends new agreements under the new name; repair / contingency titles never change', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ agreement_type: 'repair', status: 'pending_customer' }))).toBe('Repair Agreement')
    expect(documentTitle('contract', row({}), NAME)).toBe(NAME)
    expect(documentTitle('change-order', { co_number: 'CO-2' })).toBe('Change Order CO-2')
  })

  it('staff lists: envelope title, approval snapshot, else the default; never today\'s word', async () => {
    const name = async (o: Parameters<typeof fakeAdmin>[0]) => (await agreementNamesFor(fakeAdmin({ companyWord: 'Work Order', ...o }), 'o1', ['c1', null])).get('c1')
    expect(await name({ envelopeTitle: NAME })).toBe(NAME)
    expect(await name({ approval: { agreementName: NAME } })).toBe(NAME)
    expect(await name({ approval: {} })).toBe('Installation Agreement')
    expect(await name({})).toBe('Installation Agreement')
  })

  it('a change order names the original by the name it was signed under', async () => {
    const lawn = { companyWord: NAME, profileId: 'lawn_landscape' }
    expect(await changeOrderDocumentName(fakeAdmin({ ...lawn, approval: { agreementName: NAME } }), 'o1', 'c1')).toBe(NAME)
    expect(await changeOrderDocumentName(fakeAdmin({ ...lawn, approval: {} }), 'o1', 'c1')).toBe(OTHER_CHANGE_ORDER_DOCUMENT)
    expect(await changeOrderDocumentName(fakeAdmin(lawn), 'o1', null)).toBe(OTHER_CHANGE_ORDER_DOCUMENT)
    expect(await changeOrderDocumentName(fakeAdmin({ envelopeTitle: 'Installation Agreement' }), 'o1', 'c1')).toBe('Installation Agreement')
    expect(await changeOrderDocumentName(fakeAdmin({ envelopeTitle: 'Repair Agreement' }), 'o1', 'c1')).toBe('Installation Agreement')
  })

  it('a failed read is never a guessed name: documents throw (and are retried), staff lists say "Agreement"', async () => {
    const pending = row({ status: 'pending_customer' })
    for (const failTable of ['signing_envelopes', 'orgs']) await expect(contractDocumentTitle(fakeAdmin({ companyWord: NAME, failTable }), 'contract', pending)).rejects.toThrow()
    for (const failTable of ['signing_envelopes', 'quote_approvals']) {
      await expect(agreementNamesFor(fakeAdmin({ failTable }), 'o1', ['c1'])).rejects.toThrow('down')
      expect(await withAgreementNames(fakeAdmin({ failTable }), 'o1', [{ id: 'c1' }])).toEqual([{ id: 'c1', agreement_name: 'Agreement' }])
    }
  })

  it('Settings says where the name shows for this company', () => {
    expect(agreementNameWhere({ builtIn: true, quoteApproval: false })).toMatch(/signing page/)
    const quotes = agreementNameWhere({ builtIn: false, quoteApproval: true })
    expect(quotes).toMatch(/approves a quote/)
    expect(quotes).not.toMatch(/signing page|email/)
  })
})
