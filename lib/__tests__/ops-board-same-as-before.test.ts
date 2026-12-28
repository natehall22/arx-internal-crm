/** @jest-environment node */
/**
 * The Jobs page and its refresh give every person the same rows, in the same order, with the same fields and amounts as before they
 * shared one loader (lib/ops-board-load.ts) and before their reads ran side by side.
 *
 * `fixtures/ops-board-golden.json` was recorded on main at 66737d1c (the two separate loaders, before this branch) from the company in
 * lib/test-helpers/ops-board-company.ts: one `job:hash` per row. RECORD_BOARD_GOLDEN=1 records whatever loader is checked out, so record
 * only from code known to be right (main, in its own checkout), never from the change being tested.
 */
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'

import { boardTables, ORGS, PEOPLE, fakeDb, type Tables } from '@/lib/test-helpers/ops-board-company'

const GOLDEN = path.join(__dirname, 'fixtures/ops-board-golden.json')
const RECORD = process.env.RECORD_BOARD_GOLDEN === '1'

let mockTables: Tables = {}
let mockMe: Record<string, unknown> = {}
const mockDb = fakeDb(() => mockTables)
const mockCtx = () => ({ profile: { ...mockMe }, authUser: { id: mockMe.id }, user: { id: mockMe.id } })
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => mockDb }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => mockCtx(), requireAuthApi: async () => mockCtx() }))
jest.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined }), headers: () => new Map() }))
jest.mock('next/navigation', () => ({ redirect: (u: string) => { throw new Error(`redirect ${u}`) }, notFound: () => { throw new Error('notFound') } }))
jest.mock('@/app/ops/OpsClient', () => ({ __esModule: true, default: () => null }))
// The Materials tab's own per-job answer has its own tests; here the recorded status stands in.
jest.mock('@/lib/supplier-orders', () => ({ loadJobMaterialsState: async (_a: unknown, _o: string, _j: string, stored: string | null) => jest.requireActual('@/lib/job-materials-state').deriveMaterialsState({ stored }) }))

type Row = Record<string, unknown> & { id: string }
/** Fields the page always had and the refresh did not: the shared loader now sends them on both (checked against the page below). */
const NEW_ON_REFRESH = ['owner_user_id', 'last_payment_at']

/** One line per job, order kept. Keys are sorted, so only a value, a missing key or a new key changes it. */
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v
const line = (r: Row) => `${r.id.slice(-3)}:${createHash('sha256').update(JSON.stringify(canon(r))).digest('hex').slice(0, 12)}`

async function pageJobs(): Promise<{ jobs: Row[]; props: Record<string, unknown> } | string> {
  try {
    const node = (await require('@/app/ops/page').default()) as { props: Record<string, unknown> & { initialJobs: Row[] } }
    return { jobs: node.props.initialJobs, props: node.props }
  } catch (e) {
    return String((e as Error).message)
  }
}
async function refreshJobs(query = ''): Promise<{ jobs: Row[]; body: Record<string, unknown> } | string> {
  const res = (await require('@/app/api/ops/jobs/route').GET(new Request(`https://crm.test/api/ops/jobs${query}`))) as Response
  const body = await res.json()
  return res.status === 200 ? { jobs: body.jobs, body } : `HTTP ${res.status}`
}

describe('Jobs: same rows as before', () => {
  const golden: Record<string, unknown> = RECORD ? {} : JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
  const check = (key: string, got: unknown) => {
    if (RECORD) golden[key] = got
    else expect({ [key]: got }).toEqual({ [key]: golden[key] })
  }
  beforeAll(() => {
    jest.useFakeTimers({ now: new Date('2026-12-28T16:00:00Z'), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask'] })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterAll(() => {
    jest.useRealTimers()
    if (RECORD) fs.writeFileSync(GOLDEN, `${JSON.stringify(golden, null, 1)}\n`)
  })

  for (const org of Object.keys(ORGS)) {
    for (const [who, person] of Object.entries(PEOPLE)) {
      test(`${org}: ${who}`, async () => {
        mockTables = boardTables()
        mockMe = person(ORGS[org])
        const page = await pageJobs()
        check(`${org} ${who} page`, typeof page === 'string' ? page : page.jobs.map(line))
        for (const query of ['', '?catch_up=1', '?status=complete', '?date_from=2026-12-20&date_to=2027-01-05']) {
          mockTables = boardTables()
          const r = await refreshJobs(query)
          // The customer of a job with none of its own (from its project, else its lead) used to be filled in by the browser after a refresh.
          const strip = (j: Row) => { const c: Row = { ...j, ...(j.customer_id ? {} : { customer: null }) }; for (const k of NEW_ON_REFRESH) delete c[k]; return c }
          check(`${org} ${who} refresh ${query}`, typeof r === 'string' ? r : { ...r.body, jobs: r.jobs.map((j) => line(strip(j))) })
          if (!RECORD && query === '?catch_up=1' && typeof r !== 'string' && typeof page !== 'string') {
            // One loader now: the refresh sends exactly what the page drew, so nothing changes on screen when it lands.
            const drawn = new Map(page.jobs.map((j) => [j.id, line(j)]))
            expect(r.jobs.map(line).sort()).toEqual(Array.from(drawn.values()).sort())
          }
        }
      })
    }
  }

  for (const org of Object.keys(ORGS)) {
    test(`${org}: "Needs you" on Today, pay plans included`, async () => {
      mockTables = boardTables()
      const report = await require('@/lib/data-health').loadDataHealth(mockDb, ORGS[org], { now: new Date('2026-12-28T16:00:00Z') })
      expect(report.jobs.length).toBeGreaterThan(30)
      check(`${org} needs you`, { ...report, jobs: report.jobs.map((j: { jobId: string }) => line({ ...j, id: j.jobId })) })
    })
  }

  if (!RECORD) {
    test('the cases below are really in the company (an empty list proves nothing)', () => {
      const rows = (k: string) => golden[k] as string[]
      expect(rows('roofing owner page').length).toBe(48)
      expect(golden['roofing setter with a job-board grant page']).toBe('redirect /dashboard')
      expect(golden['roofing setter with a job-board grant refresh ']).toBe('HTTP 403')
      expect(golden['roofing field tech page']).toBe('redirect /dashboard')
      const own = rows('roofing closer, own records page').length
      expect(own).toBeGreaterThan(0)
      expect(own).toBeLessThan(48)
      const limited = rows('roofing office, one category page').length
      expect(limited).toBeGreaterThan(0)
      expect(limited).toBeLessThan(48)
      // Money fields differ by person, so their rows cannot hash the same.
      expect(rows('roofing office, money off page')[0]).not.toBe(rows('roofing owner page')[0])
    })
  }
})
