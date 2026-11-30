/** @jest-environment node */
/** sendPackage: owner switch, one in-flight send, "may have gone out" needs confirm, one read, fixed Message-ID. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.SMTP_HOST = 'smtp.test'
const ORG = 'org-a'
const mails: { messageId: string; to: string; subject: string; text: string; attachments: { filename: string }[] }[] = []
let sendFails = false
jest.mock('@/lib/setter-email', () => ({
  getCrmEmailFrom: async () => 'Co <office@co.test>',
  getMailTransport: () => ({ sendMail: async (m: never) => { if (sendFails) throw new Error('timeout'); mails.push(m) } }),
  pickValidEmail: (v: string | null) => (v && /@/.test(v) ? v : null),
}))
jest.mock('@/lib/support/send-guard', () => ({ assertNoSupportSend: async () => undefined }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: async () => ({ name: 'Co', email: 'office@co.test' }) }))
jest.mock('@/lib/threads/job-notes', () => ({ writeJobNote: async () => undefined }))
jest.mock('@/lib/completion-certificate', () => ({ generateCompletionCertificateDocument: async () => ({ document: { storage_path: 'cert.pdf', filename: 'certificate.pdf' } }) }))
jest.mock('@/lib/invoices', () => ({ findOrgInvoice: async () => null }))
jest.mock('@/lib/invoice-document', () => ({ loadInvoiceDocument: async () => ({}) }))

import { sendPackage, previewPackage } from '@/lib/insurance-claims/package'

const stale = new Date(Date.now() - 30 * 60_000).toISOString()
function seed(claim: Record<string, unknown> = {}, settings: Record<string, unknown> = { insuranceClaims: { packageEnabled: true } }) {
  const db = createFakeDb({
    orgs: [{ id: ORG, settings, timezone: 'America/New_York' }],
    production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-1', status: 'complete', job_source: 'insurance', insurance_stage: 'job_complete', claim_number: 'C-1', address_text: '1 Main St', customer_id: 'c1', sale_amount: 10000 }],
    customers: [{ id: 'c1', org_id: ORG, name: 'Pat' }],
    job_insurance_claims: [{ id: 'claim1', org_id: ORG, job_id: 'j1', adjuster_email: 'adj@carrier.test', updated_at: 't', package_sending_at: null, package_sent_at: null, ...claim }],
    job_claim_invoices: [], job_invoices: [], photos: [], users: [], customer_messages: [],
  })
  ;(db.client as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null }) }) }
  return db
}
const actor = { id: 'u1', full_name: 'Sam' }
beforeEach(() => { mails.length = 0; sendFails = false })

describe('sendPackage', () => {
  it('is refused while the owner switch is off', async () => {
    const db = seed({}, {})
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: 'x', resend: false })).toMatchObject({ ok: false, status: 403 })
    expect(mails).toHaveLength(0)
  })
  it('sends once with a fixed Message-ID, and only for the fingerprint that was reviewed', async () => {
    const db = seed()
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    expect(p.blockers).toEqual([])
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: 'stale', resend: false })).toMatchObject({ ok: false, status: 409 })
    expect((db.tables.job_insurance_claims[0] as { package_sending_at: unknown }).package_sending_at).toBeNull() // lease given back
    const ok = await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false })
    expect(ok).toMatchObject({ ok: true, to: 'adj@carrier.test' })
    expect(mails).toHaveLength(1)
    expect(mails[0].messageId).toBe('<claim-package-claim1@co.test>')
    expect(mails[0].text).toBe(p.text) // the email is the previewed text
    expect((db.tables.job_insurance_claims[0] as { package_sent_at: unknown }).package_sent_at).toBeTruthy()
    // already sent: needs the explicit resend
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false })).toMatchObject({ ok: false, status: 409 })
  })
  it('an earlier send that never recorded a result "may have gone out": a second send needs the person to confirm', async () => {
    const db = seed({ package_sending_at: stale })
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    expect(p.mayHaveGone).toBe(true)
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/may have gone out/) })
    expect(mails).toHaveLength(0)
    expect((db.tables.job_insurance_claims[0] as { package_sending_at: unknown }).package_sending_at).toBe(stale) // still remembered
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: true })).toMatchObject({ ok: true })
    expect(mails[0].messageId).toMatch(/^<claim-package-claim1-\d+@co\.test>$/)
  })
  it('a failure while sending keeps the lease (it may have been delivered) and says so', async () => {
    const db = seed()
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    sendFails = true
    const r = await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false })
    expect(r).toMatchObject({ ok: false, status: 500, error: expect.stringMatching(/may or may not/) })
    expect((db.tables.job_insurance_claims[0] as { package_sending_at: unknown }).package_sending_at).toBeTruthy()
  })
})
