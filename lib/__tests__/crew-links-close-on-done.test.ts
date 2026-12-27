/** @jest-environment node */
/**
 * 2026-12-22, Nathan: "For security, once a job is done the sub shouldn't be able to access their links to that job."
 * Finished (or cancelled) work closes every no-login and sub way into it, server-side, on every request; the company grace in hours
 * defaults to 2 (nothing saved = 2, an explicit 0 = at once); reopening opens the same link again; another company's rows never resolve.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let mockDb: unknown = {}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))
const mockRegister = jest.fn()
jest.mock('@/lib/job-photo-upload', () => ({
  registerJobPhotoUpload: (...a: unknown[]) => mockRegister(...a),
  finalizeJobPhotoUpload: (...a: unknown[]) => mockRegister(...a),
}))
const mockDailyLog = jest.fn()
jest.mock('@/lib/project-tools/daily-logs-db', () => ({ createDailyLog: (...a: unknown[]) => mockDailyLog(...a) }))
const mockCrewDay = jest.fn()
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrewDay(...a) }))
const mockVisit = jest.fn()
jest.mock('@/lib/service-plans-db', () => ({ ...jest.requireActual('@/lib/service-plans-db'), loadCrewVisit: (...a: unknown[]) => mockVisit(...a) }))
const mockStops = jest.fn()
jest.mock('@/lib/crew-day-projects', () => ({ ...jest.requireActual('@/lib/crew-day-projects'), loadCrewProjectStops: (...a: unknown[]) => mockStops(...a) }))
const mockAuthApi = jest.fn()
jest.mock('@/lib/auth', () => ({ requireAuthApi: () => mockAuthApi(), requireAuth: () => mockAuthApi() }))
let mockUserDb: ReturnType<typeof createFakeDb>['client'] | null = null
jest.mock('@/lib/supabase/server', () => ({ createClient: () => mockUserDb }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
// Server pages use React's per-request cache; outside Next it is a plain call.
jest.mock('react', () => ({ ...jest.requireActual('react'), cache: (fn: unknown) => fn }))

import { crewAccessClosed, resolveCrewLink, CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { DEFAULT_CREW_LINK_GRACE_HOURS, readCrewLinkGraceHours, parseCrewLinkGraceHours } from '@/lib/crew-day'
import { POST as register } from '@/app/api/crew/[token]/photos/register/route'
import { POST as finalize } from '@/app/api/crew/[token]/photos/finalize/route'
import { POST as dailyLog } from '@/app/api/crew/[token]/daily-log/route'
import { POST as visitPhotoRegister } from '@/app/api/crew/day/[token]/visits/[id]/photos/register/route'
import { POST as visitChecklist } from '@/app/api/crew/day/[token]/visits/[id]/checklist/route'
import { POST as jobChecklist } from '@/app/api/crew/day/[token]/jobs/[jobId]/checklist/route'
import { POST as stopDone } from '@/app/api/crew/day/[token]/stops/[id]/done/route'
import { GET as subJob, PATCH as subJobPatch } from '@/app/api/subs/jobs/[id]/route'
import { GET as subJobs } from '@/app/api/subs/jobs/route'

const realLoadStops = (jest.requireActual('@/lib/crew-day-projects') as typeof import('@/lib/crew-day-projects')).loadCrewProjectStops

const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz'
const NOW = new Date('2026-12-22T15:00:00Z')
const TODAY = '2026-12-22'

/** `graceHours` undefined = nothing saved (the 2-hour default); a number = saved. */
type Over = { wo?: Record<string, unknown>; job?: Record<string, unknown>; graceHours?: number; jobOrg?: string }
function seed(o: Over = {}) {
  const settings = o.graceHours === undefined ? {} : { scheduling: { crewLinkGraceHours: o.graceHours } }
  return createFakeDb({
    orgs: [
      { id: 'org1', timezone: 'UTC', settings },
      { id: 'org2', timezone: 'UTC', settings: {} },
    ],
    work_orders: [{ id: 'wo1', org_id: 'org1', job_id: 'job1', trade: 'roofing', status: 'scheduled', scheduled_date: TODAY, install_days: 1, assigned_sub_id: 'sub1', crew_link_token: TOKEN, completed_at: null, ...o.wo }],
    production_jobs: [{ id: 'job1', org_id: o.jobOrg ?? 'org1', job_number: '26-0001', address_text: '1 Main St', cancelled_at: null, status: 'scheduled', completed_at: null, ...o.job }],
    photos: [],
  }).client
}

async function at<T>(fn: () => Promise<T>): Promise<T> {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }).setSystemTime(NOW)
  try {
    return await fn()
  } finally {
    jest.useRealTimers()
  }
}
const reason = async (o: Over) =>
  at(async () => {
    const r = await resolveCrewLink(seed(o), TOKEN)
    return r.ok ? 'ok' : r.reason
  })
const post = (body: unknown = {}) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const HOURS = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()

beforeEach(() => {
  jest.resetAllMocks()
  mockDb = {}
  mockUserDb = null
})

describe('the one rule (crewAccessClosed)', () => {
  it('done closes at once with 0 grace; cancelled always; open, on hold and reopened stay open', () => {
    expect(crewAccessClosed({ status: 'completed', completedAt: HOURS(0.01) }, NOW, 0)).toBe(true)
    expect(crewAccessClosed({ status: 'cancelled' }, NOW, 72)).toBe(true)
    expect(crewAccessClosed({ status: 'scheduled', jobCancelledAt: HOURS(1) }, NOW, 72)).toBe(true)
    expect(crewAccessClosed({ status: 'scheduled', jobStatus: 'complete', jobCompletedAt: HOURS(1) }, NOW, 0)).toBe(true)
    expect(crewAccessClosed({ status: 'scheduled', jobStatus: 'collected' }, NOW, 0)).toBe(true)
    expect(crewAccessClosed({ status: 'scheduled', jobStatus: 'in_progress' }, NOW, 0)).toBe(false)
    expect(crewAccessClosed({ status: 'on_hold' }, NOW, 0)).toBe(false)
    expect(crewAccessClosed({ status: 'scheduled', completedAt: null, jobStatus: 'in_progress' }, NOW, 0)).toBe(false)
  })
  it('grace hours: open inside the window, closed after; a done row with no or a bad time is closed', () => {
    expect(crewAccessClosed({ status: 'completed', completedAt: HOURS(3) }, NOW, 4)).toBe(false)
    expect(crewAccessClosed({ status: 'completed', completedAt: HOURS(5) }, NOW, 4)).toBe(true)
    expect(crewAccessClosed({ status: 'completed', completedAt: null }, NOW, 4)).toBe(true)
    expect(crewAccessClosed({ status: 'completed', completedAt: 'nonsense' }, NOW, 4)).toBe(true)
    expect(crewAccessClosed({ jobStatus: 'complete', jobCompletedAt: HOURS(1) }, NOW, 2)).toBe(false)
  })
  it('the setting: nothing or nonsense saved = 2 hours, an explicit 0 = at once, whole hours 0–72', () => {
    expect(DEFAULT_CREW_LINK_GRACE_HOURS).toBe(2)
    expect(readCrewLinkGraceHours(undefined)).toBe(2)
    expect(readCrewLinkGraceHours({})).toBe(2)
    expect(readCrewLinkGraceHours({ crewLinkGraceHours: 'x' })).toBe(2)
    expect(readCrewLinkGraceHours({ crewLinkGraceHours: 0 })).toBe(0)
    expect(readCrewLinkGraceHours({ crewLinkGraceHours: 8 })).toBe(8)
    expect(parseCrewLinkGraceHours(73)).toBeNull()
    expect(parseCrewLinkGraceHours(1.5)).toBeNull()
    expect(parseCrewLinkGraceHours(-1)).toBeNull()
  })
})

describe('/crew/<token> photo link', () => {
  it('a done trade is finished; a done job is finished; cancelled is dead; reopened works again (0 grace)', async () => {
    expect(await reason({ graceHours: 0 })).toBe('ok')
    expect(await reason({ wo: { status: 'completed', completed_at: HOURS(0.1) }, graceHours: 0 })).toBe('finished')
    expect(await reason({ job: { status: 'complete', completed_at: HOURS(1) }, graceHours: 0 })).toBe('finished')
    expect(await reason({ job: { status: 'collected' }, graceHours: 0 })).toBe('finished')
    expect(await reason({ wo: { status: 'cancelled' }, graceHours: 0 })).toBe('invalid')
    expect(await reason({ job: { status: 'cancelled' }, graceHours: 0 })).toBe('invalid')
    // Reopen (job trades PATCH): status back to scheduled, completed_at cleared → the same token opens.
    expect(await reason({ wo: { status: 'scheduled', completed_at: null }, graceHours: 0 })).toBe('ok')
  })
  it('nothing saved = 2 hours after done, then closed; a saved value wins; cancelled never gets the grace', async () => {
    expect(await reason({ wo: { status: 'completed', completed_at: HOURS(1.5) } })).toBe('ok')
    expect(await reason({ wo: { status: 'completed', completed_at: HOURS(2.5) } })).toBe('finished')
    expect(await reason({ wo: { status: 'completed', completed_at: HOURS(3) }, graceHours: 4 })).toBe('ok')
    expect(await reason({ wo: { status: 'completed', completed_at: HOURS(5) }, graceHours: 4 })).toBe('finished')
    expect(await reason({ wo: { status: 'cancelled' }, graceHours: 72 })).toBe('invalid')
  })
  it("another company's job never resolves through a trade token", async () => {
    expect(await reason({ jobOrg: 'org2' })).toBe('invalid')
  })
  it('upload register, finalize and the daily log refuse a finished link (410, nothing written); an open link still registers', async () => {
    mockDb = seed({ wo: { status: 'completed', completed_at: HOURS(3) } })
    const P = { params: { token: TOKEN } }
    for (const call of [(): Promise<Response> => register(post({ filename: 'a.jpg' }), P), (): Promise<Response> => finalize(post({ photoId: 'p1', photoTag: 'front' }), P), (): Promise<Response> => dailyLog(post({ note: 'x' }), P)]) {
      const r = await at(call)
      expect(r.status).toBe(410)
      const body = await r.json()
      expect(body.error).toBe(CREW_WORK_FINISHED_MESSAGE)
      expect(JSON.stringify(body)).not.toMatch(/Main St|26-0001/)
    }
    expect(mockRegister).not.toHaveBeenCalled()
    expect(mockDailyLog).not.toHaveBeenCalled()

    mockDb = Object.assign(seed({}), { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } })
    mockRegister.mockResolvedValue({ path: 'p', signedUrl: 'u', token: 't' })
    const ok = await at(() => register(post({ filename: 'a.jpg' }), P))
    expect(ok.status).not.toBe(410)
    expect(mockRegister).toHaveBeenCalled()
  })
  it('the page shows only the finished message: no address, no job number', async () => {
    mockDb = seed({ wo: { status: 'completed', completed_at: HOURS(3) } })
    const { default: Page } = await import('@/app/crew/[token]/page')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const html = renderToStaticMarkup(await at(() => Page({ params: { token: TOKEN } })))
    expect(html).toContain('This job is finished.')
    expect(html).not.toMatch(/1 Main St|26-0001/)
  })
})

describe('/crew/day/<token> crew day', () => {
  const tables = (wo: Record<string, unknown>, job: Record<string, unknown> = {}, settings: Record<string, unknown> = { scheduling: { crewLinkGraceHours: 0 } }) => ({
    orgs: [{ id: 'o1', settings }],
    work_orders: [{ org_id: 'o1', id: 'w1', job_id: 'j1', trade: 'grading', work_order_type: 'install', assigned_sub_id: 's1', status: 'scheduled', scheduled_date: TODAY, install_days: 1, crew_link_token: 'tok-a', work_order_number: 'WO-1', completed_at: null, ...wo }],
    production_jobs: [{ org_id: 'o1', id: 'j1', job_number: '26-0141', address_text: '412 Pasture Ln', lat: 1, lng: 2, status: 'scheduled', cancelled_at: null, completed_at: null, ...job }],
    org_trades: [{ org_id: 'o1', slug: 'grading', label: 'Grading', sort: 1, active: true, match_keywords: null }],
  })
  const load = (t: ReturnType<typeof tables>, propertyTools = false) => at(() => realLoadStops(createFakeDb(t).client as never, { orgId: 'o1', subId: 's1' }, TODAY, { propertyTools }))
  it('a finished stop comes back name-only (no address, map point, job number, lot or photo link); reopened shows it all again', async () => {
    const done = await load(tables({ status: 'completed', completed_at: HOURS(1) }), true)
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ id: 'w1', tradeLabel: 'Grading', finished: true, address: null, lat: null, lng: null, jobNumber: null, lot: null, photoLinkPath: null, before: [] })
    const jobDone = await load(tables({}, { status: 'complete', completed_at: HOURS(1) }))
    expect(jobDone[0]).toMatchObject({ finished: true, address: null })
    const reopened = await load(tables({ status: 'scheduled', completed_at: null }))
    expect(reopened[0]).toMatchObject({ address: '412 Pasture Ln', jobNumber: '26-0141', photoLinkPath: '/crew/tok-a' })
    expect(reopened[0].finished).toBeUndefined()
  })
  it('grace hours (nothing saved = 2) keep a just-finished stop whole, then strip it', async () => {
    expect((await load(tables({ status: 'completed', completed_at: HOURS(1) }, {}, {})))[0]).toMatchObject({ address: '412 Pasture Ln' })
    expect((await load(tables({ status: 'completed', completed_at: HOURS(3) }, {}, {})))[0]).toMatchObject({ finished: true, address: null })
  })
  it('a finished visit refuses photo uploads and checklist taps (410)', async () => {
    mockCrewDay.mockResolvedValue({ orgId: 'o1', subId: 's1' })
    // completedAt hours ago; the grace read fails on this stub client → 0 (fails closed).
    mockVisit.mockResolvedValue({ id: 'v1', status: 'completed', customerId: 'c1', completedAt: HOURS(1) })
    const P = { params: { token: 't1', id: 'v1' } }
    for (const r of [await visitPhotoRegister(post({ filename: 'a.jpg' }), P), await visitChecklist(post({ label: 'Mow', done: true }), P)]) {
      expect(r.status).toBe(410)
      expect((await r.json()).error).toBe(CREW_WORK_FINISHED_MESSAGE)
    }
  })
  it('a finished job refuses its checklist; a replayed Done on a completed stop is still "already done"; job done with the trade open refuses', async () => {
    mockCrewDay.mockResolvedValue({ orgId: 'o1', subId: 's1' })
    mockStops.mockResolvedValue([{ id: 'w1', jobId: 'j1', status: 'completed', finished: true, lot: null, tradeLabel: 'Grading' }])
    const c = await jobChecklist(post({ action: 'tick', label: 'x', done: true }), { params: { token: 't1', jobId: 'j1' } })
    expect(c.status).toBe(410)
    const d = await stopDone(post({}), { params: { token: 't1', id: 'w1' } })
    expect(d.status).toBe(200)
    expect(await d.json()).toMatchObject({ alreadyDone: true })
    mockStops.mockResolvedValue([{ id: 'w1', jobId: 'j1', status: 'scheduled', finished: true, lot: null, tradeLabel: 'Grading' }])
    expect((await stopDone(post({}), { params: { token: 't1', id: 'w1' } })).status).toBe(410)
  })
  it('the page sends finished visits with no address, codes, notes, photos or checklist, and the Done list is name-only (source check)', async () => {
    const fs = await import('fs')
    const page = fs.readFileSync('app/crew/day/[token]/page.tsx', 'utf8')
    expect(page).toMatch(/visitFinished\(v\) \? \{[\s\S]*?address: null,[\s\S]*?accessNotes: null,[\s\S]*?photoCount: 0,[\s\S]*?officeNotes: null,[\s\S]*?checklist: \[\],/)
    const list = fs.readFileSync('app/crew/day/[token]/CrewDayList.tsx', 'utf8')
    const done = list.slice(list.indexOf('data-testid="done-stop"'), list.indexOf('{scoreboard ?'))
    expect(done).not.toMatch(/s\.address|p\?\.lot|photoCount|checklistSummary/)
  })
})

describe('/subs/jobs (logged-in subs): read on the server, never through the sub token', () => {
  // Two companies; the grace setting is read from each sub's OWN company (org2 allows 72 hours, org1 nothing saved = 2).
  const serverDb = (job: Record<string, unknown>) =>
    createFakeDb(
      {
        sub_contractors: [
          { id: 'sub1', org_id: 'org1', user_id: 'u1', company_name: 'Green Team' },
          { id: 'sub9', org_id: 'org2', user_id: 'u9', company_name: 'Other Co' },
        ],
        production_jobs: [
          { id: 'job1', org_id: 'org1', assigned_sub_id: 'sub1', job_number: '26-1', job_type: 'roof', status: 'scheduled', address_text: '1 Main St', scheduled_date: TODAY, completed_at: null, cancelled_at: null, project_id: null, ...job },
          { id: 'job2', org_id: 'org1', assigned_sub_id: 'sub1', job_number: '26-2', job_type: 'roof', status: 'in_progress', address_text: '2 Oak St', scheduled_date: TODAY, completed_at: null, cancelled_at: null, project_id: null },
          // Another company's job carrying the same sub id: never resolves for u1.
          { id: 'job3', org_id: 'org2', assigned_sub_id: 'sub1', job_number: '99-1', job_type: 'roof', status: 'scheduled', address_text: '9 Far Rd', scheduled_date: TODAY, completed_at: null, cancelled_at: null, project_id: null },
        ],
        orgs: [{ id: 'org1', settings: {} }, { id: 'org2', settings: { scheduling: { crewLinkGraceHours: 72 } } }],
      },
    ).client
  const asUser = (id: string, org: string) => mockAuthApi.mockResolvedValue({ profile: { id, org_id: org } })
  it('a finished job drops out of the list and its detail refuses (410, no details); the user token is never used', async () => {
    asUser('u1', 'org1')
    mockDb = serverDb({ status: 'complete', completed_at: HOURS(3) })
    mockUserDb = null // any read through the sub's own token would throw
    const list = await at(() => subJobs())
    expect(((await list.json()).jobs as Array<{ id: string }>).map((j) => j.id)).toEqual(['job2'])
    const r = await at(() => subJob(new Request('http://x') as never, { params: { id: 'job1' } }))
    expect(r.status).toBe(410)
    expect(JSON.stringify(await r.json())).not.toMatch(/Main St/)
  })
  it('a prepaid job (Collected the moment the sub completes it) stays listed inside the grace, reads "complete", then drops out', async () => {
    asUser('u1', 'org1')
    mockDb = serverDb({ status: 'collected', completed_at: HOURS(1) })
    const jobs = (await (await at(() => subJobs())).json()).jobs as Array<{ id: string; status: string }>
    expect(jobs.find((j) => j.id === 'job1')?.status).toBe('complete')
    expect(JSON.stringify(jobs)).not.toMatch(/collected/)
    const detail = await (await at(() => subJob(new Request('http://x') as never, { params: { id: 'job1' } }))).json()
    expect(detail.job.status).toBe('complete')
    mockDb = serverDb({ status: 'collected', completed_at: HOURS(3) })
    expect(((await (await at(() => subJobs())).json()).jobs as Array<{ id: string }>).map((j) => j.id)).toEqual(['job2'])
  })
  it('years of finished jobs never push out the newest: finished ones are read only back to the grace window', async () => {
    asUser('u1', 'org1')
    const db = serverDb({ status: 'complete', completed_at: HOURS(1), scheduled_date: '2027-01-01' }) as unknown as { from: (t: string) => Record<string, unknown> }
    for (let i = 0; i < 1100; i++) await (db.from('production_jobs') as unknown as { insert: (r: unknown) => Promise<unknown> }).insert({ id: `old${i}`, org_id: 'org1', assigned_sub_id: 'sub1', job_number: `O-${i}`, status: 'collected', scheduled_date: '2024-01-01', completed_at: '2024-01-02T00:00:00Z', cancelled_at: null, project_id: null })
    // As the database: at most 1,000 rows an answer.
    const real = db.from.bind(db)
    db.from = (table: string) => {
      const q = real(table)
      const then = (q.then as (ok: (r: { data: unknown }) => unknown, no?: unknown) => unknown).bind(q)
      q.then = (ok: (r: { data: unknown }) => unknown, no?: unknown) => then((r) => ok({ ...r, data: Array.isArray(r.data) ? r.data.slice(0, 1000) : r.data }), no)
      return q
    }
    mockDb = db
    const jobs = (await (await at(() => subJobs())).json()).jobs as Array<{ id: string }>
    expect(jobs.map((j) => j.id)).toEqual(['job2', 'job1'])
  })
  it('an open job still opens; another company\'s job never does; a non-sub is refused', async () => {
    asUser('u1', 'org1')
    mockDb = serverDb({})
    const ok = await at(() => subJob(new Request('http://x') as never, { params: { id: 'job1' } }))
    expect(ok.status).toBe(200)
    expect((await ok.json()).job).toMatchObject({ id: 'job1', address_text: '1 Main St' })
    expect((await at(() => subJob(new Request('http://x') as never, { params: { id: 'job3' } }))).status).toBe(404)
    asUser('u-office', 'org1')
    expect((await at(() => subJobs())).status).toBe(403)
  })
  it('PATCH: start then finish on the server, audited, project follows; a stale or finished job answers a real error', async () => {
    asUser('u1', 'org1')
    const fake = createFakeDb({
      sub_contractors: [{ id: 'sub1', org_id: 'org1', user_id: 'u1', company_name: 'Green Team' }],
      production_jobs: [{ id: 'job1', org_id: 'org1', assigned_sub_id: 'sub1', status: 'scheduled', project_id: 'p1', completed_at: null, cancelled_at: null, job_checklist: null }],
      projects: [{ id: 'p1', org_id: 'org1', status: 'in_progress' }],
      orgs: [{ id: 'org1', settings: {} }],
      production_job_changes: [],
    })
    mockDb = fake.client
    mockUserDb = null
    const patch = (body: unknown, id = 'job1') => at(() => subJobPatch(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }) as never, { params: { id } }))
    const job = () => fake.tables.production_jobs[0]
    // A move the sub may not make: 400, nothing written.
    expect((await patch({ status: 'complete' })).status).toBe(400)
    expect(job().status).toBe('scheduled')
    const start = await patch({ status: 'in_progress' })
    expect(start.status).toBe(200)
    expect(job()).toMatchObject({ status: 'in_progress' })
    expect(job().started_at).toBeTruthy()
    expect(fake.tables.production_job_changes[0]).toMatchObject({ job_id: 'job1', changed_by: 'u1', source: 'status', changes: [{ field: 'status', old: 'Scheduled', new: 'In progress' }] })
    const done = await patch({ status: 'complete', completion_notes: 'All set' })
    expect(done.status).toBe(200)
    expect(job()).toMatchObject({ status: 'complete', completion_notes: 'All set' })
    expect(fake.tables.projects[0].status).not.toBe('in_progress')
    // Just completed: inside the 2-hour default grace, so not closed yet; completing again is not a move the sub may make (400).
    expect((await patch({ status: 'complete' })).status).toBe(400)
    // Past the grace: the job is closed to the sub.
    job().completed_at = HOURS(3)
    expect((await patch({ status: 'complete' })).status).toBe(410)
    // Not this sub's job: 404.
    expect((await patch({ status: 'in_progress' }, 'nope')).status).toBe(404)
  })
  it('PATCH: the conditional update refuses a job changed meanwhile (409, never a fake success)', async () => {
    asUser('u1', 'org1')
    const fake = createFakeDb({
      sub_contractors: [{ id: 'sub1', org_id: 'org1', user_id: 'u1', company_name: 'Green Team' }],
      production_jobs: [{ id: 'job1', org_id: 'org1', assigned_sub_id: 'sub1', status: 'scheduled', project_id: null, completed_at: null, cancelled_at: null }],
      orgs: [{ id: 'org1', settings: {} }],
    })
    // The office moves the job between the sub's read and its write.
    const client = fake.client as unknown as { from: (t: string) => unknown }
    const realFrom = client.from.bind(client)
    let reads = 0
    client.from = (t: string) => {
      if (t === 'production_jobs' && ++reads === 2) fake.tables.production_jobs[0].status = 'on_hold'
      return realFrom(t)
    }
    mockDb = fake.client
    const r = await at(() => subJobPatch(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ status: 'in_progress' }) }) as never, { params: { id: 'job1' } }))
    expect(r.status).toBe(409)
    expect(fake.tables.production_jobs[0].status).toBe('on_hold')
  })
  it('a sub user from another company resolves only its own company (the sub row is looked up in the user\'s org)', async () => {
    asUser('u1', 'org2')
    mockDb = serverDb({})
    expect((await at(() => subJobs())).status).toBe(403)
  })
})

describe('migration 202612220200: the sub database rules are dropped, with an exact rollback', () => {
  const fs = jest.requireActual('fs') as typeof import('fs')
  const sql = fs.readFileSync('supabase/migrations/202612220200_sub_portal_server_reads.sql', 'utf8')
  const [up, down] = sql.split('-- ROLLBACK')
  const DENY_TABLES = ['production_jobs', 'customers', 'files', 'job_files', 'projects', 'proposals', 'proposal_line_items', 'production_job_notes', 'work_orders', 'work_order_photos']
  const POLICIES: Array<[string, string]> = [
    ['production_jobs', 'Subs can view assigned jobs'],
    ['customers', 'Subs can view customers for assigned jobs'],
    ['files', 'Subs can view shared files'],
    ['job_files', 'Subs can view shared job files'],
    ['production_job_notes', 'Subs can view shared notes'],
    ['projects', 'Subs can view projects for assigned jobs'],
    ['proposals', 'Subs can view accepted proposals for assigned jobs'],
    ['proposal_line_items', 'Subs can view proposal line items for assigned jobs'],
    ['work_orders', 'Subs can view assigned work orders'],
    ['work_orders', 'Subs can update assigned work orders'],
    ['work_order_photos', 'Subs can view their work order photos'],
    ['work_order_photos', 'Subs can insert photos for their work orders'],
  ]
  it('drops each sub rule and nothing else; the rollback recreates each one', () => {
    for (const [table, name] of POLICIES) {
      expect(up).toContain(`DROP POLICY IF EXISTS "${name}" ON public.${table};`)
      expect(down).toContain(`-- CREATE POLICY "${name}" ON public.${table}`)
    }
    expect((up.match(/DROP POLICY IF EXISTS "Subs can/g) ?? []).length).toBe(POLICIES.length)
    expect(up).not.toMatch(/ALTER TABLE|DROP FUNCTION|DROP TABLE/)
    // The only policies created are the restrictive sub denies.
    expect((up.match(/CREATE POLICY/g) ?? []).length).toBe(DENY_TABLES.length + 1) // + users
    // Every rollback line is commented: applying the file never runs it.
    expect(down.split('\n').slice(1).filter((l) => l.trim() && !l.trim().startsWith('--'))).toEqual([])
  })
  it('adds the sub deny: a SECURITY DEFINER function true only for a sub-only login (staff linked as a sub contact are not), and one RESTRICTIVE FOR ALL policy per table (signed-in only); the rollback removes both', () => {
    expect(up).toMatch(/CREATE OR REPLACE FUNCTION public\.is_sub_user_self\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path TO 'public', 'pg_temp'[\s\S]*?auth\.uid\(\) IS NOT NULL AND arx_private\.is_sub_only_login\(auth\.uid\(\)\)/)
    expect(up).toContain('REVOKE ALL ON FUNCTION public.is_sub_user_self() FROM anon;')
    for (const t of DENY_TABLES) {
      expect(up).toContain(`CREATE POLICY sub_user_deny ON public.${t} AS RESTRICTIVE FOR ALL TO authenticated\n  USING (NOT (SELECT public.is_sub_user_self())) WITH CHECK (NOT (SELECT public.is_sub_user_self()));`)
      expect(down).toContain(`-- DROP POLICY IF EXISTS sub_user_deny ON public.${t};`)
    }
    expect(down).toContain('-- DROP FUNCTION IF EXISTS public.is_sub_user_self();')
    // The root: get_user_org_id gives a sub-only login no company; users reads are denied too; staff linked as a sub contact are not subs.
    expect(up).toMatch(/CREATE OR REPLACE FUNCTION arx_private\.is_sub_only_login\(p_user uuid\)[\s\S]*?SECURITY DEFINER[\s\S]*?u\.role::text = 'sub' AND NOT coalesce\(u\.is_super_admin, false\)/)
    expect(up).toMatch(/CREATE OR REPLACE FUNCTION public\.get_user_org_id\(user_uuid uuid\)[\s\S]*?SET search_path TO 'public', 'pg_temp'[\s\S]*?\(u\.role::text <> 'sub' OR coalesce\(u\.is_super_admin, false\)\)/)
    expect(up).toContain('CREATE POLICY sub_user_deny ON public.users AS RESTRICTIVE FOR ALL TO authenticated')
    expect(up).toMatch(/CREATE TRIGGER guard_sub_login_links BEFORE INSERT OR UPDATE OF user_id ON public\.sub_contractors/)
    expect(up).toMatch(/CREATE TRIGGER guard_sub_login_links BEFORE INSERT OR UPDATE OF role ON public\.users/)
    // Rollback restores the original get_user_org_id body and drops the policy BEFORE the functions it uses.
    expect(down).toContain('--   SELECT org_id FROM users WHERE id = user_uuid;')
    expect(down.indexOf('-- DROP POLICY IF EXISTS sub_user_deny ON public.users;')).toBeLessThan(down.indexOf('-- DROP FUNCTION IF EXISTS public.is_sub_user_self();'))
    // Restrictive only narrows; never a permissive grant, never a USING that is true for a non-sub's denial.
    expect(up).not.toMatch(/AS PERMISSIVE/)
  })
  it('the app never hands out the sub login role', async () => {
    const { SUB_LOGIN_ROLE, USER_ROLE_CHOICES } = await import('@/lib/role-presets')
    expect(SUB_LOGIN_ROLE).toBe('sub')
    expect((USER_ROLE_CHOICES as readonly string[]).includes(SUB_LOGIN_ROLE)).toBe(false)
    expect(fs.readFileSync('lib/team-member-create.ts', 'utf8')).toContain('if (role === SUB_LOGIN_ROLE) return { ok: false, status: 400, error: SUB_LOGIN_REFUSAL')
    expect(fs.readFileSync('app/api/admin/users/route.ts', 'utf8')).toContain('if (role === SUB_LOGIN_ROLE) return NextResponse.json({ error: SUB_LOGIN_REFUSAL }, { status: 400 })')
    // Nothing in the app writes sub_contractors.user_id (the link); the database guard refuses it from a browser token.
    const { execSync } = jest.requireActual('child_process') as typeof import('child_process')
    const hits = execSync(`grep -rlE "from\\('sub_contractors'\\)[^\\n]*\\.(insert|update|upsert)\\([^)]*user_id" app lib --include=*.ts --include=*.tsx || true`, { encoding: 'utf8' }).trim()
    expect(hits).toBe('')
  })
  it('no sub portal page or route reads through the sub\'s own token any more (the dropped rules are not needed)', () => {
    for (const f of ['app/subs/jobs/page.tsx', 'app/subs/jobs/[id]/page.tsx', 'app/subs/work-orders/page.tsx', 'app/api/subs/jobs/route.ts', 'app/api/subs/jobs/[id]/route.ts', 'app/api/subs/work-orders/[id]/complete/route.ts']) {
      expect(fs.readFileSync(f, 'utf8')).not.toMatch(/@\/lib\/supabase\/server/)
    }

  })
})

describe('crew day pay link and Done / Skip after the grace', () => {
  it('a QR pay link is refused for a visit finished past the grace; a text to the customer still goes', async () => {
    const { POST: payLink } = await import('@/app/api/crew/day/[token]/visits/[id]/pay-link/route')
    mockCrewDay.mockResolvedValue({ orgId: 'o1', subId: 's1' })
    mockVisit.mockResolvedValue({ id: 'v1', status: 'completed', customerId: 'c1', completedAt: HOURS(5) })
    mockDb = createFakeDb({ orgs: [{ id: 'o1', settings: {} }] }).client
    const r = await payLink(post({ mode: 'qr' }), { params: { token: 't1', id: 'v1' } })
    expect((await r.clone().json()).error).toBe(CREW_WORK_FINISHED_MESSAGE)
    expect(r.status).toBe(410)
    // 'text' passes the finished check (it then needs online payments; the stub client has none, so it stops later, not with 410).
    expect((await payLink(post({ mode: 'text' }), { params: { token: 't1', id: 'v1' } })).status).not.toBe(410)
  })
  it('a resent Done on a finished visit is still "already done"; a Skip on it is refused', async () => {
    const { POST: act } = await import('@/app/api/crew/day/[token]/visits/[id]/route')
    mockCrewDay.mockResolvedValue({ orgId: 'o1', subId: 's1' })
    mockVisit.mockResolvedValue({ id: 'v1', status: 'completed', customerId: 'c1', completedAt: HOURS(5) })
    const done = await act(post({ action: 'done' }), { params: { token: 't1', id: 'v1' } })
    expect(await done.json()).toMatchObject({ alreadyDone: true })
    const skip = await act(post({ action: 'skip', reason: 'rain' }), { params: { token: 't1', id: 'v1' } })
    expect(skip.status).toBe(410)
  })
})

describe('grace read fails closed', () => {
  it('a failed settings read means 0 hours (closed at once), never the 2-hour default', async () => {
    const { loadCrewLinkGraceHours } = await import('@/lib/crew-link')
    const broken = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }
    expect(await loadCrewLinkGraceHours(broken as never, 'org1')).toBe(0)
    const empty = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { stored: null }, error: null }) }) }) }) }
    expect(await loadCrewLinkGraceHours(empty as never, 'org1')).toBe(2)
  })
})
