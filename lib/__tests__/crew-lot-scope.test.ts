/** @jest-environment node */
/** A lot's crew scope on the crew page (loadCrewLotScope): live, unbilled, office lines only; trade-named lines only for that trade's crew. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/org-trades', () => ({
  ...jest.requireActual('@/lib/org-trades'),
  loadOrgTrades: async () => [
    { slug: 'sod', label: 'Sod', sort: 10, active: true, matchKeywords: ['sod'] },
    { slug: 'grading', label: 'Grading', sort: 20, active: true, matchKeywords: ['grading', 'fine grade'] },
  ],
}))

import { loadCrewLotScope } from '@/lib/crew-flow-db'

const O = 'org1'
const line = (id: string, description: string, over: Record<string, unknown> = {}) => ({ id, org_id: O, job_id: 'j1', description, unit: 'pallet', qty: 5, invoice_id: null, removed_at: null, auto_kind: null, crew_sub_id: null, created_at: `2026-12-19T1${id}:00:00Z`, ...over })

it('drops billed, removed, automatic and crew-added lines; the sod crew never sees the grading', async () => {
  const db = createFakeDb({
    lot_work_lines: [
      line('1', 'Sod pallet - Zoysia'),
      line('2', 'Fine grade the yard', { unit: 'job', qty: 1 }),
      line('3', 'Pine straw', { unit: 'bale', qty: 12 }),
      line('4', 'Sod pallet - billed', { invoice_id: 'inv1' }),
      line('5', 'Sod pallet - removed', { removed_at: '2026-12-19T00:00:00Z' }),
      line('6', 'Small order charge', { auto_kind: 'small_order' }),
      line('7', 'Extra holly', { crew_sub_id: 's1' }),
      line('8', 'Other company', { org_id: 'org2' }),
    ],
  })
  const out = await loadCrewLotScope(db.client as never, O, [{ jobId: 'j1', trade: 'sod' }])
  expect(out.j1.map((l) => l.name)).toEqual(['Sod pallet - Zoysia', 'Pine straw'])
  const grader = await loadCrewLotScope(db.client as never, O, [{ jobId: 'j1', trade: 'grading' }])
  expect(grader.j1.map((l) => l.name)).toEqual(['Fine grade the yard', 'Pine straw'])
})
