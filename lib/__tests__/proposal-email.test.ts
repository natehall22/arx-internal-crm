/**
 * @jest-environment node
 */
// "Email proposal": POST/GET /api/proposals/[id]/email, the real loader and sender over a fake database; only the mail server and the PDF drawing are stand-ins.
const mockDb: { current: unknown } = { current: null }
const mockMail: { sent: Array<Record<string, any>>; orgs: unknown[]; next: (() => unknown) | null } = { sent: [], orgs: [], next: null }
let mockFeatures = { quoteApproval: false }
let mockHold: { status: number; error: string } | null = null
let mockOrg = 'o'

jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: mockOrg, role: 'admin' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatureState: async () => ({ features: mockFeatures, entitled: mockFeatures }) }))
let mockHidden = true
jest.mock('@/lib/lead-map-pin', () => ({ satellitePhotoHidden: async () => mockHidden }))
jest.mock('@/lib/quote-pricing-db', () => ({ quotePriceBlock: async () => mockHold }))
jest.mock('@/lib/email-logo', () => ({ loadEmailLogo: async () => null }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => null }))
const mockRender: { photoFails: boolean } = { photoFails: false }
jest.mock('@/lib/proposal-pdf-server', () => ({
  ...jest.requireActual('@/lib/proposal-pdf-server'),
  renderProposalPdfBuffer: async (_a: unknown, _o: string, s: { data: { photos?: { property?: string } } }) =>
    mockRender.photoFails && s.data.photos?.property ? { ok: false, error: 'The satellite photo could not be loaded. Send without it?', photoFailed: true } : { ok: true, pdf: Buffer.from('%PDF-test') },
}))
jest.mock('@/lib/setter-email', () => ({
  getMailTransport: (orgId: unknown) => ({
    sendMail: async (m: Record<string, any>) => {
      mockMail.orgs.push(orgId)
      if (mockMail.next) return mockMail.next()
      mockMail.sent.push(m)
      return { messageId: 'x', rejected: [] }
    },
  }),
}))

import { GET, POST } from '@/app/api/proposals/[id]/email/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.SMTP_HOST = 'smtp.test'

function seed(p: Record<string, unknown> = {}, more: Record<string, Array<Record<string, unknown>>> = {}) {
  const db = createFakeDb({
    orgs: [{ id: 'o', name: 'Sample Co', email: 'office@sample.co', address: '1 Main St', phone: '7045550100', settings: {} }],
    users: [{ id: 'u1', org_id: 'o', full_name: 'Riley Rep', email: 'riley@sample.co', role: 'admin' }],
    projects: [],
    production_jobs: [],
    opportunities: [{ id: 'd1', org_id: 'o', customer_id: 'c1', lead_id: null }],
    proposals: [{ id: 'p1', org_id: 'o', opportunity_id: 'd1', proposal_number: 'P-1', customer_name: 'Sam Sample', customer_email: 'sam@sample.net', status: 'draft', sent_at: null, total: 900, subtotal: 900, ...p }],
    proposal_line_items: [{ id: 'l1', org_id: 'o', proposal_id: 'p1', name: 'Work', unit: 'each', quantity: 1, unit_price: 900, line_total: 900, sort_order: 0 }],
    order_form_contracts: [],
    activities: [],
    proposal_snapshots: [],
    roof_measurements: [],
    ...more,
  })
  mockDb.current = db.client
  return db.tables
}
const ctx = { params: { id: 'p1' } }
const info = async () => (await GET(new Request('http://localhost/x'), ctx)).json()
const send = (body: Record<string, unknown> = {}) => POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ to: 'sam@sample.net', message: 'Hi Sam,\n\nAttached.', seen: 0, ...body }) }), ctx)

beforeEach(() => { mockMail.sent = []; mockMail.orgs = []; mockMail.next = null; mockFeatures = { quoteApproval: false }; mockHold = null; mockOrg = 'o'; mockHidden = true; mockRender.photoFails = false })

it('sends the PDF from the company, replies to the rep, marks the draft sent, keeps the snapshot and leaves a note', async () => {
  const t = seed()
  expect(await info()).toMatchObject({ canEmail: true, to: 'sam@sample.net', seen: 0, last: null, filename: 'P-1_Sam_Sample.pdf' })
  expect((await send()).status).toBe(200)
  expect(mockMail.sent).toHaveLength(1)
  expect(mockMail.sent[0]).toMatchObject({ from: { name: 'Sample Co', address: 'office@sample.co' }, replyTo: 'riley@sample.co', to: 'sam@sample.net' })
  expect(mockMail.sent[0].attachments).toEqual([{ filename: 'P-1_Sam_Sample.pdf', content: Buffer.from('%PDF-test'), contentType: 'application/pdf' }])
  expect(mockMail.orgs).toEqual(['o']) // the sending company goes to the one mail door, which drops a demo company's mail
  expect(t.proposals[0].status).toBe('sent')
  expect(t.proposals[0].sent_at).toBeTruthy()
  expect(t.proposal_snapshots).toEqual([expect.objectContaining({ reason: 'sent', proposal_id: 'p1' })])
  expect(t.activities).toEqual([expect.objectContaining({ opportunity_id: 'd1', customer_id: 'c1', user_id: 'u1', audience: 'sales', body: 'Emailed proposal P-1 to sam@sample.net. Sent by Riley Rep.' })])
  expect(await info()).toMatchObject({ seen: 1, last: { to: 'sam@sample.net' } })
})

it('replies go to the company when the rep has no email', async () => {
  seed({}, { users: [{ id: 'u1', org_id: 'o', full_name: 'Riley Rep', email: null, role: 'admin' }] })
  await send()
  expect(mockMail.sent[0].replyTo).toBe('office@sample.co')
})

it('escapes the message and refuses an empty, too long or two-address one', async () => {
  seed()
  expect((await send({ message: ' ' })).status).toBe(400)
  expect((await send({ message: 'x'.repeat(2001) })).status).toBe(400)
  expect((await send({ to: 'a@b.co, c@d.co' })).status).toBe(400)
  expect(mockMail.sent).toHaveLength(0)
  await send({ message: '<a href="http://x">hi</a>' })
  expect(mockMail.sent[0].html).toContain('&lt;a href=&quot;http://x&quot;&gt;hi&lt;/a&gt;')
})

it('one tap is one email: together, again, and from a second tab', async () => {
  const t = seed()
  const both = await Promise.all([send(), send()])
  expect(mockMail.sent).toHaveLength(1)
  expect(both.map((r) => r.status).sort()).not.toEqual([500, 500])
  // A retry, or a second tab with another message: never told "Emailed" for words that may not have gone.
  const again = await send({ message: 'Different words' })
  expect(again.status).toBe(409)
  expect(await again.json()).toMatchObject({ already: true, error: expect.stringContaining('nothing more was sent') })
  expect(mockMail.sent).toHaveLength(1)
  expect(t.activities).toHaveLength(1)
  expect((await send({ seen: 1 })).status).toBe(200) // "Send again" from a reloaded page
  expect(mockMail.sent).toHaveLength(2)
})

it('a failed email leaves a draft, no note and no snapshot, and the same sheet can try again', async () => {
  const t = seed()
  mockMail.next = () => { throw Object.assign(new Error('refused'), { code: 'ECONNECTION' }) }
  const res = await send()
  expect(res.status).toBe(502)
  expect((await res.json()).error).toMatch(/^Not sent/)
  expect(t.proposals[0]).toMatchObject({ status: 'draft', sent_at: null })
  expect(t.activities).toHaveLength(0)
  expect(t.proposal_snapshots).toHaveLength(0)
  mockMail.next = null
  expect((await send()).status).toBe(200)
})

it('a mail server that never answers is not called sent, and the same sheet cannot send it twice', async () => {
  const t = seed()
  mockMail.next = () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }
  expect((await send()).status).toBe(502)
  expect(t.proposals[0].status).toBe('draft')
  expect(t.activities[0].body).toMatch(/^Not confirmed/)
  mockMail.next = null
  expect((await send()).status).toBe(409)
  expect(mockMail.sent).toHaveLength(0)
  expect(await info()).toMatchObject({ seen: 1, last: null, unconfirmed: { to: 'sam@sample.net' } }) // shown when the sheet opens again
  expect((await send({ seen: 1 })).status).toBe(200)
  expect(await info()).toMatchObject({ unconfirmed: null })
})

it.each([
  ['a price waiting for an owner', () => { mockHold = { status: 409, error: 'needs an owner' }; return seed() }],
  ['a $0 quote', () => seed({ total: 0, subtotal: 0 }, { proposal_line_items: [] })],
  ['a quote with no deal', () => seed({ opportunity_id: null })],
])('%s is not emailed', async (_n, make) => {
  const t = make()
  expect((await send()).status).toBe(409)
  expect(mockMail.sent).toHaveLength(0)
  expect(t.activities).toHaveLength(0)
  expect((await info()).problem).toBeTruthy()
})

it.each([
  ['declined', () => seed({ status: 'declined' })],
  ['signed', () => seed({}, { order_form_contracts: [{ id: 'k', org_id: 'o', proposal_id: 'p1', agreement_type: 'installation', status: 'completed' }] })],
  ['a company with online approval', () => { mockFeatures = { quoteApproval: true }; return seed() }],
])('%s: not offered, and refused', async (_n, make) => {
  make()
  expect(await info()).toEqual({ ok: true, canEmail: false })
  expect((await send()).status).toBe(404)
  expect(mockMail.sent).toHaveLength(0)
})

it("another company's quote is 404", async () => {
  seed()
  mockOrg = 'someone-else'
  expect((await GET(new Request('http://localhost/x'), ctx)).status).toBe(404)
  expect((await send()).status).toBe(404)
  expect(mockMail.sent).toHaveLength(0)
})

it('a satellite photo that will not load is asked about, and the record says it went without', async () => {
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'k'
  mockHidden = false
  mockRender.photoFails = true
  const t = seed({ customer_address: '12 Example St' })
  const res = await send()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ ask: 'no_photo', error: 'The satellite photo could not be loaded. Send without it?' })
  expect(mockMail.sent).toHaveLength(0)
  expect(t.activities).toHaveLength(0)
  expect((await send({ withoutPhoto: true })).status).toBe(200)
  expect((t.proposal_snapshots[0].snapshot as { data: { photos: object } }).data.photos).toEqual({})
})

it.each([
  ['a lost deal', () => seed({}, { opportunities: [{ id: 'd1', org_id: 'o', status: 'lost' }] }), /lost/],
  ['a cancelled job', () => seed({}, { projects: [{ id: 'j', org_id: 'o', opportunity_id: 'd1' }], production_jobs: [{ id: 'pj', org_id: 'o', project_id: 'j', status: 'cancelled' }] }), /cancelled/],
  ['a company with no email', () => seed({}, { orgs: [{ id: 'o', name: 'Sample Co', email: null, address: '1 Main St', settings: {} }] }), /email/i],
])('%s is said on opening and refused', async (_n, make, words) => {
  make()
  expect((await info()).problem).toMatch(words)
  expect((await send()).status).toBe(409)
  expect(mockMail.sent).toHaveLength(0)
})

it('a proposal past its expires_at date is asked about first, one before it is not', async () => {
  seed({ expires_at: new Date(Date.now() - 60_000).toISOString() })
  expect(await info()).toMatchObject({ expired: true })
  expect(await (await send()).json()).toMatchObject({ ask: 'expired' })
  seed({ expires_at: new Date(Date.now() + 86_400_000).toISOString() })
  expect(await info()).toMatchObject({ expired: false })
})

it('an expired one is asked about first', async () => {
  seed({ status: 'expired' })
  expect(await info()).toMatchObject({ expired: true })
  expect(await (await send()).json()).toMatchObject({ ask: 'expired' })
  expect(mockMail.sent).toHaveLength(0)
  expect((await send({ expiredOk: true })).status).toBe(200)
})

it('no deal is flagged, and one person is held to 30 an hour', async () => {
  seed({ opportunity_id: null })
  expect(await info()).toMatchObject({ noDeal: true })
  const at = new Date().toISOString()
  seed({}, { activities: Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, org_id: 'o', user_id: 'u1', origin: 'system', created_at: at, body: 'Emailed proposal P-9 to x@y.co. Sent by Riley Rep.' })) })
  expect((await send()).status).toBe(429)
  expect(mockMail.sent).toHaveLength(0)
})

it("the mail server's words never reach the screen or the log", async () => {
  seed()
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  mockMail.next = () => { throw Object.assign(new Error('550 no mailbox sam@sample.net'), { responseCode: 550 }) }
  expect((await (await send()).json()).error).not.toMatch(/550|sam@/)
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/550|sam@/)
  log.mockRestore()
})
