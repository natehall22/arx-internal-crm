/** @jest-environment node */
// A builder's development pick-list and the server's spelling match see only THAT builder's developments.
import { applyKnownDevelopment } from '@/lib/properties-db'
import { listDevelopmentsForCustomer } from '@/lib/developments-db'

type Row = Record<string, unknown>

function fakeAdmin(tables: Record<string, Row[]>) {
  return {
    from: (table: string) => ({
      select: () => {
        const filters: Array<[string, unknown]> = []
        let nonNull: string | null = null
        const q: any = {
          eq: (c: string, v: unknown) => (filters.push([c, v]), q),
          not: (c: string) => ((nonNull = c), q),
          order: () => q,
          range: () => q,
          maybeSingle: async () => ({ data: pick()[0] ?? null, error: null }),
          then: (res: (v: unknown) => void) => res({ data: pick(), error: null }),
        }
        const pick = () => (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v) && (!nonNull || r[nonNull] != null))
        return q
      },
    }),
  } as never
}

const ORG = 'org-1'
const HORTON = 'c-horton'
const TESTER = 'c-tester'
const HOMEOWNER = 'c-home'
const props = (): Row[] => [
  { org_id: ORG, customer_id: HORTON, active: true, community: 'Legacy Oaks' },
  { org_id: ORG, customer_id: HORTON, active: true, community: 'Wesley Park' },
  { org_id: ORG, customer_id: TESTER, active: true, community: 'Cherry Oaks' },
  { org_id: ORG, customer_id: TESTER, active: true, community: 'Legacy Oaks' }, // same name, other builder
  { org_id: 'org-2', customer_id: 'x', active: true, community: 'Other Company Park' },
]
const customers = (): Row[] => [
  { org_id: ORG, id: HORTON, category: 'new_build' },
  { org_id: ORG, id: TESTER, category: 'new_build' },
  { org_id: ORG, id: HOMEOWNER, category: 'residential' },
]
const names = (l: Array<{ name: string }>) => l.map((d) => d.name)

describe('listDevelopmentsForCustomer', () => {
  it("a builder's list excludes another builder's development", async () => {
    const out = await listDevelopmentsForCustomer(fakeAdmin({ properties: props(), customers: customers() }), ORG, HORTON)
    expect(names(out)).toEqual(['Legacy Oaks', 'Wesley Park'])
  })

  it('the same name under two builders is one entry per builder, counted separately', async () => {
    const admin = fakeAdmin({ properties: props(), customers: customers() })
    const h = await listDevelopmentsForCustomer(admin, ORG, HORTON)
    const t = await listDevelopmentsForCustomer(admin, ORG, TESTER)
    expect(h.find((d) => d.name === 'Legacy Oaks')?.builders).toEqual([{ customerId: HORTON, lots: 1 }])
    expect(t.find((d) => d.name === 'Legacy Oaks')?.builders).toEqual([{ customerId: TESTER, lots: 1 }])
    expect(names(t)).toEqual(['Cherry Oaks', 'Legacy Oaks'])
  })

  it('never reads another company', async () => {
    const out = await listDevelopmentsForCustomer(fakeAdmin({ properties: props(), customers: customers() }), ORG, HOMEOWNER)
    expect(names(out)).not.toContain('Other Company Park')
  })

  it('a non-builder keeps the company-wide list', async () => {
    const out = await listDevelopmentsForCustomer(fakeAdmin({ properties: props(), customers: customers() }), ORG, HOMEOWNER)
    expect(names(out)).toEqual(['Cherry Oaks', 'Legacy Oaks', 'Wesley Park'])
  })

  it('an unreadable customer counts as a builder (narrow answer)', async () => {
    const out = await listDevelopmentsForCustomer(fakeAdmin({ properties: props(), customers: [] }), ORG, HORTON)
    expect(names(out)).toEqual(['Legacy Oaks', 'Wesley Park'])
  })
})

describe('server write naming another builder\'s development', () => {
  it("is not re-spelled to the other builder's name and links nothing of theirs", async () => {
    const admin = fakeAdmin({ properties: props(), customers: customers() })
    const values: Row = { community: 'cherry  oaks' }
    await applyKnownDevelopment(admin, ORG, HORTON, values)
    expect(values.community).toBe('cherry oaks') // a new development for Horton, not Tester's "Cherry Oaks"
  })

  it("matches the builder's own spelling", async () => {
    const values: Row = { community: ' legacy oaks ' }
    await applyKnownDevelopment(fakeAdmin({ properties: props(), customers: customers() }), ORG, HORTON, values)
    expect(values.community).toBe('Legacy Oaks')
  })
})
