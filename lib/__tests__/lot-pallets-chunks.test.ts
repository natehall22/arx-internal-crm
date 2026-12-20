/** @jest-environment node */
/** loadLotPallets reads in chunks of 200 ids (a single .in() with hundreds of ids is too long for the API), and still answers every job. */
type Q = { table: string; ids: string[] }
const queries: Q[] = []
jest.mock('@/lib/lot-jobs', () => ({ loadLotContext: jest.fn() }))
jest.mock('@/lib/job-changes', () => ({ recordJobChanges: jest.fn() }))
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({
    from: (table: string) => {
      const q: Q = { table, ids: [] }
      queries.push(q)
      const chain: Record<string, unknown> = {}
      chain.select = () => chain
      chain.is = () => chain
      chain.in = (_c: string, v: string[]) => { q.ids = v; return chain }
      chain.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(
          table === 'production_jobs'
            ? { data: q.ids.map((id) => ({ id, pallets_used: id === 'j699' ? 9 : null, pallets_used_note: null, pallets_used_by_label: null, pallets_used_at: null })), error: null }
            : { data: q.ids.map((id) => ({ job_id: id, unit: 'pallet', qty: 7 })), error: null }
        ).then(res)
      return chain
    },
  }),
}))

import { loadLotPallets } from '@/lib/lot-pallets-db'

it('700 jobs: 4 chunks per table, none over 200 ids, every job answered', async () => {
  const ids = Array.from({ length: 700 }, (_, i) => `j${i}`)
  const out = await loadLotPallets({} as never, 'o1', ids)
  for (const table of ['production_jobs', 'lot_work_lines']) {
    const qs = queries.filter((q) => q.table === table)
    expect(qs).toHaveLength(4)
    expect(Math.max(...qs.map((q) => q.ids.length))).toBeLessThanOrEqual(200)
    expect(qs.flatMap((q) => q.ids).sort()).toEqual([...ids].sort())
  }
  expect(out.size).toBe(700)
  expect(out.get('j0')).toMatchObject({ sold: 7, used: null })
  expect(out.get('j699')).toMatchObject({ sold: 7, used: 9 })
})
