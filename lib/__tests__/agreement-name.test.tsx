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
import PortalHomeView from '@/components/portal/PortalHomeView'
import { agreementsForAi } from '@/lib/ai-connector/tools/agreements'
import JobQuickLinks from '@/components/job/JobQuickLinks'
import ContractListItem from '@/components/contracts/ContractListItem'
import { agreementNamesFor, withAgreementNames } from '@/lib/contracts/agreement-names'
import { changeOrderDocumentName, OTHER_CHANGE_ORDER_DOCUMENT } from '@/lib/contracts/change-order-wording'
import { buildContractReadyEmail, buildContractSignedEmail } from '@/lib/contracts/customer-emails'
import { generateContractPdf } from '@/lib/contracts/generatePdf'
import { agreementNameWhere, agreementTitle, agreementTitleInLabel, DEFAULT_AGREEMENT_NAME, noticeOfCancellation, APPROVED_QUOTE_NAME } from '@/lib/contracts/terms'
import { brandDocument, resolveOrgBrand } from '@/lib/org-brand'
import { cleanAgreementName, clientOrgProfile, coerceClientOrgProfile, resolveOrgProfile, t } from '@/lib/org-profile'
import { approvedNoJob, approvedNoJobNext, approvedNoJobStep, buildStages, nextAction, quotesToFollowUp, quoteStanding, saleIsByApproval } from '@/lib/customer-file/stage'
import { buildJobStages } from '@/lib/portal/job-stages'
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
    }
    expect(agreementTitle('installation')).toBe('Installation Agreement')
    expect(agreementTitle('repair', NAME)).toBe('Repair Agreement')
    expect(agreementTitle('contingency', NAME)).toBe('Insurance Contingency Agreement')
    expect(agreementTitleInLabel('installation')).toBe('Installation agreement')
    // roofing proposal snapshots carry no new key
    for (const key of ['agreementWord', 'noteWord']) expect(key in resolveProposalContent({ settings: {} }, resolveOrgProfile({}))).toBe(false)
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
  it('words system, quote PDF note', () => {
    const p = renamed({ profile: { id: 'lawn_landscape' } })
    expect(t(p, 'agreement')).toBe(NAME)
    expect(clientOrgProfile(p).terms.agreement).toBe(NAME)
    expect(resolveProposalContent({ settings: {} }, p).agreementWord).toBe(NAME)
    expect(resolveProposalContent({ settings: {} }, p).noteWord).toBe('quote')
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

/** A tiny stand-in for the service client: signing_envelopes, order_form_contracts, orgs.settings->terms. */
function fakeAdmin(opts: { envelopeTitle?: string | null; companyWord?: string | null; failTable?: string; approval?: boolean; profileId?: string }) {
  const from = (table: string) => {
    const envelope = opts.envelopeTitle ? { id: 'e1', doc_id: 'c1', documents: [{ role: 'agreement', title: opts.envelopeTitle }] } : null
    const one = table === 'signing_envelopes' ? envelope
      : table === 'order_form_contracts' ? { id: 'c1', quote_approval_id: opts.approval ? 'qa1' : null }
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

  it('not yet sent: the current name; a quote approval is an approved quote, never the agreement', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ status: 'pending_customer' }))).toBe(NAME)
    const signed = row({ customer_signed_at: '2026-12-23T12:00:00Z', status: 'completed', quote_approval_id: 'qa1' })
    expect(await contractDocumentTitle(admin, 'contract', signed)).toBe(APPROVED_QUOTE_NAME)
  })

  it('a renamed company sends new agreements under the new name; repair / contingency titles never change', async () => {
    const admin = fakeAdmin({ envelopeTitle: null, companyWord: NAME })
    expect(await contractDocumentTitle(admin, 'contract', row({ agreement_type: 'repair', status: 'pending_customer' }))).toBe('Repair Agreement')
    expect(documentTitle('contract', row({}), NAME)).toBe(NAME)
    expect(documentTitle('change-order', { co_number: 'CO-2' })).toBe('Change Order CO-2')
  })

  it('staff lists: approved quote, envelope title, else the default; never today\'s word', async () => {
    const name = async (o: Parameters<typeof fakeAdmin>[0]) => (await agreementNamesFor(fakeAdmin({ companyWord: 'Work Order', ...o }), 'o1', ['c1', null])).get('c1')
    expect(await name({ envelopeTitle: NAME })).toBe(NAME)
    expect(await name({ approval: true })).toBe(APPROVED_QUOTE_NAME)
    // An envelope made while approvals carried the name does not turn the quote into an agreement.
    expect(await name({ approval: true, envelopeTitle: NAME })).toBe(APPROVED_QUOTE_NAME)
    expect(await name({})).toBe('Installation Agreement')
  })

  it('a change order names the original by the name it was signed under', async () => {
    const lawn = { companyWord: NAME, profileId: 'lawn_landscape' }
    expect(await changeOrderDocumentName(fakeAdmin({ ...lawn, envelopeTitle: NAME }), 'o1', 'c1')).toBe(NAME)
    expect(await changeOrderDocumentName(fakeAdmin({ ...lawn, approval: true }), 'o1', 'c1')).toBe(OTHER_CHANGE_ORDER_DOCUMENT)
    expect(await changeOrderDocumentName(fakeAdmin(lawn), 'o1', null)).toBe(OTHER_CHANGE_ORDER_DOCUMENT)
    expect(await changeOrderDocumentName(fakeAdmin({ envelopeTitle: 'Installation Agreement' }), 'o1', 'c1')).toBe('Installation Agreement')
    expect(await changeOrderDocumentName(fakeAdmin({ envelopeTitle: 'Repair Agreement' }), 'o1', 'c1')).toBe('Installation Agreement')
  })

  it('a failed read is never a guessed name: documents throw (and are retried), staff lists say "Agreement"', async () => {
    const pending = row({ status: 'pending_customer' })
    for (const failTable of ['signing_envelopes', 'orgs']) await expect(contractDocumentTitle(fakeAdmin({ companyWord: NAME, failTable }), 'contract', pending)).rejects.toThrow()
    for (const failTable of ['signing_envelopes', 'order_form_contracts']) {
      await expect(agreementNamesFor(fakeAdmin({ failTable }), 'o1', ['c1'])).rejects.toThrow('down')
      expect(await withAgreementNames(fakeAdmin({ failTable }), 'o1', [{ id: 'c1' }])).toEqual([{ id: 'c1', agreement_name: 'Agreement' }])
    }
  })

  it('Settings says where the name shows for this company', () => {
    expect(agreementNameWhere({ builtIn: true, quoteApproval: false })).toMatch(/signing page/)
    const quotes = agreementNameWhere({ builtIn: false, quoteApproval: true })
    expect(quotes).toMatch(/does not show on quotes: approving a quote is separate/)
    expect(quotes).toMatch(/Settings → Forms/)
    expect(quotes).not.toMatch(/signing page|email|change orders|job screens/)
  })
})

describe('an approved quote is never called signed', () => {
  const item = (agreement_name: string) => ({ id: 'c1', status: 'completed', customer_signed_at: '2026-12-10T12:00:00Z', pdf_url: 'org/o/quotes/a.pdf', created_at: '2026-12-10T12:00:00Z', agreement_type: 'installation' as const, agreement_name })
  it('staff list and job links', () => {
    const a = render(<ContractListItem contract={item(APPROVED_QUOTE_NAME)} />)
    expect(a.container.textContent).toMatch(/Approved.*Approved Quote created.*View Approved Quote/)
    expect(a.container.textContent).not.toMatch(/signed|agreement/i)
    a.unmount()
    const b = render(<ContractListItem contract={item(DEFAULT_AGREEMENT_NAME)} />)
    expect(b.container.textContent).toMatch(/^Signed.*Installation Agreement created.*Signed .*View Installation Agreement$/)
    b.unmount()
    expect(agreementTitleInLabel('installation', APPROVED_QUOTE_NAME)).toBe('Approved Quote')
  })
  it('the deal and account progress steps', () => {
    const deal = (byApproval?: boolean) => buildStages({ inspectionSet: true, hasProposal: true, signed: false, job: null, byApproval })
    expect(deal(true)[3].label).toBe('Approval')
    expect(nextAction(deal(true), false)?.label).toBe('Get it approved')
    const waiting = buildStages({ inspectionSet: true, hasProposal: true, signed: false, job: null, byApproval: true, quote: 'waiting' })
    expect(waiting[3]).toMatchObject({ label: 'Awaiting approval', state: 'current' })
    expect(nextAction(waiting, false)?.label).toBe('Follow up on proposal')
    const approved = buildStages({ inspectionSet: true, hasProposal: true, signed: true, job: null, byApproval: true, quote: 'waiting' })
    expect(approved[3]).toMatchObject({ label: 'Approved', state: 'done' })
    // A signature company is untouched by a given quote.
    expect(buildStages({ inspectionSet: true, hasProposal: true, signed: false, job: null, quote: 'accepted' })[3]).toMatchObject({ label: 'Signed', state: 'current' })
    expect(deal()[3].label).toBe('Signed')
    expect(nextAction(deal(), false)?.label).toBe('Get it signed')
    const job = { status: 'sold', materialsKey: 'none' as const, hasScheduledTrade: false, paidInFull: false }
    expect(buildJobStages({ ...job, approvedQuote: true })[0].label).toBe('Approved')
    expect(buildJobStages(job)[0].label).toBe('Signed')
  })
  it('the approval step goes by where the quotes stand', () => {
    const q = (status: string, accepted_at: string | null = null) => ({ status, accepted_at })
    const of = (rows: ReturnType<typeof q>[], o: Partial<{ cancelled: boolean; voidedApproval: boolean }> = {}) => quoteStanding(rows, { cancelled: false, voidedApproval: false, ...o })
    expect(of([q('sent')])).toBe('waiting')
    expect(of([q('draft')])).toBeNull()
    expect(of([])).toBeNull()
    expect(of([q('accepted')])).toBe('accepted')
    expect(of([q('sent', '2026-12-01')])).toBe('accepted')
    expect(of([q('accepted')], { voidedApproval: true })).toBeNull()
    expect(of([q('accepted'), q('sent')], { voidedApproval: true })).toBe('waiting')
    expect(of([q('sent')], { cancelled: true })).toBeNull()
    expect(of([q('accepted')], { cancelled: true })).toBeNull()
    expect(of([q('declined'), q('declined')])).toBe('declined')

    const at = (quote: ReturnType<typeof quoteStanding>) => buildStages({ inspectionSet: true, hasProposal: true, signed: false, job: null, byApproval: true, quote })
    expect(at('accepted')[3]).toMatchObject({ label: 'Approved', state: 'done' })
    expect(nextAction(at('accepted'), false)?.label).not.toBe('Get it approved')
    expect(at(null)[3]).toMatchObject({ label: 'Approval', state: 'current' })
    expect(at('declined')[3].label).toBe('Approval')
    expect(nextAction(at('declined'), false)).toEqual({ label: 'Build a new proposal', tab: 'sales' })
  })
  it('one rule for who sells by approval (the stepper and Needs doing)', () => {
    expect(saleIsByApproval({ id: 'home_builder', features: { quoteApproval: true } })).toBe(true)
    expect(saleIsByApproval({ id: 'roofing', features: { quoteApproval: true } })).toBe(false)
    expect(saleIsByApproval({ id: 'lawn_landscape', features: {} })).toBe(false)
  })
  it('approved with no job: open the approved quote; recurring service only has no next step', () => {
    const approval = (total_cents: number, planOnly?: boolean) => [{ proposal_id: 'p1', total_cents, snapshot: { planOnly } }]
    const oneTime = approvedNoJob([{ id: 'p1', total: 500 }], approval(50000))!
    expect(approvedNoJobNext(oneTime)).toEqual({ label: 'Open the approved proposal', tab: 'sales', href: '/proposals/p1' })
    // A plan-only approval keeps its estimate in total_cents: still no job.
    expect(approvedNoJobNext(approvedNoJob([{ id: 'p1', total: 0 }], approval(90000, true))!)).toBeNull()
    // Accepted without an approval record: its own total says.
    expect(approvedNoJob([{ id: 'p1', total: 500 }], [])).toEqual({ quoteId: 'p1', oneTime: true })
    expect(approvedNoJob([{ id: 'p1', total: 0 }, { id: 'p2', total: 10 }], [])).toEqual({ quoteId: 'p2', oneTime: true })
    expect(approvedNoJob([], [])).toBeNull()
  })
  it('several accepted: the one behind the completed approval, else the newest accepted, among those with one-time money', () => {
    const q = (id: string, accepted_at: string, total = 100) => ({ id, total, accepted_at })
    const appr = (id: string, proposal_id: string, total_cents = 100) => ({ id, proposal_id, total_cents, snapshot: {} })
    const quotes = [q('old', '2026-01-01'), q('new', '2026-03-01'), q('mid', '2026-02-01')]
    expect(approvedNoJob(quotes, [])!.quoteId).toBe('new')
    expect(approvedNoJob(quotes, [appr('a1', 'old'), appr('a2', 'new')], ['a1'])!.quoteId).toBe('old')
    expect(approvedNoJob([...quotes, q('monthly', '2026-04-01', 0)], [])!.quoteId).toBe('new')
  })
  it('someone who may not see pricing gets no button', () => {
    const barred = { quoteId: 'p1', oneTime: true, barred: true }
    expect(approvedNoJobNext(barred)).toBeNull()
    expect(approvedNoJobStep(barred, 'Quote')).toEqual({ title: 'Quote approved', body: 'There is no job for it yet.' })
  })
  it('the AI tools list it apart from signed agreements', async () => {
    const row = (id: string, quote_approval_id: string | null) => ({ id, opportunity_id: 'd1', agreement_type: 'installation', status: 'completed', customer_signed_at: '2026-12-10T12:00:00Z', customer_print_name: 'Pat', customer_email: null, rep_name: null, project_cost: 5, pdf_url: null, pdf_storage_path: null, created_at: null, quote_approval_id })
    const out = await agreementsForAi({ admin: fakeAdmin({}), orgId: 'o1', origin: '' } as never, [row('c1', 'qa1'), row('c2', null)], [], { withMoney: true })
    expect(out.signed_agreements.map((a) => a.id)).toEqual(['c2'])
    expect(out.approved_quotes).toMatchObject([{ id: 'c1', approved_date: '2026-12-10', project_cost: 5 }])
    expect(JSON.stringify(out.approved_quotes)).not.toMatch(/signed|agreement/)
    expect('approved_quotes' in (await agreementsForAi({ admin: fakeAdmin({}), orgId: 'o1', origin: '' } as never, [row('c2', null)], [], { withMoney: false }))).toBe(false)
  })
  it('the customer account page', () => {
    const c = { id: 'c', address: '1 Oak', totalCents: 100, state: 'signed', signUrl: null, downloadUrl: '/x', date: '2026-12-01' }
    const home = (over: object) => ({ customerName: 'Pat', today: '2026-12-23', visits: { upcoming: [], recent: [] }, invoices: [], documents: [], paperwork: [], jobs: [], checkups: [], plans: [], card: null, messages: [], quotes: [], contracts: [{ ...c, ...over }] }) as never
    const show = (over: object) => {
      const r = render(<PortalHomeView company={{ name: 'Green Co', phone: '', email: '', logoHref: null } as never} home={home(over)} payOnline={false} />)
      const t = r.container.textContent ?? ''
      r.unmount()
      return t
    }
    expect(show({ approvedQuote: true })).toMatch(/\$1\.00 · ApprovedDownload your approved copy/)
    expect(show({})).toMatch(/\$1\.00 · SignedDownload your signed copy/)
  })
})

describe('"Follow up" is only for a quote alone, on an open deal', () => {
  const quotes = [{ id: 'q1', opportunity_id: 'd1', status: 'sent' }, { id: 'q2', opportunity_id: 'd1', status: 'draft' }, { id: 'q3', opportunity_id: 'd2', status: 'viewed' }]
  const of = (status: string, contract?: string) => quotesToFollowUp(quotes, contract ? [{ opportunity_id: 'd1', status: contract, agreement_type: 'installation' }] : [], { id: 'd1', status }).map((q) => q.id)
  it('names the waiting quotes of this deal', () => {
    expect(of('open')).toEqual(['q1'])
    expect(of('open', 'draft')).toEqual(['q1'])
  })
  it('none once the deal is won or lost, or an agreement is out for signature', () => {
    expect(of('won')).toEqual([])
    expect(of('lost')).toEqual([])
    expect(of('open', 'pending_customer')).toEqual([])
  })
})
