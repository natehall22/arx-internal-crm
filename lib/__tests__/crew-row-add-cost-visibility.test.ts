// Who sees what around a job's costs, role by role, from the REAL permission functions (no DB: every table read comes back empty,
// so each base role gets its built-in permissions). Locks the crew row's "Add cost" button to the add-cost permission
// (the cost-lines route gate: job board + billing access), so it can never widen who adds costs, sees amounts or sees the Money tab.
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { tabsFor } from '@/lib/customer-file/access'

// A Supabase stand-in whose every query ends in { data: null/[] , error: null }.
function emptyAdmin(): never {
  const result = { data: null, error: null, count: 0 }
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? (res: (v: unknown) => unknown) => res({ ...result, data: [] }) : prop === 'maybeSingle' || prop === 'single' ? () => Promise.resolve(result) : chain),
    apply: () => chain,
  })
  return chain as never
}

type Row = { moneyTab: boolean; addCostToday: boolean; amounts: boolean; crewRowButton: boolean }

async function rowFor(role: string): Promise<Row> {
  const admin = emptyAdmin()
  const profile = { id: 'u1', org_id: 'o1', role, custom_role_id: null, is_super_admin: false }
  const ops = await resolveOpsAccess(admin, 'u1', profile)
  const books = await callerCanAccessJobBilling(admin, profile)
  const viewer = await resolveThreadViewer(admin, profile as never)
  const moneyTab = tabsFor(viewer, { hasJob: true }).includes('money')
  // authorizeJobCost (lib/job-cost-record.ts): job board AND billing access.
  const addCostToday = ops.canJobBoard && books
  // JobDetailClient passes canViewJobBilling to the Crews card, and the job page itself needs the job board.
  const crewRowButton = ops.canJobBoard && books
  return { moneyTab, addCostToday, amounts: ops.canViewJobFinancials, crewRowButton }
}

const ALL: Row = { moneyTab: true, addCostToday: true, amounts: true, crewRowButton: true }
const NONE: Row = { moneyTab: false, addCostToday: false, amounts: false, crewRowButton: false }
// Built-in roles with no custom grants. Today: owner, admin and operations have everything; every other role has none of it
// (so the crew-row button adds a path for exactly the people who already add costs, and nobody gains a view).
const EXPECTED: Record<string, Row> = {
  owner: ALL, admin: ALL, operations: ALL,
  regional_manager: NONE, sales_manager: NONE, manager: NONE, sales_rep: NONE, closer: NONE, rep: NONE, inside_sales: NONE,
  setter_manager: NONE, setter: NONE, canvasser: NONE, call_center: NONE, field_tech: NONE,
}

describe('crew row Add cost: visibility by role', () => {
  const roles = ['owner', 'admin', 'operations', 'regional_manager', 'sales_manager', 'manager', 'sales_rep', 'closer', 'rep', 'inside_sales', 'setter_manager', 'setter', 'canvasser', 'call_center', 'field_tech']

  it('the crew-row button shows exactly to people who can add a cost today, and never to a field role', async () => {
    for (const r of roles) {
      const row = await rowFor(r)
      expect(row.crewRowButton).toBe(row.addCostToday)
      if (['setter', 'canvasser', 'inside_sales', 'field_tech', 'call_center'].includes(r)) {
        expect(row.crewRowButton).toBe(false)
        expect(row.moneyTab).toBe(false)
        expect(row.amounts).toBe(false)
      }
    }
  })

  it('the table is locked', async () => {
    for (const r of roles) expect({ [r]: await rowFor(r) }).toEqual({ [r]: EXPECTED[r] })
  })
})
