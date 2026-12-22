/** @jest-environment node */
/**
 * Job checklist writes through the real writer on an in-memory database: the crew link may change only a job on its own stops, an offline
 * replay changes nothing, the super's signature lands on the job (with the time) and in the job's and the customer's documents, the
 * crew's Done is refused while an item is open, and before the migration everything hides / answers 503 without errors.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const mockStops = jest.fn()
const mockCrew = jest.fn()
let mockDb: ReturnType<typeof makeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrew(...a) }))
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: (...a: unknown[]) => mockStops(...a) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/after-photos-db', () => ({ loadAfterPhotoRules: async () => ({ visits: false, lot: true }), checkAfterPhotoGate: async () => ({ ok: true }) }))
jest.mock('@/lib/job-status-events', () => ({ completeTradeFromCrewPhotos: async () => ({ completed: true }) }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({ name: 'Precision Maintenance' }) }))

import { POST as crewChecklist } from '@/app/api/crew/day/[token]/jobs/[jobId]/checklist/route'
import { POST as stopDone } from '@/app/api/crew/day/[token]/stops/[id]/done/route'
import { loadJobChecklist, loadJobChecklists, tickChecklistFromPhoto } from '@/lib/job-checklist-db'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const ORG = 'o1'
const CREW = { orgId: ORG, subId: 's1', crewName: 'Green Team' }
const TEMPLATES = { grading: [{ label: 'Before photos', kind: 'photo' }, { label: 'Final grade done', kind: 'tick' }, { label: 'Super sign-off', kind: 'signoff' }] }

function makeDb(opts: { noColumn?: boolean } = {}) {
  const db = createFakeDb({
    orgs: [{ id: ORG, settings: { jobChecklists: TEMPLATES } }],
    production_jobs: [
      { id: 'j1', org_id: ORG, status: 'scheduled', updated_at: '2026-12-22T10:00:00Z', job_type: 'grading', job_checklist: null, customer_id: 'c1', job_number: '26-0141', address_text: 'Lot 18, Magnolia Ridge' },
      { id: 'j2', org_id: ORG, status: 'scheduled', updated_at: '2026-12-22T10:00:00Z', job_type: 'grading', job_checklist: null, customer_id: 'c2', job_number: '26-0142', address_text: 'Lot 5' },
    ],
    work_orders: [{ id: 'wo1', org_id: ORG, job_id: 'j1', trade: 'grading', status: 'scheduled', assigned_sub_id: 's1' }],
    org_trades: [{ org_id: ORG, slug: 'grading', label: 'Grading', sort: 10, active: true }],
    photos: [],
    documents: [],
    production_job_changes: [],
  })
  const uploads: Array<{ path: string; bytes: number }> = []
  const client = db.client as unknown as { from: (t: string) => unknown; rpc: unknown }
  const wrapped = {
    tables: db.tables,
    rpc: client.rpc,
    uploads,
    storage: { from: () => ({ upload: async (path: string, body: Uint8Array) => (uploads.push({ path, bytes: body.byteLength }), { error: null }) }) },
    from(table: string) {
      const q = client.from(table) as unknown as Record<string, (...a: unknown[]) => unknown>
      if (!opts.noColumn || table !== 'production_jobs') return q
      // Before the migration: any select or write naming job_checklist fails like Postgres / PostgREST.
      const fail = { data: null, error: { code: '42703', message: 'column production_jobs.job_checklist does not exist' } }
      const proxy: Record<string, unknown> = new Proxy(q, {
        get(target, prop: string) {
          if (prop === 'select' || prop === 'update') {
            return (arg: unknown) => {
              const text = typeof arg === 'string' ? arg : JSON.stringify(arg ?? '')
              if (text.includes('job_checklist')) {
                const dead: Record<string, unknown> = new Proxy({}, { get: (_t, p) => (p === 'then' ? (r: (v: unknown) => void) => r(fail) : () => dead) })
                return dead
              }
              ;(target[prop] as (a: unknown) => unknown)(arg)
              return proxy
            }
          }
          const v = target[prop]
          return typeof v === 'function' ? (...a: unknown[]) => { const out = (v as (...x: unknown[]) => unknown).apply(target, a); return out === target ? proxy : out } : v
        },
      })
      return proxy
    },
  }
  return wrapped as unknown as { uploads: typeof uploads; tables: Record<string, Array<Record<string, unknown>>> }
}

const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const tick = (label: string, done = true, extra: Record<string, unknown> = {}) => crewChecklist(req({ action: 'tick', label, done, ...extra }), { params: { token: 't1', jobId: 'j1' } })
const rows = (t: string) => (mockDb as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables[t]
const job = (id = 'j1') => rows('production_jobs').find((r) => r.id === id)!

beforeEach(() => {
  jest.resetAllMocks()
  mockDb = makeDb()
  mockCrew.mockImplementation(async (_a: unknown, t: string) => (t === 't1' ? CREW : null))
  mockStops.mockResolvedValue([{ id: 'wo1', jobId: 'j1', lot: 'Lot 18', tradeLabel: 'Grading', status: 'scheduled' }])
})

describe('the crew link', () => {
  it('starts the job from its trade template and ticks with who / when; History gets a line', async () => {
    const before = await loadJobChecklists(mockDb as never, ORG, ['j1'])
    expect(before!.j1.map((c) => c.label)).toEqual(['Before photos', 'Final grade done', 'Super sign-off'])
    const r = await tick('Final grade done')
    expect(r.status).toBe(200)
    const stored = job().job_checklist as Array<Record<string, unknown>>
    expect(stored.find((c) => c.label === 'Final grade done')).toMatchObject({ done: true, by: 'Green Team' })
    expect(rows('production_job_changes')).toHaveLength(1)
    expect(rows('production_job_changes')[0]).toMatchObject({ job_id: 'j1', source: 'checklist', changed_by: null, note: 'Green Team (crew phone)' })
  })
  it('cannot tick another crew’s job (not on its stops): 404, nothing written', async () => {
    const r = await crewChecklist(req({ action: 'tick', label: 'Final grade done', done: true }), { params: { token: 't1', jobId: 'j2' } })
    expect(r.status).toBe(404)
    expect(job('j2').job_checklist).toBeNull()
    expect(rows('production_job_changes')).toHaveLength(0)
    expect((await crewChecklist(req({ action: 'tick', label: 'x', done: true }), { params: { token: 'dead', jobId: 'j1' } })).status).toBe(404)
  })
  it('an offline replay (same tap sent twice) changes nothing the second time: one History line', async () => {
    const body = { tapId: 'tap-1', at: new Date().toISOString(), deviceNow: new Date().toISOString() }
    expect((await tick('Final grade done', true, body)).status).toBe(200)
    const again = await tick('Final grade done', true, body)
    expect(again.status).toBe(200)
    expect((await again.json()).alreadyDone).toBe(true)
    expect(rows('production_job_changes')).toHaveLength(1)
  })
  it('a photo item refuses a tick until its photo is in; the photo itself ticks it', async () => {
    const r = await tick('Before photos')
    expect(r.status).toBe(409)
    expect((await r.json()).permanent).toBe(true)
    rows('photos').push({ id: 'p1', org_id: ORG, job_id: 'j1', photo_tag: 'checklist:before photos', deleted_at: null })
    await tickChecklistFromPhoto(mockDb as never, { orgId: ORG, jobId: 'j1', photoTag: 'checklist:before photos', crewName: 'Green Team' })
    expect((job().job_checklist as Array<Record<string, unknown>>)[0]).toMatchObject({ label: 'Before photos', done: true })
  })
  it('the super’s signature saves to the job with the time AND to the job’s and the customer’s documents; a resend files nothing twice', async () => {
    const at = '2026-12-22T19:14:00.000Z'
    const body = { action: 'signoff', label: 'Super sign-off', name: 'Mark Ellis', signature: PNG, at, deviceNow: at }
    const r = await crewChecklist(req(body), { params: { token: 't1', jobId: 'j1' } })
    expect(r.status).toBe(200)
    const item = (job().job_checklist as Array<Record<string, unknown>>).find((c) => c.label === 'Super sign-off')!
    expect(item).toMatchObject({ done: true, signoff: { name: 'Mark Ellis' } })
    expect(typeof (item.signoff as { at: string }).at).toBe('string')
    const docs = rows('documents')
    expect(docs).toHaveLength(2)
    expect(docs.find((d) => d.job_id === 'j1')).toMatchObject({ customer_id: 'c1', category: 'misc', mime_type: 'application/pdf', linked_record_type: null, document_role: null, uploaded_by: null })
    expect(docs.find((d) => d.job_id === null)).toMatchObject({ customer_id: 'c1' })
    expect(String(docs.find((d) => d.job_id === null)!.storage_path)).toContain(`${ORG}/customers/c1/documents/`)
    const again = await crewChecklist(req(body), { params: { token: 't1', jobId: 'j1' } })
    expect((await again.json()).alreadyDone).toBe(true)
    expect(rows('documents')).toHaveLength(2)
  })
  it('a sign-off without a name or a real signature is refused', async () => {
    expect((await crewChecklist(req({ action: 'signoff', label: 'Super sign-off', name: '', signature: PNG }), { params: { token: 't1', jobId: 'j1' } })).status).toBe(400)
    expect((await crewChecklist(req({ action: 'signoff', label: 'Super sign-off', name: 'M', signature: 'data:image/png;base64,xx' }), { params: { token: 't1', jobId: 'j1' } })).status).toBe(400)
    expect(rows('documents')).toHaveLength(0)
  })
  it('Mark done (the stop Done route) is refused while an item is open, and goes once all are ticked', async () => {
    const r = await stopDone(req({}), { params: { token: 't1', id: 'wo1' } })
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ permanent: true, error: expect.stringContaining('Finish the checklist first') })
    job().job_checklist = [{ label: 'Final grade done', done: true }]
    expect((await stopDone(req({}), { params: { token: 't1', id: 'wo1' } })).status).toBe(200)
  })
  it('a stop already completed (the office’s "complete anyway") answers a crew Done as a replay, even with the checklist open', async () => {
    mockStops.mockResolvedValue([{ id: 'wo1', jobId: 'j1', lot: 'Lot 18', tradeLabel: 'Grading', status: 'completed' }])
    expect(await (await stopDone(req({}), { params: { token: 't1', id: 'wo1' } })).json()).toEqual({ ok: true, alreadyDone: true })
  })
  it('a real lock is final for the tap (409 checklist_open, permanent), never a retry', async () => {
    const r = await stopDone(req({}), { params: { token: 't1', id: 'wo1' } })
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ code: 'checklist_open', permanent: true })
  })
  it('two different signatures: the first files, the second is a no-op before anything is drawn or filed (no orphan PDF)', async () => {
    const at = '2026-12-22T19:14:00.000Z'
    const sign = (name: string) => crewChecklist(req({ action: 'signoff', label: 'Super sign-off', name, signature: PNG, at, deviceNow: at }), { params: { token: 't1', jobId: 'j1' } })
    expect((await sign('Mark Ellis')).status).toBe(200)
    const uploads = (mockDb as unknown as { uploads: unknown[] }).uploads.length
    const second = await sign('Someone Else')
    expect(second.status).toBe(200)
    const out = await second.json()
    expect(out.alreadyDone).toBe(true)
    expect(out.checklist.find((c: { label: string }) => c.label === 'Before photos')).toHaveProperty('hasPhoto', false)
    expect((mockDb as unknown as { uploads: unknown[] }).uploads.length).toBe(uploads)
    expect(rows('documents')).toHaveLength(2)
    expect((job().job_checklist as Array<{ signoff?: { name: string } }>).find((c) => c.signoff)!.signoff!.name).toBe('Mark Ellis')
  })
  it('a storage failure answers 503 with the item signed; the resend of the same signature files it', async () => {
    const at = '2026-12-22T19:14:00.000Z'
    const body = { action: 'signoff', label: 'Super sign-off', name: 'Mark Ellis', signature: PNG, at, deviceNow: at }
    const storage = (mockDb as unknown as { storage: { from: () => { upload: unknown } } }).storage
    const real = storage.from
    storage.from = () => ({ upload: async () => ({ error: { message: 'down' } }) })
    expect((await crewChecklist(req(body), { params: { token: 't1', jobId: 'j1' } })).status).toBe(503)
    expect(rows('documents')).toHaveLength(0)
    storage.from = real
    expect((await crewChecklist(req(body), { params: { token: 't1', jobId: 'j1' } })).status).toBe(200)
    expect(rows('documents')).toHaveLength(2)
  })
})

describe('before the migration', () => {
  beforeEach(() => {
    mockDb = makeDb({ noColumn: true })
  })
  it('reads say not ready (the screens hide the checklist), writes answer 503, Done is not locked', async () => {
    expect(await loadJobChecklists(mockDb as never, ORG, ['j1'])).toBeNull()
    expect(await loadJobChecklist(mockDb as never, ORG, 'j1')).toEqual({ ready: false })
    const r = await tick('Final grade done')
    expect(r.status).toBe(503)
    expect((await r.json()).permanent).toBeUndefined()
    expect((await stopDone(req({}), { params: { token: 't1', id: 'wo1' } })).status).toBe(200)
  })
})
