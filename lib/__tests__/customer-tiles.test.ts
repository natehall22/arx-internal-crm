import { customerTiles, customerViewFromParam, customerViewPath, CUSTOMERS_BOUGHT_PATH } from '@/lib/customer-tiles'

const rows = [
  { bought: true, recurring: true, created_at: '2026-12-02T10:00:00+00:00' },
  { bought: true, recurring: false, created_at: '2026-11-20T10:00:00.123456+00:00' },
  { bought: false, created_at: '2026-12-01T05:00:00Z' },
  { bought: false, created_at: null },
]
const base = { recurringOn: true, monthStartIso: '2026-12-01T05:00:00.000Z', owing: 2 as number | null | undefined, rowCap: null }
const byKey = (t: ReturnType<typeof customerTiles>) => Object.fromEntries(t.map((x) => [x.key, x.value]))

describe('customer tiles', () => {
  it('count the rows the list holds: customers who bought, on a plan, new since the month started (a missing date is not new)', () => {
    expect(byKey(customerTiles(rows, base))).toEqual({ customers: 2, plans: 1, owe: 2, new: 2 })
  })
  it('each tile that has a list behind it links to that list view', () => {
    const t = customerTiles(rows, base)
    expect(t.map((x) => x.href)).toEqual(['/customers?view=customers', '/customers?view=recurring', '/billing', undefined])
  })
  it('no plans tile without service plans; no money tile when the viewer may not see money; a failed read is a dash, never 0', () => {
    expect(customerTiles(rows, { ...base, recurringOn: false, owing: undefined }).map((x) => x.key)).toEqual(['customers', 'new'])
    expect(byKey(customerTiles(rows, { ...base, owing: null })).owe).toBeNull()
    expect(byKey(customerTiles(rows, { ...base, owing: 7, owingCapped: true })).owe).toBe('7+')
  })
  it('a list cut off at the row cap says N+ instead of quietly undercounting', () => {
    const many = Array.from({ length: 5 }, () => ({ bought: true, created_at: '2026-12-02T00:00:00Z' }))
    expect(byKey(customerTiles(many, { ...base, recurringOn: false, owing: undefined, rowCap: 5 }))).toEqual({ customers: '5+', new: '5+' })
  })
  it('only known view names open a list', () => {
    expect(customerViewFromParam('recurring')).toBe('sys:recurring')
    expect(customerViewFromParam('__proto__')).toBeUndefined()
    expect(customerViewFromParam('constructor')).toBeUndefined()
    expect(customerViewFromParam(undefined)).toBeUndefined()
  })
})

describe('customerViewPath: the one builder of Customers list addresses', () => {
  it('builds the bought-customers address, the same one the Customers tile opens, optionally on a search', () => {
    expect(CUSTOMERS_BOUGHT_PATH).toBe('/customers?view=customers')
    expect(customerTiles([], { recurringOn: false, monthStartIso: '2026-12-01T00:00:00Z', owing: undefined, rowCap: null })[0].href).toBe(CUSTOMERS_BOUGHT_PATH)
    expect(customerViewPath('customers', '  Ash Gaines ')).toBe('/customers?view=customers&q=Ash%20Gaines')
    expect(customerViewFromParam('customers')).toBe('sys:customers')
  })
})
