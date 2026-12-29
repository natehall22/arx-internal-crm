/** @jest-environment node */
/**
 * Scenario D - the permit list through its real routes, on the real database: old readers keep their answer, a fee becomes a cost once and
 * only when asked, and the job's sale, commission base and paid-in-full never move.
 */
import { randomUUID } from 'node:crypto'

import { PATCH as buttons } from '@/app/api/ops/jobs/[id]/permit/route'
import { GET as list, PATCH as change, POST as add } from '@/app/api/ops/jobs/[id]/permits/route'
import { POST as feeToCosts } from '@/app/api/ops/jobs/[id]/permits/cost/route'
import { PATCH as changeInspection, POST as addInspection } from '@/app/api/ops/jobs/[id]/permits/inspections/route'
import { GET as history } from '@/app/api/ops/jobs/[id]/history/route'
import { isJobPayable, loadDataHealth } from '@/lib/data-health'
import { loadJobCostLedger } from '@/lib/job-cost-ledger'
import { signInAs } from './auth-mock'
import { seedSignedRoofingJob, type RoofingDeal } from './roofing'
import { admin, exec, makeCompany, makeUser, sql, type Company } from './world'

jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())

let co: Company
let other: Company
let deal: RoofingDeal
let otherDeal: RoofingDeal

type Handler = (r: Request, c: { params: { id: string } }) => Promise<Response>
const call = async (h: Handler, body?: unknown, jobId = deal.jobId) => {
  const res = await h(new Request('https://crm.example/x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }), { params: { id: jobId } })
  return { status: res.status, body: await res.json() }
}
const old = () => sql<{ v: string }>(`select permit_required || '/' || permit_status || '/' || coalesce(permit_number, '-') as v from production_jobs where id = '${deal.jobId}'`)[0].v
const money = () => sql(`select sale_amount, commission_comp_base, status, allow_close_with_balance from production_jobs where id = '${deal.jobId}'`)[0]
const permits = async () => (await call(list as Handler)).body.permits
const healthCodes = async (now = new Date()) => ((await loadDataHealth(admin(), co.id, { now })).jobs.find((j) => j.jobId === deal.jobId)?.problems ?? []).filter((p) => p.code.startsWith('permit')).map((p) => [p.code, p.message])

beforeAll(async () => {
  co = await makeCompany('Permit Roofing')
  other = await makeCompany('Other Roofing')
  signInAs(co.ownerId)
  deal = await seedSignedRoofingJob(co, { n: 71, contractTotal: 16325, salesTax: 700 })
  otherDeal = await seedSignedRoofingJob(other, { n: 72, contractTotal: 1000, salesTax: 0 })
  exec(`update production_jobs set sale_amount = 16325, commission_comp_base = 15625 where id = '${deal.jobId}'`)
})

it('D1 the three buttons make one row and the old fields read as before; each tap is in the history', async () => {
  const before = money()
  expect((await call(buttons as Handler, { action: 'applied' })).body.permit).toMatchObject({ permit_required: true, permit_status: 'pending', permit_number: null })
  expect((await call(buttons as Handler, { action: 'approved', permit_number: 'BP-1' })).status).toBe(200)
  expect(old()).toBe('true/approved/BP-1')
  expect(await permits()).toHaveLength(1)
  expect(money()).toEqual(before)
  const lines = (await call(history as Handler)).body.entries.flatMap((e: { lines: string[] }) => e.lines)
  expect(lines).toEqual(expect.arrayContaining(['Permit added: (empty) → Building permit, waiting on approval', 'Building permit: status: Waiting on approval → Approved']))
})

let electrical = ''
it('D2 a second permit, denied then approved; the old buttons refuse while there are several; a second tap adds nothing', async () => {
  const body = { permit_type: 'Electrical', permit_number: 'E-9', status: 'denied', pulled_by: 'Brightline', fee: '125.50', expires_on: '2027-01-20', key: 'form-key-1' }
  const [a, b] = await Promise.all([call(add as Handler, body), call(add as Handler, body)])
  expect([a.status, b.status]).toEqual([200, 200])
  expect(a.body.permitId).toBe(b.body.permitId)
  electrical = a.body.permitId
  expect(await permits()).toHaveLength(2)
  expect(old()).toBe('true/denied/BP-1')
  expect((await call(buttons as Handler, { action: 'not_needed' })).status).toBe(409)
  expect(old()).toBe('true/denied/BP-1')
  expect((await call(change as Handler, { permitId: electrical, status: 'approved' })).status).toBe(200)
  expect(old()).toBe('true/approved/BP-1')
})

it('D3 the fee is a job cost only when asked, once whatever is tapped, and moves no commission, sale or balance', async () => {
  const before = money()
  expect((await loadJobCostLedger(admin(), co.id, [deal.jobId])).get(deal.jobId)?.lines).toEqual([])
  const both = await Promise.all([call(feeToCosts as Handler, { permitId: electrical }), call(feeToCosts as Handler, { permitId: electrical })])
  expect(both.map((r) => r.status)).toEqual([200, 200])
  expect(both.filter((r) => r.body.added)).toHaveLength(1)
  expect((await call(feeToCosts as Handler, { permitId: electrical })).body.added).toBe(false)
  const lines = (await loadJobCostLedger(admin(), co.id, [deal.jobId])).get(deal.jobId)!.lines
  expect(lines).toMatchObject([{ description: 'Electrical permit fee #E-9', amount: 125.5, cost_type: 'permit', approved: false, deduct_from_commission_base: false }])
  expect((await permits()).find((p: { id: string }) => p.id === electrical)).toMatchObject({ inCosts: true, costAmount: 125.5 })
  // The answer was lost after the claim: the retry writes the claimed line. A line somebody deleted may be added again.
  exec(`delete from job_cost_lines where id = '${lines[0].id}'`)
  expect((await call(feeToCosts as Handler, { permitId: electrical })).body.added).toBe(true)
  exec(`update job_cost_lines set deleted_at = now() where id = '${lines[0].id}'`)
  expect((await call(feeToCosts as Handler, { permitId: electrical })).body.added).toBe(true)
  expect((await loadJobCostLedger(admin(), co.id, [deal.jobId])).get(deal.jobId)!.lines).toHaveLength(1)
  expect(money()).toEqual(before)
})

it('D4 a failed permit inspection is on Today until it has a re-inspection date; an expiring permit is too; neither holds pay', async () => {
  const now = new Date('2026-12-29T15:00:00Z')
  const payable = await isJobPayable(admin(), deal.jobId, { orgId: co.id, now } as never)
  const failed = await call(addInspection as Handler, { permitId: electrical, inspection_type: 'Rough-in', inspection_date: '2026-12-20', result: 'failed', reinspection_fee: 50, key: 'insp-key-1' })
  expect(failed.status).toBe(200)
  expect(await healthCodes(now)).toEqual([
    ['permit_reinspect', 'Electrical rough-in permit inspection failed Dec 20. To fix: Brightline.'],
    ['permit_expiring', 'Electrical permit #E-9 expires Jan 20, 2027.'],
  ])
  expect(await isJobPayable(admin(), deal.jobId, { orgId: co.id, now } as never)).toEqual(payable)
  const turned = await call(changeInspection as Handler, { permitId: electrical, inspectionId: failed.body.inspectionId, result: 'passed' })
  expect(turned.status).toBe(409)
  const again = { permitId: electrical, inspection_type: 'Typed wrong', result: 'passed', inspection_date: '2027-01-04', reinspection_of: failed.body.inspectionId }
  const two = await Promise.all([call(addInspection as Handler, { ...again, key: 'insp-key-2' }), call(addInspection as Handler, { ...again, key: 'insp-key-3' })])
  expect(two.map((r) => r.status).sort()).toEqual([200, 409])
  expect((await healthCodes(now)).map((c) => c[0])).toEqual(['permit_expiring'])
  // Its fee is a cost once, like the permit's.
  const fees = await Promise.all([call(feeToCosts as Handler, { permitId: electrical, inspectionId: failed.body.inspectionId }), call(feeToCosts as Handler, { permitId: electrical, inspectionId: failed.body.inspectionId })])
  expect(fees.filter((r) => r.body.added)).toHaveLength(1)
  expect((await loadJobCostLedger(admin(), co.id, [deal.jobId])).get(deal.jobId)!.lines.filter((l) => l.amount === 50)).toMatchObject([{ description: 'Electrical rough-in permit inspection: re-inspection fee #E-9', deduct_from_commission_base: false }])
  // After its day, with no result: back on Today.
  expect((await healthCodes(new Date('2027-01-05T15:00:00Z'))).map((c) => c[0])).toContain('permit_result')
  // Its kind came from the failed one, and it has no result yet.
  expect((await permits()).find((p: { id: string }) => p.id === electrical).inspections).toMatchObject([{ type: 'Rough-in', result: 'failed' }, { type: 'Rough-in', result: 'scheduled', date: '2027-01-04' }])
  // The re-inspection taken away: the failure needs a date again.
  const booked = two.find((r) => r.status === 200)!.body.inspectionId
  expect((await call(changeInspection as Handler, { permitId: electrical, inspectionId: booked, removed: true })).status).toBe(200)
  expect((await healthCodes(now)).map((c) => c[0])).toEqual(['permit_reinspect', 'permit_expiring'])
  // A removed permit needs nothing.
  await call(change as Handler, { permitId: electrical, removed: true })
  expect(await healthCodes(now)).toEqual([])
  expect(old()).toBe('true/approved/BP-1')
  await call(change as Handler, { permitId: electrical, removed: false })
})

it('D5 no money and no way in for people without it, and nothing across companies', async () => {
  const setter = await makeUser(co.id, 'setter', 'Sam')
  signInAs(setter)
  for (const h of [list, add, change, buttons, addInspection, changeInspection, feeToCosts]) expect((await call(h as Handler, h === list ? undefined : { permitId: electrical, action: 'approved' })).status).toBe(403)
  // Somebody limited to other work: the shared gate hides the job from every permit route.
  signInAs(await makeUser(co.id, 'operations', 'Lawn', { category_limit: ['lawn'] }))
  for (const h of [list, add, change, buttons, addInspection, changeInspection, feeToCosts]) expect((await call(h as Handler, h === list ? undefined : { permitId: electrical, action: 'approved' })).status).toBe(404)
  signInAs(other.ownerId)
  expect((await call(list as Handler)).status).toBe(404)
  expect((await call(change as Handler, { permitId: electrical, status: 'denied' }, otherDeal.jobId)).status).toBe(404)
  expect((await call(addInspection as Handler, { permitId: electrical, inspection_type: 'Final', inspection_date: '2027-01-04' }, otherDeal.jobId)).status).toBe(404)
  expect((await call(feeToCosts as Handler, { permitId: electrical }, otherDeal.jobId)).status).toBe(404)
  signInAs(co.ownerId)
  expect((await call(change as Handler, { permitId: electrical, add_document: randomUUID() })).status).toBe(404)
})

it('D6 a cancelled job: permits stay readable, cannot change, and need nothing', async () => {
  exec(`update production_jobs set status = 'cancelled', cancelled_at = now(), cancellation_reason = 'other', cancellation_notes = 'x' where id = '${deal.jobId}'`)
  expect(await permits()).toHaveLength(2)
  expect((await call(change as Handler, { permitId: electrical, status: 'denied' })).status).toBe(409)
  expect((await call(addInspection as Handler, { permitId: electrical, inspection_type: 'Final', inspection_date: '2027-01-04' })).status).toBe(409)
  expect((await call(buttons as Handler, { action: 'approved' })).status).toBe(404)
  expect(await healthCodes(new Date('2026-12-29T15:00:00Z'))).toEqual([])
  expect(old()).toBe('true/approved/BP-1')
})

it('D7 a number left on a "not needed" job is kept, with a history line, when a new permit takes its place', async () => {
  const d = await seedSignedRoofingJob(co, { n: 73, contractTotal: 1000, salesTax: 0 })
  exec(`update production_jobs set permit_number = 'OLD-7' where id = '${d.jobId}'`)
  expect((await call(add as Handler, { permit_type: 'Electrical', key: 'form-key-7' }, d.jobId)).status).toBe(200)
  expect((await call(list as Handler, undefined, d.jobId)).body.permits.map((p: { number: string | null; removed: boolean }) => [p.number, p.removed]).sort()).toEqual([[null, false], ['OLD-7', true]].sort())
  expect((await call(history as Handler, undefined, d.jobId)).body.entries.flatMap((e: { lines: string[] }) => e.lines)).toContain('Old permit number kept with the removed permits: (empty) → #OLD-7')
})
