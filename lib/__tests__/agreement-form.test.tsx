/**
 * "Send <agreement name>" from an approved quote, and the words for where that form stands. It is an ordinary form: it changes no sale,
 * money, schedule or status. Only a company whose customers approve online, with no built-in contracts; the original company never.
 */
const perms = { scope: 'all' as 'all' | 'own' | null, send: true, manage: true }
jest.mock('@/lib/signing/access', () => ({ signingReadScope: async () => perms.scope, maySendForms: async () => perms.send, mayManageSavedForms: async () => perms.manage }))
const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))

import { fireEvent, render, screen } from '@testing-library/react'

import AgreementFormLine from '@/components/signing/AgreementFormLine'
import { agreementFormState, isAgreementForm, type AgreementFormRequest } from '@/lib/signing/agreement-form'
import { loadAgreementForms } from '@/lib/signing/agreement-form-db'
import { sendFormHref } from '@/lib/signing/send-form-href'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'o1'
const NAME = 'Contractor Agreement'
const NOW = Date.now()
const at = (days: number) => new Date(NOW + days * 86_400_000).toISOString()
const customer = (status = 'pending', signed_at: string | null = null) => ({ is_company: false, status, signed_at })
const req = (o: Partial<AgreementFormRequest> = {}): AgreementFormRequest => ({ id: 'r1', title: `${NAME} P-12`, status: 'pending', created_at: at(-1), expires_at: at(10), signers: [customer()], ...o })

describe('state', () => {
  const state = (...r: AgreementFormRequest[]) => agreementFormState(r, NOW).state
  it('not sent, sent, declined, expired; a voided one counts as never sent', () => {
    expect(state()).toBe('not_sent')
    expect(state(req())).toBe('sent')
    expect(state(req({ status: 'declined' }))).toBe('declined')
    expect(state(req({ expires_at: at(-0.1) }))).toBe('expired')
    expect(state(req({ status: 'voided' }))).toBe('not_sent')
    expect(state(req({ status: 'declined' }), req({ id: 'r2', created_at: at(0) }))).toBe('sent')
  })
  it('signed = every customer signed, with or without our own countersignature; only ours is not signed', () => {
    const ours = { is_company: true, status: 'pending', signed_at: null }
    expect(agreementFormState([req({ signers: [customer('signed', '2026-12-04T12:00:00Z'), ours] })], NOW)).toMatchObject({ state: 'signed', signedAt: '2026-12-04T12:00:00Z' })
    expect(state(req({ signers: [customer('signed', at(0)), customer()] }))).toBe('sent')
    expect(state(req({ signers: [customer(), { ...ours, status: 'signed' }] }))).toBe('sent')
    expect(state(req({ status: 'voided', signers: [customer('signed', at(0))] }))).toBe('not_sent')
    expect(state(req({ signers: [customer('signed', at(-1))] }), req({ id: 'r2', created_at: at(0), status: 'declined' }))).toBe('signed')
  })
  it('which form it is: this quote\'s number, or the agreement\'s name with no other quote named', () => {
    const is = (title: string, template_id?: string) => isAgreementForm({ title, template_id }, { name: NAME, quoteNumber: 'P-12', otherNumbers: ['P-13', ''], templateIds: ['t1'] })
    expect(is('Contractor Agreement P-12')).toBe(true)
    expect(is('Work Order P-12')).toBe(true) // sent before a rename in Settings
    expect(is('contractor  agreement')).toBe(true)
    expect(is('Signed terms', 't1')).toBe(true)
    expect(is('Contractor Agreement P-13')).toBe(false)
    expect(is('Contractor Agreement P-13', 't1')).toBe(false)
    expect(is('Photo release')).toBe(false)
  })
})

const seed = (o: { settings?: object; original?: boolean; templates?: object[]; requests?: object[]; signers?: object[]; approvals?: object[]; proposals?: object[] } = {}) =>
  createFakeDb({
    orgs: [{ id: ORG, name: 'Green Co', original_brand: o.original === true, timezone: 'America/New_York', settings: o.settings ?? { profile: { id: 'lawn_landscape' }, terms: { agreement: NAME } }, features: (o.settings as { features?: object } | undefined)?.features ?? {}, profile: o.original ? null : { id: 'lawn_landscape' }, terms: { agreement: NAME }, plan_entitlements: null, entitlements: null }],
    quote_approvals: o.approvals ?? [{ id: 'a1', org_id: ORG, proposal_id: 'p1', opportunity_id: 'd1', job_id: 'j1', approved_at: at(-2) }],
    proposals: o.proposals ?? [{ id: 'p1', org_id: ORG, proposal_number: 'P-12', status: 'accepted', customer_name: 'Pat Doe', customer_email: 'pat@example.com', estimate_source_key: null }],
    opportunities: [{ id: 'd1', org_id: ORG, customer_id: 'c1' }],
    signature_templates: o.templates ?? [{ id: 't1', org_id: ORG, name: NAME, archived_at: null }, { id: 't2', org_id: ORG, name: 'Photo release', archived_at: null }],
    signature_requests: o.requests ?? [],
    signature_request_signers: o.signers ?? [],
  } as never)
const who = { id: 'u1', org_id: ORG, role: 'admin', is_super_admin: true }
const load = (db: ReturnType<typeof createFakeDb>, on: Parameters<typeof loadAgreementForms>[2] = { proposalId: 'p1' }, me: object = who) => loadAgreementForms(db.client as never, me as never, on)
const sentRow = { id: 'r1', org_id: ORG, opportunity_id: 'd1', title: `${NAME} P-12`, status: 'pending', created_at: at(-1), expires_at: at(9), created_by: 'u2' }

describe('who sees what', () => {
  beforeEach(() => Object.assign(perms, { scope: 'all', send: true, manage: true }))

  it('an approved quote: one Send, filled with the customer, deal, job, title and the form of that name; same answer from the job and the deal', async () => {
    for (const on of [{ proposalId: 'p1' }, { jobId: 'j1' }, { opportunityId: 'd1' }]) {
      const [v, more] = await load(seed(), on)
      expect(more).toBeUndefined()
      expect(v).toMatchObject({ name: NAME, state: 'not_sent', label: 'Not sent', uploadHref: null, send: { customerId: 'c1', opportunityId: 'd1', jobId: 'j1', name: 'Pat Doe', email: 'pat@example.com', title: 'Contractor Agreement P-12', templateId: 't1' } })
    }
  })
  it('sent / signed: the words, no second Send, and a link only for a person who may read that request', async () => {
    const db = seed({ requests: [sentRow], signers: [{ id: 's', org_id: ORG, request_id: 'r1', is_company: false, status: 'pending', order_index: 0 }] })
    expect((await load(db))[0]).toMatchObject({ label: 'Sent', send: null, openHref: '/signing?open=r1' })
    perms.scope = 'own'
    expect((await load(db))[0]).toMatchObject({ label: 'Sent', send: null, openHref: null })
    perms.scope = 'all'
    const signed = seed({ requests: [sentRow], signers: [{ id: 's', org_id: ORG, request_id: 'r1', is_company: false, status: 'signed', signed_at: '2026-12-05T02:00:00Z', order_index: 0 }] })
    expect((await load(signed))[0].label).toBe('Signed Dec 4, 2026') // the company's day, not UTC's
  })
  it('no saved form: an owner is sent to upload one; anyone else only reads the state', async () => {
    expect((await load(seed({ templates: [] })))[0]).toMatchObject({ send: null, uploadHref: '/signing/templates/new' })
    expect((await load(seed({ templates: [] }), undefined, { ...who, is_super_admin: false }))[0]).toMatchObject({ send: null, uploadHref: null })
  })
  it('may not send: no button; may not read or send: nothing', async () => {
    perms.send = false
    expect((await load(seed()))[0]).toMatchObject({ label: 'Not sent', send: null, uploadHref: null })
    perms.scope = null
    expect(await load(seed())).toEqual([])
  })
  it('nothing for the original company, quote approval off, no approval, a declined quote, a door soft wash or another company', async () => {
    expect(await load(seed({ original: true, settings: { features: { quoteApproval: true }, terms: { agreement: NAME } } }))).toEqual([])
    expect(await load(seed({ settings: { profile: { id: 'lawn_landscape' }, features: { quoteApproval: false } } }))).toEqual([])
    expect(await load(seed({ approvals: [] }))).toEqual([])
    const p = { id: 'p1', org_id: ORG, proposal_number: 'P-12', customer_name: 'Pat', customer_email: null }
    expect(await load(seed({ proposals: [{ ...p, status: 'declined' }] }))).toEqual([])
    expect(await load(seed({ proposals: [{ ...p, status: 'accepted', estimate_source_key: 'softwash:1' }] }))).toEqual([])
    expect(await load(seed({ approvals: [{ id: 'a1', org_id: 'other', proposal_id: 'p1', opportunity_id: 'd1', job_id: 'j1', approved_at: at(-2) }] }))).toEqual([])
  })
})

describe('the line and the send link', () => {
  const view = { quoteId: 'p1', name: NAME, quoteNumber: 'P-12', openHref: null, uploadHref: null }
  const send = { customerId: 'c1', opportunityId: 'd1', jobId: 'j1', name: 'Pat', email: 'p@x.test', title: 'Contractor Agreement P-12', templateId: 't1' }
  it('Send opens the existing screen on that form', () => {
    render(<AgreementFormLine view={{ ...view, state: 'not_sent', label: 'Not sent', send }} />)
    expect(screen.getByTestId('agreement-form').textContent).toContain('Contractor Agreement:Not sent')
    fireEvent.click(screen.getByRole('button', { name: 'Send Contractor Agreement' }))
    expect(push).toHaveBeenCalledWith('/signing/new?template=t1&customerId=c1&opportunityId=d1&name=Pat&email=p%40x.test&jobId=j1&title=Contractor+Agreement+P-12')
  })
  it('signed: no Send', () => {
    render(<AgreementFormLine view={{ ...view, state: 'signed', label: 'Signed Dec 4, 2026', send: null, openHref: '/signing?open=r1' }} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'See signed copy' })).toBeTruthy()
  })
  it('every other Send-a-form link is unchanged', () => {
    expect(sendFormHref({ customerId: 'c', opportunityId: 'd', name: 'n', email: 'e' }, 't')).toBe('/signing/new?template=t&customerId=c&opportunityId=d&name=n&email=e')
  })
})
