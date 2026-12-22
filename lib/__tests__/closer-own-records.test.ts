/** @jest-environment node */
/**
 * Closers see only their own records (owner decision 2026-12-22): lib/closer-scope.ts is the one rule, asked by the customer gate
 * (resolveCustomerAccess), the job route gate (jobHiddenFrom), job lists (filterJobsForPerson), search and the AI connector.
 */
jest.mock('@/lib/global-search-server', () => ({
  searchGroupsForCaller: jest.fn(async () => [{ kinds: ['job', 'customer'], owner: null }]),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { closerCustomerIds, filterJobsForPerson, jobHiddenFromOwnScope, otherWorkLinesOn, ownJobIds, ownScopeOfProfile, ownScopeOfViewer, ownsJob } from '@/lib/closer-scope'
import { jobHiddenFrom } from '@/lib/category-scope'
import { isCloserScoped } from '@/lib/deal-scope'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { canOpenDeal } from '@/lib/threads/api'
import { canSeeProduction, isOwnRecordsOnly, seesCompanyRecords, type ThreadViewer } from '@/lib/threads/visibility'
import { ownSearchHits } from '@/lib/global-search'
import { findCustomer, findJob } from '@/lib/ai-connector/tools/search'

const ORG = 'o1'
const A = 'closer-a'
const B = 'closer-b'

function seed() {
  return createFakeDb({
    customers: [
      { id: 'c1', org_id: ORG, name: 'Mine Customer' },
      { id: 'c2', org_id: ORG, name: 'Other Customer' },
      { id: 'cx', org_id: 'o2', name: 'Other company' },
    ],
    opportunities: [
      { id: 'd1', org_id: ORG, customer_id: 'c1', owner_user_id: A, setter_user_id: null, status: 'won', project_type: 'roofing' },
      { id: 'd2', org_id: ORG, customer_id: 'c1', owner_user_id: B, setter_user_id: null, status: 'won', project_type: 'gutters' },
      { id: 'd3', org_id: ORG, customer_id: 'c2', owner_user_id: B, setter_user_id: null, status: 'won', project_type: 'roofing' },
      { id: 'd4', org_id: ORG, customer_id: 'c1', owner_user_id: B, setter_user_id: null, status: 'won', project_type: 'siding' },
      // Same people, another company: never counted.
      { id: 'dx', org_id: 'o2', customer_id: 'cx', owner_user_id: A, setter_user_id: null, status: 'won', project_type: 'roofing' },
    ],
    projects: [
      { id: 'p1', org_id: ORG, customer_id: 'c1', owner_user_id: A, opportunity_id: 'd1' },
      { id: 'p2', org_id: ORG, customer_id: 'c1', owner_user_id: B, opportunity_id: 'd2' },
      { id: 'p3', org_id: ORG, customer_id: 'c2', owner_user_id: B, opportunity_id: 'd3' },
    ],
    production_jobs: [
      { id: 'j1', org_id: ORG, customer_id: 'c1', project_id: 'p1', salesperson_id: A, job_type: 'roofing', status: 'sold', sale_amount: 18450 },
      { id: 'j2', org_id: ORG, customer_id: 'c1', project_id: 'p2', salesperson_id: B, job_type: 'gutters', status: 'completed', sale_amount: 2375 },
      { id: 'j3', org_id: ORG, customer_id: 'c2', project_id: 'p3', salesperson_id: B, job_type: 'roofing', status: 'scheduled', sale_amount: 9999 },
    ],
    scheduled_appointments: [],
  }).client as unknown as { from: (t: string) => unknown; rpc: (n: string, a: Record<string, unknown>) => unknown }
}

const viewer = (over: Partial<ThreadViewer>): ThreadViewer => ({
  userId: A, orgId: ORG, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false,
  closerLike: false, setterLike: false, pricingBarred: false, insideSales: false, ...over,
})
// A closer handed the job board (jobs:view): the grant must not widen what they see.
const closer = viewer({ closerLike: true, jobBoard: true })
const closerProfile = { id: A, org_id: ORG, role: 'sales_rep', is_super_admin: false, category_limit: null }
const office = viewer({ userId: 'ops', jobBoard: true, jobEdit: true, managerLike: true })
const officeProfile = { id: 'ops', org_id: ORG, role: 'operations', is_super_admin: false, category_limit: null }
const setter = viewer({ userId: 's1', setterLike: true, pricingBarred: true, fieldRoleLike: true, jobBoard: true })

describe('who is own-records-only', () => {
  it('closer roles, never owners / super admins; the viewer and profile answers agree', () => {
    expect(isOwnRecordsOnly(closer)).toBe(true)
    expect(isOwnRecordsOnly(viewer({ closerLike: true, ownerLike: true }))).toBe(false)
    expect(seesCompanyRecords(closer)).toBe(false)
    expect(seesCompanyRecords(office)).toBe(true)
    for (const role of ['rep', 'sales_rep', 'closer']) expect(isCloserScoped({ role })).toBe(true)
    for (const role of ['admin', 'owner', 'operations', 'sales_manager', 'setter', 'canvasser']) expect(isCloserScoped({ role })).toBe(false)
    expect(isCloserScoped({ role: 'sales_rep', is_super_admin: true })).toBe(false)
    expect(ownScopeOfProfile(closerProfile).scoped).toBe(ownScopeOfViewer(closer).scoped)
  })
  it('a job is theirs as salesperson, project owner or through their deal', () => {
    expect(ownsJob(A, { salesperson_id: A, project_owner_user_id: null, deal: null })).toBe(true)
    expect(ownsJob(A, { salesperson_id: null, project_owner_user_id: A, deal: null })).toBe(true)
    expect(ownsJob(A, { salesperson_id: null, project_owner_user_id: null, deal: { owner_user_id: null, setter_user_id: null, closer_user_ids: [A] } })).toBe(true)
    expect(ownsJob(A, { salesperson_id: B, project_owner_user_id: B, deal: { owner_user_id: B, setter_user_id: null } })).toBe(false)
    expect(ownsJob('', { salesperson_id: null, project_owner_user_id: null, deal: null })).toBe(false)
  })
})

describe('closer sees own customers only', () => {
  it('the list holds their customer and not another rep’s (nor another company’s)', async () => {
    const db = seed()
    expect(await closerCustomerIds(db as never, ownScopeOfViewer(closer))).toEqual(new Set(['c1']))
    expect(await closerCustomerIds(db as never, ownScopeOfViewer(closer), ['c1', 'c2', 'cx'])).toEqual(new Set(['c1']))
  })
  it('the customer gate: own customer readable, another rep’s customer not', async () => {
    const db = seed()
    expect((await resolveCustomerAccess(db as never, closer, 'c1'))?.read).toBe(true)
    expect((await resolveCustomerAccess(db as never, closer, 'c2'))?.read).toBe(false)
  })
  it('a failed read hides (fails closed) and a clean read through the same fake succeeds', async () => {
    const broken = { from: () => { throw new Error('down') } }
    expect(await closerCustomerIds(broken as never, ownScopeOfViewer(closer), ['c1'])).toEqual(new Set())
    expect(await ownJobIds(broken as never, ownScopeOfViewer(closer), ['j1'])).toEqual(new Set())
    expect(await ownJobIds(seed() as never, ownScopeOfViewer(closer), ['j1'])).toEqual(new Set(['j1']))
  })
})

describe('another rep’s work on the same customer is exists-only', () => {
  it('a label and "another rep": no amount, status, id or date', async () => {
    const lines = await otherWorkLinesOn(seed() as never, ownScopeOfViewer(closer), 'c1')
    expect(lines).toEqual(['Gutters job · another rep', 'Siding sale · another rep'])
    const text = lines.join(' ')
    for (const leak of ['2375', '2,375', 'completed', 'j2', 'd2', 'd4', B]) expect(text).not.toContain(leak)
  })
  it('the company’s word for a job is used', async () => {
    expect(await otherWorkLinesOn(seed() as never, ownScopeOfViewer(closer), 'c1', 'Project')).toContain('Gutters project · another rep')
  })
})

describe('direct id fetch of another rep’s job or deal is refused', () => {
  it('job route gate: own job open, other rep’s job "not found"', async () => {
    const db = seed()
    expect(await jobHiddenFrom(db as never, closerProfile as never, 'j1')).toBe(false)
    expect(await jobHiddenFrom(db as never, closerProfile as never, 'j2')).toBe(true)
    expect(await jobHiddenFrom(db as never, closerProfile as never, 'j3')).toBe(true)
    expect(await jobHiddenFromOwnScope(db as never, ownScopeOfViewer(closer), 'nope')).toBe(true)
  })
  it('deal: the job-board grant no longer opens another rep’s deal or its production', () => {
    const other = { owner_user_id: B, setter_user_id: null }
    expect(canOpenDeal(closer, other)).toBe(false)
    expect(canSeeProduction(closer, other)).toBe(false)
    expect(canOpenDeal(closer, { owner_user_id: A, setter_user_id: null })).toBe(true)
  })
  it('job lists keep only their own jobs', async () => {
    const rows = [{ id: 'j1', customer_id: 'c1' }, { id: 'j2', customer_id: 'c1' }, { id: 'j3', customer_id: 'c2' }]
    expect((await filterJobsForPerson(seed() as never, closerProfile, rows)).map((r) => r.id)).toEqual(['j1'])
  })
})

describe('office unchanged', () => {
  it('sees every customer, deal and job; no extra query, no exists-only lines', async () => {
    const db = seed()
    const spy = jest.spyOn(db, 'from')
    expect(await closerCustomerIds(db as never, ownScopeOfViewer(office))).toBeNull()
    expect(await otherWorkLinesOn(db as never, ownScopeOfViewer(office), 'c1')).toEqual([])
    expect(await jobHiddenFrom(db as never, officeProfile as never, 'j2')).toBe(false)
    const rows = [{ id: 'j1', customer_id: 'c1' }, { id: 'j2', customer_id: 'c1' }]
    expect(await filterJobsForPerson(db as never, officeProfile, rows)).toBe(rows)
    expect(spy).not.toHaveBeenCalled()
    expect(canOpenDeal(office, { owner_user_id: B, setter_user_id: null })).toBe(true)
    expect(canSeeProduction(office, { owner_user_id: B, setter_user_id: null })).toBe(true)
    expect((await resolveCustomerAccess(db as never, office, 'c2'))?.read).toBe(true)
  })
})

describe('field roles still denied', () => {
  it('no production or other reps’ deals, whatever grant', () => {
    expect(canSeeProduction(setter, { owner_user_id: 's1', setter_user_id: 's1' })).toBe(false)
    // The resolver strips every jobs: grant from a field role, so their job-board flag is false: other reps' deals stay closed.
    expect(canOpenDeal({ ...setter, jobBoard: false }, { owner_user_id: B, setter_user_id: null })).toBe(false)
    expect(isOwnRecordsOnly(setter)).toBe(false)
  })
})

describe('search and the AI connector respect it', () => {
  it('search hits: other rep’s job and customer dropped, deals left to search_all', async () => {
    const hits = [
      { kind: 'job' as const, id: 'j1', title: 'Job 1', subtitle: '', score: 1 },
      { kind: 'job' as const, id: 'j2', title: 'Job 2', subtitle: '', score: 1 },
      { kind: 'customer' as const, id: 'c2', title: 'Other', subtitle: '', score: 1 },
      { kind: 'opportunity' as const, id: 'd1', title: 'Deal', subtitle: '', score: 1 },
    ]
    expect((await ownSearchHits(seed() as never, ownScopeOfViewer(closer), hits)).map((h) => h.id)).toEqual(['j1', 'd1'])
  })
  it('find_job / find_customer return only the closer’s own records', async () => {
    const db = seed()
    db.rpc = async (name: string, args: Record<string, unknown>) => {
      if (name !== 'search_all') return { data: [], error: null }
      const kinds = args.p_kinds as string[]
      const rows = [
        { kind: 'job', id: 'j1', title: 'Job 1', subtitle: null, score: 0.9 },
        { kind: 'job', id: 'j2', title: 'Job 2', subtitle: null, score: 0.8 },
        { kind: 'customer', id: 'c1', title: 'Mine Customer', subtitle: null, score: 0.9 },
        { kind: 'customer', id: 'c2', title: 'Other Customer', subtitle: null, score: 0.8 },
      ]
      return { data: rows.filter((r) => kinds.includes(r.kind)), error: null }
    }
    const ctx = { admin: db as never, profile: closerProfile as never, userId: A, orgId: ORG }
    const jobs = await findJob.run(ctx, { query: 'job' } as never)
    expect(jobs.recordIds).toEqual(['j1'])
    const customers = await findCustomer.run(ctx, { query: 'customer' } as never)
    expect(customers.recordIds).toEqual(['c1'])
    // The same tools for the office: everything search_all found.
    const officeCtx = { ...ctx, profile: officeProfile as never, userId: 'ops' }
    expect((await findJob.run(officeCtx, { query: 'job' } as never)).recordIds).toEqual(['j1', 'j2'])
  })
})
