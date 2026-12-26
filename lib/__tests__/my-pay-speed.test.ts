/**
 * My pay must open fast (6.3 s on its first live open, 2026-12-26: about 45 database reads, one after another). A wall clock says
 * nothing here, so this counts ROUNDS: reads that wait for an earlier read's answer. Each round costs one trip to the database.
 */
import { build, NOW, ORG } from '@/lib/test-helpers/my-pay-db'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadMyPaySummary } from '@/lib/my-pay-summary'
import { loadPayWeek } from '@/lib/payroll-pay-week'

jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))

/** Holds every read until nothing else can start, then answers them all together: one round. */
function countRounds(db: { from: (t: string) => unknown }) {
  const seen = { rounds: 0, reads: [] as string[] }
  let waiting: Array<() => void> = []
  const gate = () =>
    new Promise<void>((go) => {
      waiting.push(go)
      if (waiting.length > 1) return
      setTimeout(() => {
        const all = waiting
        waiting = []
        seen.rounds++
        all.forEach((f) => f())
      }, 5)
    })
  const hold = (q: object, table: string): unknown =>
    new Proxy(q, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown
        if (typeof v !== 'function') return v
        if (key === 'then') {
          return (ok: never, no: never) => {
            seen.reads.push(table)
            return gate().then(() => target as never).then(ok, no)
          }
        }
        return (...args: unknown[]) => {
          const next = (v as (...a: unknown[]) => unknown).apply(target, args)
          return next && typeof next === 'object' ? hold(next, table) : next
        }
      },
    })
  return { seen, client: new Proxy(db, { get: (t, k) => (k === 'from' ? (table: string) => hold(t.from(table) as object, table) : Reflect.get(t, k)) }) }
}

/** Twelve more sold jobs waiting to be installed, over several sale dates. */
const withMoreJobs = () => {
  const db = build()
  const more = Array.from({ length: 12 }, (_, i) => ({ ...db.tables.production_jobs[0], id: `w${i}`, job_number: `26-02${i}`, status: 'sold', completed_at: null, project_id: `wp${i}`, sale_date: `2026-10-${String((i % 6) + 7).padStart(2, '0')}` }))
  db.tables.production_jobs.push(...more)
  db.tables.projects.push(...more.map((j, i) => ({ id: j.project_id, org_id: ORG, opportunity_id: `wo${i}` })))
  db.tables.opportunities.push(...more.map((_, i) => ({ id: `wo${i}`, org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' })))
  return db
}

const measure = async (db: ReturnType<typeof build>, at: Date) => {
  // The office has opened the week, and the plans shared for 30 seconds have run out: a cold open.
  await loadPayWeek(db.client, ORG, NOW)
  clock += 60_000
  const { seen, client } = countRounds(db.client as never)
  const pay = await loadMyPaySummary(client as never, ORG, 'c1', at)
  return { ...seen, pay }
}

let clock = Date.now()
beforeAll(() => void jest.spyOn(Date, 'now').mockImplementation(() => clock))
afterAll(() => jest.restoreAllMocks())

describe('My pay opens in a few rounds of reads', () => {
  it('an open week, and more jobs do not add rounds', async () => {
    const few = await measure(build(), NOW)
    const many = await measure(withMoreJobs(), NOW)
    expect(few.pay.current?.amount).toBeGreaterThan(0)
    expect(many.pay.coming?.jobs).toBeGreaterThan(few.pay.coming?.jobs ?? 0)
    expect(few.rounds).toBeLessThanOrEqual(16)
    expect(many.rounds).toBeLessThanOrEqual(few.rounds + 1)
  })

  it('the week after an approval, with a last check', async () => {
    const db = withMoreJobs()
    const week = await loadPayWeek(db.client, ORG, NOW)
    await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'a', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    const later = await measure(db, new Date(NOW.getTime() + 7 * 86_400_000))
    expect(later.rounds).toBeLessThanOrEqual(18)
  })
})
