/**
 * @jest-environment node
 *
 * The Customers page reads: every customer of this company (past 1,000 and 3,000), and a failed read is said, never a 0.
 */
import CustomersPage from '@/app/customers/page'

const ORG = 'org-1'
let failing = ''
let asked: Array<{ table: string; org: unknown; from?: number }> = []
const all = Array.from({ length: 3500 }, (_, i) => ({ id: `c${i}`, name: `Person ${i}`, phone: null, email: null, address_text: null, created_at: '2026-01-01T00:00:00Z' }))

function query(table: string) {
  const seen: { table: string; org: unknown; from?: number } = { table, org: undefined }
  asked.push(seen)
  let range: [number, number] | null = null
  const chain: any = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        const data = table === 'customers' ? all.slice(...(range ? [range[0], range[1] + 1] as const : [0, 1000] as const)) : []
        const result = failing === table ? { data: null, error: { message: 'down' } } : { data, error: null }
        return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok)
      }
      return (...args: unknown[]) => {
        if (prop === 'eq' && args[0] === 'org_id') seen.org = args[1]
        if (prop === 'range') { range = [args[0] as number, args[1] as number]; seen.from = range[0] }
        return chain
      }
    },
  })
  return chain
}

jest.mock('@/lib/customer-file/redirects', () => ({ customerFileDefaultFor: () => true }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: async () => ({ rows: [], capped: false }) }))
jest.mock('@/lib/gopher/suggestions', () => ({ loadMySuggestion: async () => null }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u1', org_id: 'org-1', role: 'admin' }, authUser: { id: 'u1' } }) }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: query }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: query }) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => new Set() }))
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), canAccessCustomerRecordsFromPermissionNames: () => true, isRepLikeCustomerRecordRole: () => false }))
jest.mock('@/lib/service-plans-access', () => ({ resolveServicePlanAccess: async () => ({ feature: false, view: false }) }))
jest.mock('@/lib/categories-db', () => ({ loadCustomerCategories: async () => new Map(), loadOrgCategories: async () => [] }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ id: 'lawn', features: {} }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/needs-doing', () => ({ canSeeInvoiceMoney: async () => false }))
jest.mock('@/components/customers/CustomersPageClient', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/service-plans/NewCustomerPlan', () => ({ __esModule: true, default: () => null }))

async function props() {
  const page: any = await CustomersPage({ searchParams: {} })
  return page.props.children.props
}

beforeEach(() => { failing = ''; asked = [] })

test('every customer is read, a page of 1,000 at a time, each page company-only', async () => {
  const p = await props()
  expect(p.listFailed).toBe(false)
  expect(p.customers).toHaveLength(3500)
  expect(p.tiles.map((t: any) => String(t.value)).join()).not.toContain('+')
  const pages = asked.filter((a) => a.table === 'customers' && a.from !== undefined)
  expect(asked.filter((a) => ['customers', 'projects', 'opportunities'].includes(a.table)).every((a) => a.org === ORG)).toBe(true)
  expect(pages.length).toBeGreaterThan(0)
})

test.each(['customers', 'projects', 'opportunities'])('a failed %s read is said on screen', async (table) => {
  failing = table
  expect((await props()).listFailed).toBe(true)
})
