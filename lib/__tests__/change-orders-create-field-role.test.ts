/** @jest-environment node */
/**
 * POST /api/change-orders/create writes with the service client (the "Send to customer" path), which skips the field-role
 * RLS deny (202610290020). The route itself must refuse setters / canvassers / inside sales / call center, before any write.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let barred = false
let calls: Array<[string, string]> = []
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1', email: null }, profile: { id: 'u1', org_id: 'org-a', role: 'setter', custom_role_id: null } })),
}))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn(async (_a: unknown, userId: string, profile: { role: string }) => { calls.push([userId, profile.role]); return barred }) }))
const createRemoteChangeOrder = jest.fn()
jest.mock('@/lib/change-orders-remote', () => ({ createRemoteChangeOrder: (...a: unknown[]) => createRemoteChangeOrder(...a) }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: () => ({ insert: jest.fn() }) }) }))
const generateChangeOrderPdf = jest.fn()
jest.mock('@/lib/contracts/generateChangeOrderPdf', () => ({ generateChangeOrderPdf: (...a: unknown[]) => generateChangeOrderPdf(...a) }))
jest.mock('@/lib/job-commission-base', () => ({ syncJobSaleForProjectOrJob: jest.fn() }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({}) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { POST } from '@/app/api/change-orders/create/route'
import { POST as askRemaining } from '@/app/api/change-orders/remaining/route'

const body = {
  projectId: 'p1', jobId: 'j1', coNumber: 'CO-001', description: 'Extra', originalAmount: 1000, updatedTotal: 1100, updatedRemaining: 1100,
  customerPrintName: 'Pat', repName: 'Rep', repSignature: 'data:image/png;base64,xx', customerName: 'Pat', projectAddress: '1 Main', signingMode: 'send_to_customer',
}
const post = () => POST(new Request('https://crm.example/api/change-orders/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as never)

beforeEach(() => {
  barred = false
  calls = []
  createRemoteChangeOrder.mockReset()
  createRemoteChangeOrder.mockResolvedValue({ ok: true, changeOrderId: 'co1', signingUrl: 'https://x/s', signingToken: 't', emailed: false })
  db = createFakeDb({ projects: [{ id: 'p1', org_id: 'org-a' }], production_jobs: [{ id: 'j1', org_id: 'org-a' }] })
})

test('a field role is refused with 403 and nothing is written', async () => {
  barred = true
  const res = await post()
  expect(res.status).toBe(403)
  expect(createRemoteChangeOrder).not.toHaveBeenCalled()
  expect(calls).toEqual([['u1', 'setter']])
})

test('an allowed role still sends the change order exactly as before', async () => {
  const res = await post()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ success: true, changeOrderId: 'co1', signingUrl: 'https://x/s' })
  expect(createRemoteChangeOrder).toHaveBeenCalledTimes(1)
})

describe('a form that may not see what was paid', () => {
  const send = (over: Record<string, unknown>) => POST(new Request('https://crm.example/api/change-orders/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, updatedRemaining: null, ...over }) }) as never)
  const paid = [{ id: 'a', job_id: 'j1', amount_cents: 30050, funding_status: null }, { id: 'b', job_id: 'j1', amount_cents: 9900, funding_status: 'pending' }, { id: 'c', job_id: 'jx', amount_cents: 5000, funding_status: null }]
  const seed = () => { db = createFakeDb({ projects: [{ id: 'p1', org_id: 'org-a' }], production_jobs: [{ id: 'j1', org_id: 'org-a', project_id: 'p1' }, { id: 'jx', org_id: 'org-b', project_id: 'p1' }], job_payments: paid }) }

  it.each([['j1'], [null]])('the server puts the real balance on the document (job %s) and never sends the paid amount back', async (jobId) => {
    seed()
    const res = await send({ jobId })
    expect(createRemoteChangeOrder.mock.calls[0][1]).toMatchObject({ updatedTotal: 1100, updatedRemaining: 799.5 })
    expect(JSON.stringify(await res.json())).not.toMatch(/300\.5|799\.5/)
  })
  it('signed in person: only under the very figure that was on the screen; another one refuses and gives the new figure', async () => {
    seed()
    const sign = { signingMode: 'in_person', customerSignature: 'data:image/png;base64,xx' }
    for (const shownRemaining of [undefined, null]) {
      const res = await send({ ...sign, shownRemaining })
      expect([res.status, await res.json()]).toEqual([409, { error: 'Reload this page, then sign again.', code: 'balance_not_shown' }])
    }
    // The same check for a rep who sees the payments (their form sends its own figure), in cents.
    for (const over of [{ shownRemaining: 1100 }, { updatedRemaining: 1100 }, { updatedRemaining: 1100, shownRemaining: 1100 }]) {
      const res = await send({ ...sign, ...over })
      expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ code: 'balance_changed', updatedRemaining: 799.5 })])
    }
    expect(db.writes).toEqual([])
    expect((await send({ ...sign, updatedRemaining: 799.5000000001, shownRemaining: 799.5000000001 })).status).toBe(200)
    expect(db.writes.find((w) => w.table === 'job_change_orders')?.rows[0]).toMatchObject({ updated_remaining: 799.5 })
    expect(generateChangeOrderPdf.mock.calls.at(-1)?.[0]).toMatchObject({ updatedRemaining: 799.5 })
  })
  it('the figure to show comes from the same sum, to the same people, with no payment in the answer', async () => {
    seed()
    const ask = (b: unknown) => askRemaining(new Request('https://crm.example/api/change-orders/remaining', { method: 'POST', body: JSON.stringify(b) }))
    const res = await ask({ projectId: 'p1', jobId: 'j1', updatedTotal: 1100 })
    expect(await res.json()).toEqual({ updatedRemaining: 799.5 })
    expect((await ask({ projectId: 'p1', jobId: 'jx', updatedTotal: 1100 })).status).toBe(404)
    expect((await ask({ projectId: 'p1', updatedTotal: 0 })).status).toBe(400)
    barred = true
    expect((await ask({ projectId: 'p1', jobId: 'j1', updatedTotal: 1100 })).status).toBe(403)
  })
  it('a balance the form did send is kept; an insurance one must be typed; an unreadable one refuses', async () => {
    seed()
    await send({ updatedRemaining: 12 })
    expect(createRemoteChangeOrder.mock.calls[0][1]).toMatchObject({ updatedRemaining: 12 })
    expect((await send({ paymentMethod: 'insurance' })).status).toBe(400)
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    jest.spyOn(client, 'from').mockImplementation((t: string) => { if (t === 'job_payments') throw new Error('down'); return from(t) })
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await send({})).status).toBe(503)
    quiet.mockRestore()
    expect(createRemoteChangeOrder).toHaveBeenCalledTimes(1)
  })
})

describe('in-person signing and the e-sign consent step', () => {
  const inPerson = (extra: Record<string, unknown> = {}) =>
    POST(new Request('https://crm.example/api/change-orders/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, signingMode: 'in_person', customerSignature: 'data:image/png;base64,xx', ...extra }) }) as never)
  const consentOn = () => { db = createFakeDb({ projects: [{ id: 'p1', org_id: 'org-a' }], production_jobs: [{ id: 'j1', org_id: 'org-a' }], orgs: [{ id: 'org-a', settings: { signing: { consentStep: true } } }] }) }

  it('refuses a customer signature taken on the rep\'s device without consent, before anything is made or written', async () => {
    consentOn()
    const res = await inPerson()
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('consent_required')
    expect(db.writes).toEqual([])
  })
  it('an old notice version is refused too', async () => {
    consentOn()
    expect((await inPerson({ consent: { accepted: true, version: 'v0' } })).status).toBe(400)
  })
  it('with consent given it gets past the consent check', async () => {
    consentOn()
    const res = await inPerson({ consent: { accepted: true, version: 'v1-2026-11' } })
    expect((await res.json().catch(() => ({}))).code).not.toBe('consent_required')
  })
})

describe('in-person change order row is written by the service client (202611240040 drops member writes)', () => {
  it('inserts job_change_orders through the service client, stamped with the caller\'s company', async () => {
    const res = await POST(new Request('https://crm.example/api/change-orders/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, signingMode: 'in_person', customerSignature: 'data:image/png;base64,xx' }) }) as never)
    expect(res.status).toBe(200)
    const ins = db.writes.filter((w) => w.table === 'job_change_orders' && w.op === 'insert')
    expect(ins).toHaveLength(1)
    expect(ins[0].rows[0]).toMatchObject({ org_id: 'org-a', project_id: 'p1', job_id: 'j1', co_number: 'CO-001', status: 'completed', created_by: 'u1' })
  })
})
