/** @jest-environment node */
import { capReads } from '@/lib/read-watch'
import { BOARD_READS_AT_ONCE, loadOpsBoardJobs } from '@/lib/ops-board-load'
import { ORGS, PEOPLE, boardTables, fakeDb } from '@/lib/test-helpers/ops-board-company'

const tick = () => new Promise((r) => setTimeout(r, 1))
/** A client whose requests take a moment; `most` = the most that were out together. */
function slow(inner: any, seen: { out: number; most: number }) {
  const around = (q: any): any => new Proxy(q, {
    get: (t, p) => p === 'then'
      ? (ok: any, bad: any) => { seen.most = Math.max(seen.most, ++seen.out); return tick().then(() => t).finally(() => { seen.out-- }).then(ok, bad) }
      : typeof t[p] === 'function' ? (...a: unknown[]) => around(t[p](...a)) : t[p],
  })
  return { from: (t: string) => around(inner.from(t)) }
}
const failing = { from: () => ({ select: (s: string) => ({ then: (ok: any, bad: any) => (s === 'down' ? Promise.reject(new Error('down')) : Promise.resolve({ data: s, error: s === 'bad' ? { message: 'bad' } : null })).then(ok, bad) }) }) }

test('two clients share one cap, every answer comes back, and a failed request gives its place back', async () => {
  const cap = capReads(3)
  const seen = { out: 0, most: 0 }
  const [a, b] = [cap(slow(failing, seen) as never), cap(slow(failing, seen) as never)] as any[]
  const asked = Array.from({ length: 30 }, (_, i) => (i % 5 === 0 ? 'down' : i % 7 === 0 ? 'bad' : `row ${i}`))
  const got = await Promise.allSettled(asked.map(async (s, i) => await (i % 2 ? a : b).from('t').select(s)))
  expect(got.map((r) => (r.status === 'rejected' ? r.reason.message : r.value.data))).toEqual(asked)
  expect(got[7]).toMatchObject({ value: { error: { message: 'bad' } } })
  expect(seen).toEqual({ out: 0, most: 3 })
})

test('the whole Jobs load stays inside the cap and gives the same jobs', async () => {
  const org = ORGS.grounds
  const rows = boardTables()
  // Enough jobs that each step has several chunks and would go past the cap on its own.
  const base = rows.production_jobs.filter((j) => j.org_id === org)
  rows.production_jobs = Array.from({ length: 1500 }, (_, i) => ({ ...base[i % base.length], id: `bbbb0f06-0000-4000-8000-${String(i).padStart(12, '0')}` }))
  const plain = fakeDb(() => rows)
  const access = { permissions: { fullAccess: true, permissionNames: new Set<string>() }, canViewJobFinancials: true }
  const load = async (db: any) => (await loadOpsBoardJobs(db, PEOPLE.owner(org) as never, access, { catchUp: false, order: 'newest' })).jobs
  const free = { out: 0, most: 0 }
  const seen = { out: 0, most: 0 }
  const jobs = await load(slow(plain, free))
  expect(await load(capReads(BOARD_READS_AT_ONCE)(slow(plain, seen) as never))).toEqual(jobs)
  expect(free.most).toBeGreaterThan(BOARD_READS_AT_ONCE)
  expect(seen).toEqual({ out: 0, most: BOARD_READS_AT_ONCE })
})
