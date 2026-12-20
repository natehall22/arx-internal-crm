/** @jest-environment node */
import { mayLogPallets, palletsDiffText, palletsSummary, parsePalletsUsed, soldPallets } from '@/lib/lot-pallets'

const lot = jest.fn()
const recorded: unknown[][] = []
jest.mock('@/lib/lot-jobs', () => ({ loadLotContext: (...a: unknown[]) => lot(...a) }))
jest.mock('@/lib/job-changes', () => ({ recordJobChanges: (...a: unknown[]) => { recorded.push(a); return Promise.resolve() } }))

type Q = { table: string; op: string; vals?: Record<string, unknown>; filters: Array<[string, string, unknown]> }
let queries: Q[] = []
let job: Record<string, unknown> | null = null
let readError: { code: string; message: string } | null = null
let updateRows = 1
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: (_a: unknown, org: string) => ({
    from: (table: string) => {
      const q: Q = { table, op: 'select', filters: [['eq', 'org_id', org]] }
      queries.push(q)
      const chain: Record<string, unknown> = {}
      const done = () => {
        if (table === 'lot_work_lines') return { data: [{ job_id: 'j1', unit: 'pallet', qty: 10 }], error: null }
        if (q.op === 'update') return { data: Array.from({ length: updateRows }, () => ({ id: 'j1' })), error: null }
        return { data: job, error: readError }
      }
      for (const m of ['eq', 'is', 'in']) chain[m] = (c: string, v: unknown) => { q.filters.push([m, c, v]); return chain }
      chain.select = () => chain
      chain.update = (v: Record<string, unknown>) => { q.op = 'update'; q.vals = v; return chain }
      chain.maybeSingle = () => Promise.resolve(done())
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(done()).then(res)
      return chain
    },
  }),
}))

import { writeLotPalletsUsed } from '@/lib/lot-pallets-db'

const admin = {} as never
const base = { id: 'j1', pallets_used: null, pallets_used_note: null, pallets_used_by_label: null, pallets_used_at: null, cancelled_at: null }
beforeEach(() => {
  queries = []
  recorded.length = 0
  job = { ...base }
  readError = null
  updateRows = 1
  lot.mockReset()
  lot.mockResolvedValue({ jobId: 'j1' })
})

describe('parsePalletsUsed', () => {
  it('accepts counts, 0, strings and two decimals', () => {
    expect(parsePalletsUsed({ used: 12 })).toEqual({ ok: true, value: { used: 12, note: null } })
    expect(parsePalletsUsed({ used: '10.5', note: '  corner lot ' })).toEqual({ ok: true, value: { used: 10.5, note: 'corner lot' } })
    expect(parsePalletsUsed({ used: 0 })).toMatchObject({ ok: true })
  })
  it.each([[-1], [NaN], [10001], ['abc'], [''], [null], [1.234], [{}], ['0x10'], ['1e3'], ['-1'], ['1,5'], [100000]])('refuses %p', (used) => {
    expect(parsePalletsUsed({ used })).toMatchObject({ ok: false, status: 400 })
  })
  it('refuses a long or non-text note', () => {
    expect(parsePalletsUsed({ used: 1, note: 'x'.repeat(301) })).toMatchObject({ ok: false })
    expect(parsePalletsUsed({ used: 1, note: 5 })).toMatchObject({ ok: false })
    expect(parsePalletsUsed(null)).toMatchObject({ ok: false })
  })
})

describe('permission rule', () => {
  it('office needs jobs:edit; a crew needs the stop to be assigned', () => {
    expect(mayLogPallets({ kind: 'office', canEdit: true })).toBe(true)
    expect(mayLogPallets({ kind: 'office', canEdit: false })).toBe(false)
    expect(mayLogPallets({ kind: 'crew', assigned: true })).toBe(true)
    expect(mayLogPallets({ kind: 'crew', assigned: false })).toBe(false)
  })
})

describe('sold / diff text', () => {
  it('sums only pallet lines', () => {
    expect(soldPallets([{ unit: 'pallet', qty: 6 }, { unit: 'Pallet', qty: 4 }, { unit: 'each', qty: 1 }, { unit: null, qty: 3 }])).toBe(10)
  })
  it('writes the difference with no money', () => {
    expect(palletsDiffText(10, 12)).toBe('+2')
    expect(palletsDiffText(10, 8.5)).toBe('-1.5')
    expect(palletsDiffText(10, 10)).toBe('same as sold')
    expect(palletsSummary({ sold: 10, used: 12 })).toBe('Scope: 10 pallets · Used: 12 (+2)')
    expect(palletsSummary({ sold: 1, used: null })).toBe('Scope: 1 pallet · Used: not entered')
    expect(palletsSummary({ sold: 10, used: 12 })).not.toMatch(/\$/)
  })
})

describe('writeLotPalletsUsed', () => {
  const input = { used: 12, note: 'ditch' }
  it('writes once, company-scoped, with who and an audit row', async () => {
    const r = await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'Smith Crew' })
    expect(r).toEqual({ ok: true, changed: true })
    const up = queries.find((q) => q.op === 'update')!
    expect(up.filters).toContainEqual(['eq', 'org_id', 'org1'])
    expect(up.filters).toContainEqual(['is', 'pallets_used', null])
    expect(up.vals).toMatchObject({ pallets_used: 12, pallets_used_note: 'ditch', pallets_used_by: null, pallets_used_by_label: 'Smith Crew' })
    expect(lot).toHaveBeenCalledWith(admin, 'j1', 'org1')
    expect(recorded).toHaveLength(1)
    expect((recorded[0][5] as Array<{ field: string; new: string }>)[0]).toMatchObject({ field: 'pallets_used', new: '12' })
  })
  it('refuses a job that is not a lot (404, nothing written)', async () => {
    lot.mockResolvedValue(null)
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'x' })).toMatchObject({ ok: false, status: 404 })
    expect(queries.some((q) => q.op === 'update')).toBe(false)
  })
  it('refuses a cancelled job', async () => {
    job = { ...base, cancelled_at: '2026-12-01' }
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'x' })).toMatchObject({ ok: false, status: 409 })
    expect(queries.some((q) => q.op === 'update')).toBe(false)
  })
  it('same numbers again writes nothing', async () => {
    job = { ...base, pallets_used: '12', pallets_used_note: 'ditch' }
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'x' })).toEqual({ ok: true, changed: false })
    expect(queries.some((q) => q.op === 'update')).toBe(false)
    expect(recorded).toHaveLength(0)
  })
  it('a second phone that lost the race gets 409, no audit row', async () => {
    updateRows = 0
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'x' })).toMatchObject({ ok: false, status: 409 })
    expect(recorded).toHaveLength(0)
  })
  it('matches the note, count and stamp it read, so a same-count different-note save is refused', async () => {
    job = { ...base, pallets_used: '12', pallets_used_note: 'old', pallets_used_at: '2026-12-19T10:00:00Z' }
    await writeLotPalletsUsed(admin, 'org1', 'j1', { used: 12, note: 'new' }, { userId: null, label: 'x' })
    const f = queries.find((q) => q.op === 'update')!.filters
    expect(f).toContainEqual(['eq', 'pallets_used_note', 'old'])
    expect(f).toContainEqual(['eq', 'pallets_used_at', '2026-12-19T10:00:00Z'])
    updateRows = 0
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', { used: 12, note: 'newer' }, { userId: null, label: 'x' })).toMatchObject({ ok: false, status: 409 })
  })
  it('before the migration it answers 503 and never throws', async () => {
    readError = { code: '42703', message: 'column production_jobs.pallets_used does not exist' }
    job = null
    expect(await writeLotPalletsUsed(admin, 'org1', 'j1', input, { userId: null, label: 'x' })).toMatchObject({ ok: false, status: 503 })
  })
})
