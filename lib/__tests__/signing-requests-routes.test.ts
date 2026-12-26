/** @jest-environment node */
/** Office routes for send-any-PDF: who may read, the bulk daily cap, the opt-out list, and the switch. */
import { NextRequest } from 'next/server'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

let perms: { fullAccess: boolean; permissionNames: Set<string> } = { fullAccess: false, permissionNames: new Set() }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/demo-org', () => ({ ...jest.requireActual('@/lib/demo-org'), isDemoSenderOrg: async () => false })) // these tests use fake databases; the demo check is covered in demo-org.test.ts
jest.mock('@/lib/effective-permissions', () => ({ ...jest.requireActual('@/lib/effective-permissions'), resolveEffectivePermissionNames: async () => perms }))
let db: ReturnType<typeof createFakeDb>
let userId = 'u-sender'
jest.mock('@/lib/signing/staff-gate', () => ({
  PRIVATE: {},
  staffSigningGate: async () => ({ admin: db.client, profile: { id: userId, org_id: 'org-a', role: 'closer', custom_role_id: null }, userId }),
}))
const sendMail = jest.fn(async () => ({}))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail: (...a: unknown[]) => (sendMail as any)(...a) }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.test' }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => 'https://acme.example.test' }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({ name: 'Acme', casualName: 'Acme', legalName: 'Acme LLC', legalNameUpper: 'ACME LLC', addressLine: '1 Main', website: 'a.test', phone: '555', email: 'a@acme.test' }) }))
jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => ({ kind: 'open' }) }))
process.env.SIGNING_TOKEN_SECRET = 'test-secret'
jest.mock('@/lib/signing/requests/store', () => ({ ...jest.requireActual('@/lib/signing/requests/store'), adoptUploadedPdf: async () => ({ ok: true, path: 'org/org-a/signing/uploads/u.pdf', sha256: 'b'.repeat(64), info: { pageCount: 1 } }) }))

import { GET as listRaw } from '@/app/api/signing/requests/route'
import { GET as detailRaw } from '@/app/api/signing/requests/[id]/route'
import { GET as fileRaw } from '@/app/api/signing/requests/[id]/file/route'
import { POST as bulkRaw } from '@/app/api/signing/templates/[id]/bulk/route'
import { POST as sendRaw } from '@/app/api/signing/requests/route'
import { GET as tplGetRaw, PATCH as tplPatchRaw } from '@/app/api/signing/templates/[id]/route'
import { POST as tplCreateRaw } from '@/app/api/signing/templates/route'

type H = (r: NextRequest, c?: any) => Promise<Response>
const list = listRaw as unknown as H
const detail = detailRaw as unknown as H
const file = fileRaw as unknown as H
const bulk = bulkRaw as unknown as H
const send = sendRaw as unknown as H
const tplGet = tplGetRaw as unknown as H
const tplPatch = tplPatchRaw as unknown as H
const tplCreate = tplCreateRaw as unknown as H
const FUTURE = '2999-01-01T00:00:00.000Z'
const req = (url = 'http://x/y', body?: unknown) => new NextRequest(url, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : undefined)
function seed(settings: Record<string, unknown>, extra: Record<string, any[]> = {}) {
  db = createFakeDb({
    orgs: [{ id: 'org-a', settings: { signing: settings } }],
    signature_requests: [
      { id: 'r1', org_id: 'org-a', title: 'Mine', status: 'pending', created_by: 'u-sender', created_at: '2026-11-01T00:00:00Z', expires_at: FUTURE, source_path: 'org/org-a/x.pdf', page_count: 1, signing_order: 'parallel' },
      { id: 'r2', org_id: 'org-a', title: 'Theirs', status: 'pending', created_by: 'u-other', created_at: '2026-11-02T00:00:00Z', expires_at: FUTURE, source_path: 'org/org-a/y.pdf', page_count: 1, signing_order: 'parallel' },
    ],
    signature_request_signers: [], signature_fields: [], signing_envelopes: [], signing_events: [],
    signature_templates: [{ id: 't1', org_id: 'org-a', name: 'Lease', source_path: 'org/org-a/t.pdf', source_sha256: 'a'.repeat(64), page_count: 1, archived_at: null, roles: [{ key: 'tenant', label: 'Tenant', order: 0 }], fields: [{ id: 'f1', roleKey: 'tenant', kind: 'signature', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true }] }],
    customer_message_suppressions: [],
    ...extra,
  })
  ;(db.client as any).storage = { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://store.test/x' }, error: null }) }) }
}
beforeEach(() => { perms = { fullAccess: false, permissionNames: new Set() }; userId = 'u-sender'; sendMail.mockClear(); seed({ customDocuments: true }) })

describe('who may read sent documents', () => {
  it('no grants at all: nothing', async () => {
    expect((await list(req())).status).toBe(403)
  })
  it('a sender (contracts:send) sees only their own; contracts:view sees the company\'s', async () => {
    perms = { fullAccess: false, permissionNames: new Set(['contracts:send']) }
    expect(((await (await list(req())).json()).requests as any[]).map((r) => r.id)).toEqual(['r1'])
    perms = { fullAccess: false, permissionNames: new Set(['contracts:view']) }
    expect(((await (await list(req())).json()).requests as any[]).length).toBe(2)
  })
  it('detail and file: the sender or contracts:view, otherwise forbidden', async () => {
    const p = (id: string) => ({ params: { id } })
    expect((await detail(req(), p('r2'))).status).toBe(403)
    expect((await file(req('http://x/y?which=source'), p('r2'))).status).toBe(403)
    expect((await file(req('http://x/y?which=source'), p('r1'))).status).toBe(302)
    perms = { fullAccess: false, permissionNames: new Set(['contracts:view']) }
    expect((await file(req('http://x/y?which=source'), p('r2'))).status).toBe(302)
  })
})

describe('bulk send', () => {
  const body = (emails: string[]) => ({ recipients: emails.map((e) => ({ name: 'P', email: e })) })
  const go = (emails: string[]) => bulk(req('http://x/y', body(emails)), { params: { id: 't1' } })
  beforeEach(() => { perms = { fullAccess: false, permissionNames: new Set(['contracts:send']) } })
  it('is refused while the company switch is off', async () => {
    seed({})
    expect((await go(['a@x.test'])).status).toBe(403)
  })
  it('stops at the company daily cap (counted over the last 24 hours)', async () => {
    seed({ customDocuments: true, bulkDailyCap: 2 })
    const recent = new Date().toISOString()
    db.tables.signature_requests.push({ id: 'b1', org_id: 'org-a', title: 'x', status: 'pending', batch_id: 'batch', created_at: recent })
    expect((await go(['a@x.test', 'b@x.test'])).status).toBe(429)
    expect((await go(['a@x.test'])).status).toBe(201)
  })
  it('skips an address that opted out or bounced', async () => {
    seed({ customDocuments: true })
    db.tables.customer_message_suppressions.push({ org_id: 'org-a', channel: 'email', address: 'stop@x.test', reason: 'unsubscribed' })
    const res = await go(['stop@x.test', 'ok@x.test'])
    const d = await res.json()
    expect(d.results.map((r: any) => r.ok)).toEqual([false, true])
    expect(JSON.stringify(sendMail.mock.calls)).not.toContain('stop@x.test')
  })
})

describe('Sign in order from a saved form (2026-12-21)', () => {
  const two = {
    roles: [{ key: 'owner', label: 'Owner', order: 0 }, { key: 'tenant', label: 'Tenant', order: 1 }],
    fields: [{ id: 'f1', roleKey: 'owner', kind: 'signature', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true }, { id: 'f2', roleKey: 'tenant', kind: 'signature', page: 0, x: 0.1, y: 0.3, w: 0.2, h: 0.05, required: true }],
  }
  const signers = [{ roleKey: 'owner', name: 'Olive', email: 'olive@x.test' }, { roleKey: 'tenant', name: 'Tom', email: 'tom@x.test' }]
  const p = { params: { id: 't2' } }
  beforeEach(() => {
    perms = { fullAccess: false, permissionNames: new Set(['contracts:send', 'teams:manage']) }
    db.tables.signature_templates.push({ id: 't2', org_id: 'org-a', name: 'Lease 2', source_path: 'org/org-a/t.pdf', source_sha256: 'a'.repeat(64), page_count: 1, archived_at: null, ...two })
  })
  it('the saved default is read back and used when the sender says nothing; the sender can flip it', async () => {
    expect((await (await tplGet(req(), p)).json()).signingOrder).toBe('parallel')
    expect((await tplPatch(new NextRequest('http://x/y', { method: 'PATCH', body: JSON.stringify({ signingOrder: 'serial' }) }), p)).status).toBe(200)
    expect((await (await tplGet(req(), p)).json()).signingOrder).toBe('serial')
    expect((await send(req('http://x/y', { title: 'L', templateId: 't2', signers }))).status).toBe(201)
    expect(db.tables.signature_requests.slice(-1)[0].signing_order).toBe('serial')
    expect(sendMail.mock.calls.map((c: any) => c[0].to)).toEqual(['olive@x.test'])
    sendMail.mockClear()
    expect((await send(req('http://x/y', { title: 'L', templateId: 't2', signers, signingOrder: 'parallel' }))).status).toBe(201)
    expect(db.tables.signature_requests.slice(-1)[0].signing_order).toBe('parallel')
    expect(sendMail.mock.calls.map((c: any) => c[0].to).sort()).toEqual(['olive@x.test', 'tom@x.test'])
  })
  it('the sender reorders a saved form: the tenant goes first', async () => {
    expect((await send(req('http://x/y', { title: 'L', templateId: 't2', signers, signingOrder: 'serial', roleOrder: ['tenant', 'owner'] }))).status).toBe(201)
    expect(sendMail.mock.calls.map((c: any) => c[0].to)).toEqual(['tom@x.test'])
    const rid = db.tables.signature_requests.slice(-1)[0].id
    const rows = db.tables.signature_request_signers.filter((s: any) => s.request_id === rid).sort((a: any, b: any) => a.order_index - b.order_index)
    expect(rows.map((s: any) => s.role_key)).toEqual(['tenant', 'owner'])
    const d = await (await detail(req(), { params: { id: rid } })).json()
    expect(d.signingOrder).toBe('serial')
    const l = await (await list(req())).json()
    expect(l.requests.find((r: any) => r.id === rid).signers.map((s: any) => [s.name, s.is_company])).toEqual([['Tom', false], ['Olive', false]])
  })
  it('a saved form without the column yet (migration not applied) still saves as everyone at once', async () => {
    const realFrom = (db.client as any).from.bind(db.client)
    ;(db.client as any).from = (t: string) => {
      const q = realFrom(t)
      if (t !== 'signature_templates') return q
      const realUpdate = q.update.bind(q)
      q.update = (v: Record<string, unknown>) => ('signing_order' in v ? { eq: () => ({ eq: async () => ({ error: { message: 'column "signing_order" does not exist' } }) }) } : realUpdate(v))
      return q
    }
    expect((await tplPatch(new NextRequest('http://x/y', { method: 'PATCH', body: JSON.stringify({ signingOrder: 'parallel' }) }), p)).status).toBe(200)
    expect((await tplPatch(new NextRequest('http://x/y', { method: 'PATCH', body: JSON.stringify({ name: 'Renamed', signingOrder: 'serial' }) }), p)).status).toBe(503)
    // atomic: the refused save changed nothing, not even the name
    expect(db.tables.signature_templates.find((t: any) => t.id === 't2')?.name).toBe('Lease 2')
    expect((await tplPatch(new NextRequest('http://x/y', { method: 'PATCH', body: JSON.stringify({ name: 'Renamed', signingOrder: 'parallel' }) }), p)).status).toBe(200)
    expect(db.tables.signature_templates.find((t: any) => t.id === 't2')?.name).toBe('Renamed')
  })
  it('creating a saved form: the order rides in the one insert; before the migration "Sign in order" saves nothing', async () => {
    const body = (signingOrder: string) => ({ name: 'New lease', uploadPath: 'org/org-a/signing/uploads/u.pdf', signingOrder, ...two })
    const before = db.tables.signature_templates.length
    const ok = await tplCreate(req('http://x/y', body('serial')))
    expect(ok.status).toBe(201)
    expect(db.tables.signature_templates.find((t: any) => t.name === 'New lease')?.signing_order).toBe('serial')
    expect(db.tables.signature_templates.length).toBe(before + 1)
    // no column yet: any insert carrying signing_order fails, like Postgres would
    const realFrom = (db.client as any).from.bind(db.client)
    ;(db.client as any).from = (t: string) => {
      const q = realFrom(t)
      if (t !== 'signature_templates') return q
      const realInsert = q.insert.bind(q)
      q.insert = (v: Record<string, unknown>) => ('signing_order' in v ? { select: () => ({ single: async () => ({ data: null, error: { message: 'column "signing_order" does not exist' } }) }) } : realInsert(v))
      return q
    }
    expect((await tplCreate(req('http://x/y', body('serial')))).status).toBe(503)
    expect(db.tables.signature_templates.length).toBe(before + 1)
    expect((await tplCreate(req('http://x/y', body('parallel')))).status).toBe(201)
    expect(db.tables.signature_templates.length).toBe(before + 2)
  })
})

describe('the agreement for an approved quote (2026-12-24)', () => {
  const signers = [{ roleKey: 'tenant', name: 'Olive', email: 'olive@x.test' }]
  beforeEach(() => {
    perms = { fullAccess: false, permissionNames: new Set(['contracts:send']) }
    seed({ customDocuments: true })
    db.tables.opportunities = [{ id: 'd1', org_id: 'org-a', customer_id: 'c1', owner_user_id: 'u-sender' }, { id: 'd2', org_id: 'org-a', customer_id: 'c1', owner_user_id: 'u-sender' }]
    db.tables.proposals = [{ id: 'p1', org_id: 'org-a', opportunity_id: 'd1' }, { id: 'px', org_id: 'org-b', opportunity_id: 'dx' }]
    db.tables.customers = [{ id: 'c1', org_id: 'org-a' }]
  })
  const post = (o: object) => send(req('http://x/y', { title: 'L', templateId: 't1', signers, ...o }))
  it('stores the quote on the "sent" record and takes the deal and customer from the quote', async () => {
    expect((await post({ quoteId: 'p1' })).status).toBe(201)
    expect(db.tables.signature_requests.slice(-1)[0]).toMatchObject({ opportunity_id: 'd1', customer_id: 'c1' })
    expect(db.tables.signing_events.filter((e: any) => e.event === 'sent').map((e: any) => e.meta.quote_id)).toEqual(['p1'])
  })
  it('refuses another company\'s quote and one on another deal; an ordinary form stores nothing', async () => {
    expect((await post({ quoteId: 'px' })).status).toBe(404)
    expect((await post({ quoteId: 'p1', opportunityId: 'd2' })).status).toBe(400)
    expect((await post({})).status).toBe(201)
    expect('quote_id' in (db.tables.signing_events.filter((e: any) => e.event === 'sent')[0] as any).meta).toBe(false)
  })
})
