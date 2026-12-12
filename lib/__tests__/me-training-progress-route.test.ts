/** @jest-environment node */
// GET/PUT /api/me/training-progress: own row only (org + user from the signed-in profile), strict body, 8 KB cap,
// and the deploy-order fallbacks (table missing → GET empty defaults, PUT 503).

const mockRequireAuthApi = jest.fn()
jest.mock('@/lib/auth', () => {
  class CompanyLookupUnavailableError extends Error {}
  return { CompanyLookupUnavailableError, requireAuthApi: () => mockRequireAuthApi() }
})

type Row = Record<string, unknown>
let mockRows: Row[] = []
let mockMissingTable = false
const mockWrites: Array<{ kind: 'insert' | 'update'; row: Row }> = []
/** Runs once just before a write lands: lets a test slip in a concurrent save from "another device". */
let mockBeforeWrite: (() => void) | null = null
const MISSING = { code: 'PGRST205', message: "Could not find the table 'public.rep_training_progress' in the schema cache" }
const sameInstant = (a: unknown, b: unknown) => Date.parse(String(a)) === Date.parse(String(b))

// In-memory table with the real unique (org_id, user_id) key and a real conditional UPDATE (filters applied at write time).
function mockQuery(table: string) {
  if (table !== 'rep_training_progress') throw new Error(`unexpected table ${table}`)
  const filters: Array<[string, unknown]> = []
  // Range filters compare real instants, with microseconds kept (PostgreSQL does; JS Date would drop them).
  const ranges: Array<[string, 'gte' | 'lt', string]> = []
  let op: { kind: 'select' } | { kind: 'insert'; row: Row } | { kind: 'update'; values: Row } = { kind: 'select' }
  const micros = (v: unknown) => {
    const m = /^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(String(v))
    if (!m) throw new Error(`bad timestamp ${String(v)}`)
    return BigInt(Date.parse(`${m[1]}${m[3]}`)) * BigInt(1000) + BigInt(((m[2] ?? '') + '000000').slice(0, 6))
  }
  const match = (r: Row) =>
    filters.every(([c, v]) => (c === 'updated_at' ? sameInstant(r[c], v) : r[c] === v)) &&
    ranges.every(([c, k, v]) => (k === 'gte' ? micros(r[c]) >= micros(v) : micros(r[c]) < micros(v)))
  const run = () => {
    if (mockMissingTable) return { data: null, error: MISSING }
    if (op.kind !== 'select') { const f = mockBeforeWrite; mockBeforeWrite = null; f?.() }
    if (op.kind === 'insert') {
      const row = op.row
      if (mockRows.some((r) => r.org_id === row.org_id && r.user_id === row.user_id)) return { data: [], error: null } // DO NOTHING
      mockRows.push({ ...row }); mockWrites.push({ kind: 'insert', row })
      return { data: [{ updated_at: row.updated_at }], error: null }
    }
    if (op.kind === 'update') {
      const hit = mockRows.filter(match)
      for (const r of hit) Object.assign(r, op.values)
      if (hit.length) mockWrites.push({ kind: 'update', row: { ...hit[0] } })
      return { data: hit.map((r) => ({ updated_at: r.updated_at })), error: null }
    }
    return { data: mockRows.filter(match), error: null }
  }
  const q: any = {
    select: () => q,
    eq: (c: string, v: unknown) => { filters.push([c, v]); return q },
    gte: (c: string, v: string) => { ranges.push([c, 'gte', v]); return q },
    lt: (c: string, v: string) => { ranges.push([c, 'lt', v]); return q },
    upsert: (row: Row, opts: { onConflict: string; ignoreDuplicates?: boolean }) => {
      // Only the INSERT … ON CONFLICT (org_id,user_id) DO NOTHING form is expected.
      if (opts.onConflict !== 'org_id,user_id' || opts.ignoreDuplicates !== true) throw new Error('expected ON CONFLICT DO NOTHING on org_id,user_id')
      op = { kind: 'insert', row }; return q
    },
    update: (values: Row) => { op = { kind: 'update', values }; return q },
    maybeSingle: async () => { const r = run(); return r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null } },
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
  }
  return q
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (t: string) => mockQuery(t) }) }))

import { GET, PUT } from '@/app/api/me/training-progress/route'

const ORG = 'org-1'
const OTHER_ORG = 'org-2'
const ME = '11111111-1111-4111-8111-111111111111'
const YOU = '22222222-2222-4222-8222-222222222222'

const put = (body: unknown, headers: Record<string, string> = {}) =>
  PUT(new Request('http://x/api/me/training-progress', { method: 'PUT', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }))

const VALID = { days: [2, 1], checks: { '1': [true, true, false], '10': [] }, quiz: { '1': true }, baseUpdatedAt: null }
const SAVED_AT = '2026-12-10T15:00:00.123Z'
const mine = () => mockRows.find((r) => r.org_id === ORG && r.user_id === ME)

let warn: jest.SpyInstance
beforeEach(() => {
  mockRequireAuthApi.mockReset()
  mockRequireAuthApi.mockResolvedValue({ profile: { id: ME, org_id: ORG, role: 'setter' } })
  mockRows = [
    { org_id: ORG, user_id: YOU, days: [1, 2, 3], checks: {}, quiz: { '1': true }, updated_at: '2026-12-01T00:00:00Z' },
    { org_id: OTHER_ORG, user_id: ME, days: [1, 2, 3, 4], checks: {}, quiz: {}, updated_at: '2026-12-02T00:00:00Z' },
  ]
  mockMissingTable = false
  mockWrites.length = 0
  mockBeforeWrite = null
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

describe('auth', () => {
  it('401 with no-store on GET and PUT when not signed in, and writes nothing', async () => {
    mockRequireAuthApi.mockRejectedValue(new Error('Unauthorized'))
    const g = await GET()
    expect(g.status).toBe(401)
    expect(g.headers.get('Cache-Control')).toBe('no-store')
    const p = await put(VALID)
    expect(p.status).toBe(401)
    expect(mockWrites).toHaveLength(0)
  })
})

describe('GET', () => {
  it('empty defaults when the caller has no row (other people and other companies are never read)', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ days: [], checks: {}, quiz: {}, userId: ME, updatedAt: null })
  })

  it("returns the caller's own row in their own company", async () => {
    // PostgREST's own timestamp format comes back as the one stable API format.
    mockRows.push({ org_id: ORG, user_id: ME, days: [3, 1], checks: { '1': [true, false] }, quiz: { '1': true }, updated_at: '2026-12-10T15:00:00.123+00:00' })
    expect(await (await GET()).json()).toEqual({ days: [1, 3], checks: { '1': [true, false] }, quiz: { '1': true }, userId: ME, updatedAt: SAVED_AT })
  })

  it('table not there yet → empty defaults + a server warning, never a crash', async () => {
    mockMissingTable = true
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ days: [], checks: {}, quiz: {}, userId: ME, updatedAt: null })
    expect(warn).toHaveBeenCalled()
  })
})

describe('PUT', () => {
  it("first save (null base) inserts the caller's own row; org and user come from the profile", async () => {
    const res = await put(VALID)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(mockWrites).toEqual([{ kind: 'insert', row: expect.objectContaining({ org_id: ORG, user_id: ME, days: [1, 2], checks: VALID.checks, quiz: VALID.quiz, updated_at: json.updatedAt }) }])
    // The returned stamp is what GET then answers, so the next PUT's base matches.
    expect((await (await GET()).json()).updatedAt).toBe(json.updatedAt)
  })

  it('success path: base matches → conditional update, new later stamp returned, chained saves keep working', async () => {
    mockRows.push({ org_id: ORG, user_id: ME, days: [1], checks: {}, quiz: {}, updated_at: '2026-12-10T15:00:00.123+00:00' })
    const first = await put({ ...VALID, baseUpdatedAt: SAVED_AT })
    expect(first.status).toBe(200)
    const a = (await first.json()).updatedAt
    expect(Date.parse(a)).toBeGreaterThan(Date.parse(SAVED_AT))
    expect(mine()).toMatchObject({ days: [1, 2], updated_at: a })
    const second = await put({ ...VALID, days: [1, 2, 3], baseUpdatedAt: a })
    expect(second.status).toBe(200)
    const b = (await second.json()).updatedAt
    expect(b).not.toBe(a)
    expect(mine()).toMatchObject({ days: [1, 2, 3], updated_at: b })
  })

  it('a row stamped with microseconds (hand edit) still matches the base the API showed for it', async () => {
    mockRows.push({ org_id: ORG, user_id: ME, days: [1], checks: {}, quiz: {}, updated_at: '2026-12-10T15:00:00.123456+00:00' })
    const shown = (await (await GET()).json()).updatedAt
    expect(shown).toBe(SAVED_AT)
    expect((await put({ ...VALID, baseUpdatedAt: shown })).status).toBe(200)
    // …but the next millisecond is a different version.
    mockRows = mockRows.filter((r) => r !== mine())
    mockRows.push({ org_id: ORG, user_id: ME, days: [1], checks: {}, quiz: {}, updated_at: '2026-12-10T15:00:00.124+00:00' })
    expect((await put({ ...VALID, baseUpdatedAt: SAVED_AT })).status).toBe(409)
  })

  it('the new stamp is always later than the base, even when the server clock is behind it', async () => {
    const future = '2099-01-01T00:00:00.000Z'
    mockRows.push({ org_id: ORG, user_id: ME, days: [], checks: {}, quiz: {}, updated_at: future })
    const json = await (await put({ ...VALID, baseUpdatedAt: future })).json()
    expect(json.updatedAt).toBe('2099-01-01T00:00:00.001Z')
  })

  it('409 stale when another device saved since: nothing written, current stamp returned', async () => {
    mockRows.push({ org_id: ORG, user_id: ME, days: [1, 2, 3, 4], checks: {}, quiz: {}, updated_at: '2026-12-11T09:00:00.000+00:00' })
    const res = await put({ ...VALID, baseUpdatedAt: SAVED_AT })
    expect(res.status).toBe(409)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'stale', updatedAt: '2026-12-11T09:00:00.000Z' })
    expect(mockWrites).toHaveLength(0)
    expect(mine()).toMatchObject({ days: [1, 2, 3, 4] })
  })

  it('409 when a row exists but the base is null, and when no row exists but a base is sent', async () => {
    mockRows.push({ org_id: ORG, user_id: ME, days: [5], checks: {}, quiz: {}, updated_at: SAVED_AT })
    const r1 = await put(VALID)
    expect(r1.status).toBe(409)
    expect(await r1.json()).toEqual({ error: 'stale', updatedAt: SAVED_AT })
    mockRows = mockRows.filter((r) => r !== mine())
    const r2 = await put({ ...VALID, baseUpdatedAt: SAVED_AT })
    expect(r2.status).toBe(409)
    expect(await r2.json()).toEqual({ error: 'stale', updatedAt: null })
    expect(mockWrites).toHaveLength(0)
  })

  it('null-base insert race: the other device inserts first → ON CONFLICT DO NOTHING writes 0 rows (409), its row stands', async () => {
    mockBeforeWrite = () => mockRows.push({ org_id: ORG, user_id: ME, days: [1, 2, 3], checks: {}, quiz: {}, updated_at: SAVED_AT })
    const res = await put(VALID)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'stale', updatedAt: SAVED_AT })
    expect(mockWrites).toHaveLength(0)
    expect(mine()).toMatchObject({ days: [1, 2, 3] })
  })

  it('update race: another save lands between read and write → the conditional update changes nothing (409)', async () => {
    mockRows.push({ org_id: ORG, user_id: ME, days: [1], checks: {}, quiz: {}, updated_at: SAVED_AT })
    mockBeforeWrite = () => Object.assign(mine()!, { days: [1, 2, 3, 4, 5], updated_at: '2026-12-11T00:00:00.000Z' })
    const res = await put({ ...VALID, baseUpdatedAt: SAVED_AT })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'stale', updatedAt: '2026-12-11T00:00:00.000Z' })
    expect(mine()).toMatchObject({ days: [1, 2, 3, 4, 5] })
  })

  it('unknown extra fields are ignored (no 400) and can never pick another row or company', async () => {
    const r1 = await put({ ...VALID, updatedAt: '2026-01-01T00:00:00Z', userId: YOU, user_id: YOU, org_id: OTHER_ORG, id: 'x', someday: 1 })
    expect(r1.status).toBe(200)
    const base = (await r1.json()).updatedAt
    const r2 = await put({ ...VALID, days: [1, 2, 3], baseUpdatedAt: base, user_id: YOU, org_id: OTHER_ORG })
    expect(r2.status).toBe(200)
    expect(mockWrites.map((w) => [w.kind, w.row.org_id, w.row.user_id])).toEqual([['insert', ORG, ME], ['update', ORG, ME]])
    for (const w of mockWrites) expect(Object.keys(w.row).sort()).toEqual(expect.not.arrayContaining(['id', 'someday', 'userId', 'updatedAt']))
    // Other people's and other companies' rows are untouched.
    expect(mockRows.find((r) => r.user_id === YOU)).toMatchObject({ days: [1, 2, 3], updated_at: '2026-12-01T00:00:00Z' })
    expect(mockRows.find((r) => r.org_id === OTHER_ORG)).toMatchObject({ days: [1, 2, 3, 4] })
  })

  it.each([
    ['not JSON', '{nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['missing days', { checks: {}, quiz: {} }],
    ['missing quiz', { days: [], checks: {}, baseUpdatedAt: null }],
    ['missing baseUpdatedAt', { days: [], checks: {}, quiz: {} }],
    ['baseUpdatedAt not a time', { ...VALID, baseUpdatedAt: 'yesterday' }],
    ['baseUpdatedAt a number', { ...VALID, baseUpdatedAt: 123 }],
    ['baseUpdatedAt at JS max date', { ...VALID, baseUpdatedAt: '+275760-09-13T00:00:00.000Z' }],
    ['baseUpdatedAt before 2000', { ...VALID, baseUpdatedAt: '1970-01-01T00:00:00.000Z' }],
    ['day 0', { ...VALID, days: [0] }],
    ['day 11', { ...VALID, days: [11] }],
    ['fractional day', { ...VALID, days: [1.5] }],
    ['string day', { ...VALID, days: ['1'] }],
    ['repeated day', { ...VALID, days: [1, 1] }],
    ['checks as array', { ...VALID, checks: [] }],
    ['checks key "0"', { ...VALID, checks: { '0': [true] } }],
    ['checks key "01"', { ...VALID, checks: { '01': [true] } }],
    ['checks key "11"', { ...VALID, checks: { '11': [true] } }],
    ['checks non-bool', { ...VALID, checks: { '1': [1] } }],
    ['checks 11 items', { ...VALID, checks: { '1': Array(11).fill(true) } }],
    ['checks not a list', { ...VALID, checks: { '1': true } }],
    ['quiz false', { ...VALID, quiz: { '1': false } }],
    ['quiz "true"', { ...VALID, quiz: { '1': 'true' } }],
    ['quiz key "abc"', { ...VALID, quiz: { abc: true } }],
  ])('400 on a bad shape: %s', async (_name, body) => {
    const res = await put(body)
    expect(res.status).toBe(400)
    expect(mockWrites).toHaveLength(0)
  })

  it('refuses a body over 8 KB, whether or not Content-Length says so', async () => {
    const big = JSON.stringify({ ...VALID, pad: 'x'.repeat(9000) })
    expect((await put(big)).status).toBe(413)
    expect((await put(VALID, { 'content-length': '9000' })).status).toBe(413)
    expect(mockWrites).toHaveLength(0)
    // A full real state is well under the cap.
    const full = { baseUpdatedAt: null, days: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], checks: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), Array(10).fill(false)])), quiz: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), true])) }
    expect((await put(full)).status).toBe(200)
  })

  it('table not there yet → 503, nothing written', async () => {
    mockMissingTable = true
    const res = await put(VALID)
    expect(res.status).toBe(503)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(mockWrites).toHaveLength(0)
  })
})
