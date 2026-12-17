/** @jest-environment node */
/** Cmd-K details leg: custom field values + property notes, with the page's visibility rules. */
import type { CustomFieldDefinition } from '@/lib/custom-fields'
import type { ThreadViewer } from '@/lib/threads/visibility'

const defsByOrg: Record<string, CustomFieldDefinition[]> = {}
const deniedCustomers = new Set<string>()
jest.mock('@/lib/custom-fields-db', () => ({
  loadCustomFieldDefinitions: async (_a: unknown, orgId: string) => ({ ready: true, definitions: defsByOrg[orgId] ?? [] }),
}))
jest.mock('@/lib/customer-file/customer-access', () => ({
  resolveCustomerAccess: async (_a: unknown, _v: unknown, id: string) => (deniedCustomers.has(id) ? null : { customerId: id, read: true }),
}))
jest.mock('@/lib/custom-fields-access', () => ({
  customFieldRecordAccess: async (_a: unknown, v: ThreadViewer) => ({ read: !(v.setterLike || v.pricingBarred) && (v.ownerLike || v.jobBoard), edit: false }),
}))

import { bestDetailMatch, detailOrFilter, matchFieldValue, searchRecordDetails, snippetAround } from '@/lib/global-search-details'
import { runSearch, type SearchGroup } from '@/lib/global-search'

const def = (o: Partial<CustomFieldDefinition> & Pick<CustomFieldDefinition, 'id' | 'label' | 'field_type'>): CustomFieldDefinition => ({
  entity: 'property',
  options: [],
  required: false,
  sort: 0,
  active: true,
  visible_to_field: false,
  ...o,
})

const ORG = 'org-p'
const OTHER = 'org-x'
const GATE = def({ id: 'd-gate', label: 'Gate code', field_type: 'text' })
const SPRINKLER = def({ id: 'd-spr', label: 'Sprinkler system', field_type: 'yes_no', visible_to_field: true })
const IRRIGATION = def({ id: 'd-irr', label: 'Irrigation', field_type: 'dropdown', options: ['None', 'Sprinkler zones', 'Drip beds only'] })
const OLD = def({ id: 'd-old', label: 'Old sprinkler brand', field_type: 'text', active: false })
const JOBF = def({ id: 'd-job', label: 'Sprinkler heads replaced', field_type: 'number', entity: 'job' })

type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const calls: Array<{ table: string; cols?: string; or?: string }> = []

/** In-memory PostgREST stand-in: eq / neq / in filter rows; or() is recorded only (it is a pre-filter, the code decides). */
function fakeAdmin() {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])]
      const call: { table: string; cols?: string; or?: string } = { table }
      calls.push(call)
      const b: Record<string, unknown> = {
        select(cols: string) {
          call.cols = cols
          return b
        },
        eq(c: string, v: unknown) {
          rows = rows.filter((r) => r[c] === v)
          return b
        },
        neq(c: string, v: unknown) {
          rows = rows.filter((r) => r[c] !== v)
          return b
        },
        in(c: string, vs: unknown[]) {
          rows = rows.filter((r) => vs.includes(r[c]))
          return b
        },
        or(f: string) {
          call.or = f
          return b
        },
        limit() {
          return b
        },
        then(res: (v: unknown) => unknown) {
          return Promise.resolve({ data: rows, error: null }).then(res)
        },
      }
      return b
    },
    rpc: async () => ({ data: [], error: null }),
  }
}

const viewer = (o: Partial<ThreadViewer> = {}): ThreadViewer => ({
  userId: 'u1',
  orgId: ORG,
  ownerLike: true,
  jobBoard: true,
  jobEdit: true,
  jobFinancials: true,
  managerLike: false,
  closerLike: false,
  setterLike: false,
  pricingBarred: false,
  ...o,
})
const setter = viewer({ ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, setterLike: true, pricingBarred: true, fieldRoleLike: true })
const ALL: SearchGroup[] = [{ kinds: ['customer', 'job'], owner: null }]

beforeEach(() => {
  calls.length = 0
  deniedCustomers.clear()
  defsByOrg[ORG] = [GATE, SPRINKLER, IRRIGATION, OLD, JOBF]
  defsByOrg[OTHER] = [def({ id: 'x-spr', label: 'Sprinkler', field_type: 'yes_no' })]
  tables.properties = [
    { id: 'p1', org_id: ORG, customer_id: 'c1', address_text: '1 Oak St', notes: null, access_notes: 'Side gate sticks, code on fridge', custom_fields: { 'd-gate': '4011', 'd-spr': true, 'd-irr': 'Sprinkler zones', 'd-old': 'Rainbird' } },
    { id: 'p2', org_id: ORG, customer_id: 'c2', address_text: '2 Elm St', notes: 'Back yard has sprinkler heads near the fence line', access_notes: null, custom_fields: { 'd-spr': false, 'd-irr': 'None' } },
    { id: 'p3', org_id: ORG, customer_id: 'c3', address_text: '3 Ash St', notes: null, access_notes: null, custom_fields: { 'd-irr': 'Drip beds only', 'd-old': 'sprinkler brand X' } },
    { id: 'px', org_id: OTHER, customer_id: 'cx', address_text: '9 Other Rd', notes: 'sprinkler', access_notes: 'gate 4011', custom_fields: { 'x-spr': true } },
  ]
  tables.customers = [
    { id: 'c1', org_id: ORG, name: 'Ann Oak', custom_fields: {} },
    { id: 'c2', org_id: ORG, name: 'Bo Elm', custom_fields: {} },
    { id: 'c3', org_id: ORG, name: 'Cy Ash', custom_fields: {} },
    { id: 'cx', org_id: OTHER, name: 'Other Co Customer', custom_fields: {} },
  ]
  tables.production_jobs = [
    { id: 'j1', org_id: ORG, job_number: '26-0001', address_text: '1 Oak St', status: 'scheduled', salesperson_id: 'u9', custom_fields: { 'd-job': 12 } },
    { id: 'j2', org_id: ORG, job_number: '26-0002', address_text: '2 Elm St', status: 'cancelled', salesperson_id: 'u9', custom_fields: { 'd-job': 12 } },
  ]
  tables.projects = [{ id: 'pr1', org_id: ORG, customer_id: 'c2', owner_user_id: 'rep1' }]
})

const run = (q: string, v = viewer(), groups = ALL, org = ORG) => searchRecordDetails(fakeAdmin() as never, org, q, groups, v)
const why = (hits: Array<{ id: string; matched?: string }>) => Object.fromEntries(hits.map((h) => [h.id, h.matched]))

describe('matching rules (pure)', () => {
  test('a Yes/No field matches on its LABEL only when it is Yes, never on the word "yes"', () => {
    expect(matchFieldValue(SPRINKLER, true, 'sprinkler')).toEqual({ why: 'Sprinkler system: Yes', score: 0.6 })
    expect(matchFieldValue(SPRINKLER, false, 'sprinkler')).toBeNull()
    expect(matchFieldValue(SPRINKLER, true, 'yes')).toBeNull()
  })
  test('dropdown / text match their value; a label match needs a real answer ("None" never matches)', () => {
    expect(matchFieldValue(IRRIGATION, 'Sprinkler zones', 'sprinkler')).toEqual({ why: 'Irrigation: Sprinkler zones', score: 0.85 })
    expect(matchFieldValue(IRRIGATION, 'Drip beds only', 'irrigation')?.why).toBe('Irrigation: Drip beds only')
    expect(matchFieldValue(IRRIGATION, 'None', 'irrigation')).toBeNull()
    expect(matchFieldValue(GATE, '4011', 'gate code')).toEqual({ why: 'Gate code: 4011', score: 0.6 })
    expect(matchFieldValue(GATE, '4011', '401')?.why).toBe('Gate code: 4011')
    expect(matchFieldValue(GATE, '', 'gate')).toBeNull()
  })
  test('numbers match raw or as shown; dates match the stored day or the shown day', () => {
    const n = def({ id: 'n', label: 'Zones', field_type: 'number' })
    expect(matchFieldValue(n, 1250, '1250')?.why).toBe('Zones: 1,250')
    expect(matchFieldValue(n, 1250, '1,250')?.why).toBe('Zones: 1,250')
    const d = def({ id: 'dt', label: 'Backflow test', field_type: 'date' })
    expect(matchFieldValue(d, '2026-05-01', '2026-05')?.why).toMatch(/^Backflow test: /)
  })
  test('a long value or note is cut to a window around the word', () => {
    const long = 'x'.repeat(100) + ' sprinkler valve box ' + 'y'.repeat(100)
    const s = snippetAround(long, 'sprinkler')
    expect(s.startsWith('…')).toBe(true)
    expect(s.endsWith('…')).toBe(true)
    expect(s).toContain('sprinkler valve')
    expect(s.length).toBeLessThanOrEqual(72)
  })
  test('only the fields handed in are looked at: a hidden value can never become the snippet', () => {
    const values = { 'd-gate': 'sprinkler 1234', 'd-spr': true }
    const m = bestDetailMatch(values, [SPRINKLER], 'sprinkler')
    expect(m?.why).toBe('Sprinkler system: Yes')
    expect(m?.why).not.toContain('1234')
    expect(bestDetailMatch(values, [], 'sprinkler')).toBeNull()
  })
  test('pre-filter: turned-off fields are never handed in by the caller; Yes/No only by label; dropdown only when a choice matches', () => {
    expect(detailOrFilter([SPRINKLER], 'zones')).toBeNull()
    expect(detailOrFilter([SPRINKLER], 'sprink')).toBe('custom_fields->>d-spr.eq.true')
    expect(detailOrFilter([IRRIGATION], 'drip')).toBe('custom_fields->>d-irr.ilike."*drip*"')
    expect(detailOrFilter([IRRIGATION], 'pool')).toBeNull()
    expect(detailOrFilter([], 'a,b"c', ['notes'])).toBe('notes.ilike."*a,b\\"c*"')
  })
})

describe('searchRecordDetails', () => {
  test('"sprinkler" finds properties by dropdown value, Yes/No label and notes, each saying why', async () => {
    const hits = await run('sprinkler')
    expect(why(hits)).toEqual({ c1: 'Irrigation: Sprinkler zones', c2: 'Property notes: Back yard has sprinkler heads near the fence line', j1: 'Sprinkler heads replaced: 12' })
    expect(hits.find((h) => h.id === 'c1')).toMatchObject({ kind: 'customer', title: 'Ann Oak', subtitle: '1 Oak St' })
  })
  test('a turned-off field is not searchable (c3 only has the word in a turned-off field)', async () => {
    const hits = await run('sprinkler')
    expect(hits.map((h) => h.id)).not.toContain('c3')
    for (const c of calls) expect(c.or ?? '').not.toContain('d-old')
  })
  test('gate codes and gate notes: found by the office', async () => {
    expect(why(await run('gate code'))).toEqual({ c1: 'Gate code: 4011' })
    expect(why(await run('fridge'))).toEqual({ c1: 'Gate / access notes: Side gate sticks, code on fridge' })
  })
  test('field roles: only visible_to_field fields, no job fields, no gate / access notes — not read, not matched, not shown', async () => {
    expect(await run('4011', setter)).toEqual([])
    expect(await run('fridge', setter)).toEqual([])
    const hits = await run('sprinkler', setter)
    expect(why(hits)).toEqual({ c1: 'Sprinkler system: Yes', c2: 'Property notes: Back yard has sprinkler heads near the fence line' })
    const propRead = calls.find((c) => c.table === 'properties')
    expect(propRead?.cols).not.toContain('access_notes')
    expect(propRead?.or).not.toContain('access_notes')
    expect(propRead?.or).not.toContain('d-gate')
    expect(propRead?.or).not.toContain('d-irr')
    expect(calls.some((c) => c.table === 'production_jobs')).toBe(false)
    expect(JSON.stringify(hits)).not.toMatch(/4011|Sprinkler zones|fridge/)
  })
  test('company-scoped: another company\'s matching rows and fields never come back', async () => {
    const hits = await run('sprinkler')
    expect(hits.map((h) => h.id)).not.toContain('cx')
    expect(JSON.stringify(hits)).not.toContain('Other')
    expect(await run('sprinkler', viewer({ orgId: OTHER }))).toEqual([])
  })
  test('a customer the viewer may not open is dropped (contact scope / category limit via resolveCustomerAccess)', async () => {
    deniedCustomers.add('c1')
    expect(Object.keys(why(await run('sprinkler')))).toEqual(['c2', 'j1'])
  })
  test('a rep-owned group keeps search_work\'s owner rule; a cancelled job never shows', async () => {
    const hits = await run('sprinkler', viewer(), [{ kinds: ['customer'], owner: 'rep1' }])
    expect(hits.map((h) => h.id)).toEqual(['c2'])
    expect((await run('sprinkler')).map((h) => h.id)).not.toContain('j2')
  })
  test('nothing for short queries or kinds the person cannot search', async () => {
    expect(await run('sp')).toEqual([])
    expect(await run('sprinkler', viewer(), [{ kinds: ['proposal'] as never, owner: null }])).toEqual([])
  })
})

describe('runSearch', () => {
  const searchAll: Array<{ kind: string; id: string; title: string; subtitle: string | null; score: number }> = [{ kind: 'customer', id: 'c9', title: 'Sprinkler Sam', subtitle: null, score: 0.9 }]
  const admin = () => {
    const a = fakeAdmin()
    return { ...a, rpc: jest.fn(async (fn: string) => (fn === 'search_all' ? { data: searchAll, error: null } : { data: [], error: null })) }
  }
  test('without a details viewer the results are exactly search_all\'s (ARX unchanged), and no table is read', async () => {
    const a = admin()
    const hits = await runSearch(a as never, ORG, 'sprinkler', ALL)
    expect(hits).toEqual([{ kind: 'customer', id: 'c9', title: 'Sprinkler Sam', subtitle: '', score: 0.9 }])
    expect(calls).toEqual([])
  })
  test('with one, detail hits are merged below the name match and say why', async () => {
    const hits = await runSearch(admin() as never, ORG, 'sprinkler', ALL, 20, undefined, undefined, viewer())
    expect(hits.map((h) => [h.id, h.matched])).toEqual([
      ['c9', undefined],
      ['c1', 'Irrigation: Sprinkler zones'],
      ['c2', 'Property notes: Back yard has sprinkler heads near the fence line'],
      ['j1', 'Sprinkler heads replaced: 12'],
    ])
  })
  test('a failing details read keeps the other results', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const a = { ...admin(), from: () => { throw new Error('boom') } }
    expect((await runSearch(a as never, ORG, 'sprinkler', ALL, 20, undefined, undefined, viewer())).map((h) => h.id)).toEqual(['c9'])
  })
})
