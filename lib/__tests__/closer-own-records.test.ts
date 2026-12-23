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
import { collectionInScope, customerHiddenFrom, filterVisitsToScope, invoiceInScope, jobHiddenFrom, recordHiddenFrom, recordScopeOf, servicePlanInScope, visitInScope, workOrderInScope } from '@/lib/category-scope'
import { checkupHiddenFrom, loadCheckups } from '@/lib/checkups'
import { createWorkOrder, changeWorkOrderStatus, addWorkOrderComment } from '@/lib/work-orders-db'
import { loadDevelopmentBoard } from '@/lib/development-board-db'
import { isCloserScoped } from '@/lib/deal-scope'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { canOpenDeal } from '@/lib/threads/api'
import { canSeeProduction, isOwnRecordsOnly, seesCompanyRecords, type ThreadViewer } from '@/lib/threads/visibility'
import { ownSearchHits } from '@/lib/global-search'
import { findCustomer, findJob } from '@/lib/ai-connector/tools/search'
import { findCustomerDocument, loadCustomerDocuments } from '@/lib/customer-documents'
import { textLink, visibleTextIds } from '@/lib/closer-scope'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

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
    contracts: [{ id: 'k1', org_id: ORG, project_id: 'p1' }],
    job_change_orders: [{ id: 'co2', org_id: ORG, job_id: 'j2', project_id: 'p2' }],
    activities: [{ id: 'a2', org_id: ORG, opportunity_id: 'd2', project_id: null }],
    leads: [{ id: 'l9', org_id: ORG, closer_user_id: A }],
    documents: [
      { id: 'doc-own', org_id: ORG, customer_id: 'c1', job_id: null, deleted_at: null, linked_record_type: 'contract', linked_record_id: 'k1', document_role: 'signed_executed', category: 'contract', filename: 'a.pdf', storage_path: 's/a', created_at: '2026-12-01' },
      { id: 'doc-other', org_id: ORG, customer_id: 'c1', job_id: null, deleted_at: null, linked_record_type: 'change_order', linked_record_id: 'co2', document_role: 'signed_executed', category: 'contract', filename: 'b.pdf', storage_path: 's/b', created_at: '2026-12-02' },
      { id: 'doc-misc', org_id: ORG, customer_id: 'c1', job_id: null, deleted_at: null, linked_record_type: null, linked_record_id: null, document_role: null, category: 'misc', filename: 'c.pdf', storage_path: 's/c', created_at: '2026-12-03' },
      { id: 'doc-import', org_id: ORG, customer_id: 'c1', job_id: null, deleted_at: null, linked_record_type: null, linked_record_id: null, document_role: 'signed_executed', category: 'contract', import_source: 'docusign', filename: 'd.pdf', storage_path: 's/d', created_at: '2026-12-04' },
    ],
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

describe('things filed on the customer follow the work they belong to', () => {
  it('documents: own contract and untied file shown; another rep’s change order and an untied imported agreement hidden', async () => {
    const db = seed()
    const own = ownScopeOfViewer(closer)
    expect((await loadCustomerDocuments(db as never, ORG, 'c1', own)).map((d) => d.id).sort()).toEqual(['doc-misc', 'doc-own'])
    expect(await findCustomerDocument(db as never, ORG, 'c1', 'doc-other', own)).toBeNull()
    expect(await findCustomerDocument(db as never, ORG, 'c1', 'doc-import', own)).toBeNull()
    expect(await findCustomerDocument(db as never, ORG, 'c1', 'doc-own', own)).toEqual({ id: 'doc-own', storage_path: 's/a' })
    // The office: everything, unchanged.
    expect((await loadCustomerDocuments(db as never, ORG, 'c1', ownScopeOfViewer(office))).map((d) => d.id).sort()).toEqual(['doc-import', 'doc-misc', 'doc-other', 'doc-own'])
    expect((await loadCustomerDocuments(db as never, ORG, 'c1')).length).toBe(4)
  })
  it('the customer gate hands its scope to the readers', async () => {
    expect((await resolveCustomerAccess(seed() as never, closer, 'c1'))?.own).toEqual({ scoped: true, userId: A, orgId: ORG })
    expect((await resolveCustomerAccess(seed() as never, office, 'c1'))?.own?.scoped).toBe(false)
  })
  it('texts: on their own job or tied to nothing shown; on another rep’s job or deal hidden', async () => {
    const rows = [
      { id: 'own', link: textLink({ jobId: 'j1' }) },
      { id: 'other-job', link: textLink({ jobId: 'j2' }) },
      { id: 'other-deal', link: textLink(null, 'a2') },
      { id: 'visit', link: textLink({ visitId: 'v1' }) },
    ]
    expect(await visibleTextIds(seed() as never, ownScopeOfViewer(closer), rows)).toEqual(new Set(['own', 'visit']))
    expect((await visibleTextIds(seed() as never, ownScopeOfViewer(office), rows)).size).toBe(4)
    const broken = { from: () => { throw new Error('down') } }
    expect(await visibleTextIds(broken as never, ownScopeOfViewer(closer), rows)).toEqual(new Set(['visit']))
  })
})

describe('own deal = the database rule (assigned rep, lead closer)', () => {
  it('a deal assigned to them, or whose lead they close, makes the customer theirs', async () => {
    const db = createFakeDb({
      customers: [{ id: 'c5', org_id: ORG }, { id: 'c6', org_id: ORG }, { id: 'c7', org_id: ORG }],
      opportunities: [
        { id: 'd5', org_id: ORG, customer_id: 'c5', owner_user_id: B, setter_user_id: null, assigned_user_id: A, lead_id: null, status: 'open' },
        { id: 'd6', org_id: ORG, customer_id: 'c6', owner_user_id: B, setter_user_id: null, assigned_user_id: null, lead_id: 'l9', status: 'open' },
        { id: 'd7', org_id: ORG, customer_id: 'c7', owner_user_id: B, setter_user_id: null, assigned_user_id: null, lead_id: null, status: 'open' },
      ],
      leads: [{ id: 'l9', org_id: ORG, closer_user_id: A }],
    }).client
    expect(await closerCustomerIds(db as never, ownScopeOfViewer(closer))).toEqual(new Set(['c5', 'c6']))
    expect(await closerCustomerIds(db as never, ownScopeOfViewer(closer), ['c5', 'c6', 'c7'])).toEqual(new Set(['c5', 'c6']))
  })
})

describe('guard: the company-wide test is written once', () => {
  it('no raw "ownerLike || jobBoard / managerLike" outside lib/threads/visibility.ts (use seesCompanyRecords / seesCompanyJobBoard)', () => {
    const root = process.cwd()
    const bad: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(name) && !p.endsWith(join('lib', 'threads', 'visibility.ts'))) {
          const text = readFileSync(p, 'utf8')
          if (/ownerLike\s*\|\|\s*(?:[\w.]+\.)?(?:jobBoard|managerLike)\b|(?:jobBoard|managerLike)\s*\|\|\s*(?:[\w.]+\.)?ownerLike\b/.test(text)) bad.push(p.slice(root.length + 1))
        }
      }
    }
    for (const d of ['app', 'lib', 'components']) walk(join(root, d))
    expect(bad).toEqual([])
  })
  it('the guard pattern catches the expression it guards', () => {
    const re = /ownerLike\s*\|\|\s*(?:[\w.]+\.)?(?:jobBoard|managerLike)\b|(?:jobBoard|managerLike)\s*\|\|\s*(?:[\w.]+\.)?ownerLike\b/
    expect(re.test('viewer.ownerLike || viewer.managerLike || viewer.jobBoard')).toBe(true)
    expect(re.test('ctx.viewer.jobBoard || ctx.viewer.ownerLike')).toBe(true)
    expect(re.test('seesCompanyRecords(viewer)')).toBe(false)
  })
})

describe('id doors and lists on the screens: a grant never opens another rep’s record (2026-12-23)', () => {
  const boss = { id: 'boss', org_id: ORG, role: 'admin', is_super_admin: true, category_limit: null }
  const repOwner = { ...closerProfile, is_super_admin: true }
  function records() {
    const db = seed() as unknown as { from: (t: string) => { insert: (r: unknown) => Promise<unknown> } }
    const add = (t: string, rows: Array<Record<string, unknown>>) => db.from(t).insert(rows.map((r) => ({ org_id: ORG, ...r })))
    return Promise.all([
      add('work_orders', [
        { id: 'w-own-job', job_id: 'j1', customer_id: 'c1' }, { id: 'w-other-job', job_id: 'j2', customer_id: 'c1' },
        { id: 'v-own', job_id: null, customer_id: 'c1', service_plan_id: 'pl1' }, { id: 'v-other', job_id: null, customer_id: 'c2', service_plan_id: 'pl2' },
        { id: 'v-sold-by-b', job_id: null, customer_id: 'c1', service_plan_id: 'pl3' }, { id: 'v-mine-to-do', job_id: null, customer_id: 'c2', service_plan_id: 'pl2', assigned_user_id: A },
      ]),
      add('service_plans', [{ id: 'pl1', customer_id: 'c1', sold_by_user_id: null }, { id: 'pl2', customer_id: 'c2', sold_by_user_id: null }, { id: 'pl3', customer_id: 'c1', sold_by_user_id: B }]),
      add('job_invoices', [{ id: 'i1', job_id: 'j1', customer_id: 'c1' }, { id: 'i2', job_id: 'j2', customer_id: 'c1' }, { id: 'i3', job_id: null, customer_id: 'c2' }]),
      add('visit_collections', [{ id: 'k1', customer_id: 'c1' }, { id: 'k2', customer_id: 'c2' }]),
    ]).then(() => db as never)
  }
  it('visits, crews, plans, invoices and door collections by id', async () => {
    const db = await records()
    const hidden = async (fn: typeof visitInScope, ids: string[], who: typeof closerProfile = closerProfile) => Promise.all(ids.map((id) => recordHiddenFrom(db, who, id, fn)))
    expect(await hidden(visitInScope, ['v-own', 'v-other', 'v-sold-by-b', 'v-mine-to-do'])).toEqual([false, true, true, false])
    expect(await hidden(workOrderInScope, ['w-own-job', 'w-other-job', 'v-own', 'v-other'])).toEqual([false, true, false, true])
    expect(await hidden(servicePlanInScope, ['pl1', 'pl2', 'pl3'])).toEqual([false, true, true])
    expect(await hidden(invoiceInScope, ['i1', 'i2', 'i3'])).toEqual([false, true, true])
    expect(await hidden(collectionInScope, ['k1', 'k2'])).toEqual([false, true])
    expect([await customerHiddenFrom(db, closerProfile, 'c1'), await customerHiddenFrom(db, closerProfile, 'c2')]).toEqual([false, true])
    for (const who of [officeProfile, boss, repOwner]) expect(await hidden(visitInScope, ['v-own', 'v-other', 'v-sold-by-b'], who)).toEqual([false, false, false])
  })
  it('a closer who takes over a deal sees the plan the earlier rep sold on it, and its visits; the earlier rep’s other plans stay hidden', async () => {
    const db = (await records()) as unknown as { from: (t: string) => { insert: (r: unknown) => Promise<unknown> } }
    await db.from('quote_approvals').insert([{ id: 'qa1', org_id: ORG, opportunity_id: 'd1', job_id: null }, { id: 'qa2', org_id: ORG, opportunity_id: 'd2', job_id: null }])
    await db.from('service_plans').insert([{ id: 'pl-taken', org_id: ORG, customer_id: 'c1', sold_by_user_id: B, quote_approval_id: 'qa1' }, { id: 'pl-theirs', org_id: ORG, customer_id: 'c1', sold_by_user_id: B, quote_approval_id: 'qa2' }])
    await db.from('work_orders').insert([{ id: 'v-taken', org_id: ORG, job_id: null, customer_id: 'c1', service_plan_id: 'pl-taken' }, { id: 'v-theirs', org_id: ORG, job_id: null, customer_id: 'c1', service_plan_id: 'pl-theirs' }])
    expect(await Promise.all(['pl-taken', 'pl-theirs'].map((id) => recordHiddenFrom(db as never, closerProfile, id, servicePlanInScope)))).toEqual([false, true])
    expect(await Promise.all(['v-taken', 'v-theirs'].map((id) => recordHiddenFrom(db as never, closerProfile, id, visitInScope)))).toEqual([false, true])
  })
  it('office, admins and an owner who sells cost no extra query and see everything', async () => {
    const never = { from: () => { throw new Error('queried') } } as never
    for (const who of [officeProfile, boss, repOwner]) {
      expect(recordScopeOf(who).own).toBeUndefined()
      expect(await recordHiddenFrom(never, who, 'x', invoiceInScope)).toBe(false)
      const rows = [{ id: 'v', customer_id: 'c2' }]
      expect(await filterVisitsToScope(never, ORG, recordScopeOf(who), rows)).toEqual(rows)
    }
  })
  it('a read that fails hides (and the same door opens on a clean read)', async () => {
    const down = { from: () => { throw new Error('down') } } as never
    expect(await recordHiddenFrom(down, closerProfile, 'v-own', visitInScope)).toBe(true)
    expect(await recordHiddenFrom(await records(), closerProfile, 'v-own', visitInScope)).toBe(false)
  })
  it('Checkups: only on jobs they sold, plus the ones they are to do; the list and the id door agree', async () => {
    const db = (await records()) as unknown as { from: (t: string) => { insert: (r: unknown) => Promise<unknown> } }
    const row = (id: string, job: string, cust: string, over = {}) => ({ id, org_id: ORG, production_job_id: job, customer_id: cust, status: 'due', due_on: '2026-12-30', kind: 'inspection', month_offset: 12, assigned_user_id: 'boss', booked_user_id: null, ...over })
    await db.from('job_checkups').insert([row('k-own', 'j1', 'c1'), row('k-other-same-customer', 'j2', 'c1'), row('k-other', 'j3', 'c2'), row('k-to-do', 'j3', 'c2', { assigned_user_id: A })])
    const list = async (who: typeof closerProfile) => (await loadCheckups(db as never, ORG, { open: true, scope: recordScopeOf(who) })).map((c) => c.id).sort()
    expect(await list(closerProfile)).toEqual(['k-own', 'k-to-do'])
    expect(await list(officeProfile)).toHaveLength(4)
    const hidden = (who: typeof closerProfile) => Promise.all(['k-own', 'k-other-same-customer', 'k-other', 'k-to-do'].map((id) => checkupHiddenFrom(db as never, who, id)))
    expect(await hidden(closerProfile)).toEqual([false, true, true, false])
    expect(await hidden(officeProfile)).toEqual([false, false, false, false])
  })
  it('Work orders: read, status, comment and create only on their own work; the office is unchanged', async () => {
    const db = (await records()) as unknown as { from: (t: string) => { insert: (r: unknown) => Promise<unknown> } }
    const wo = (id: string, over: Record<string, unknown>) => ({ id, org_id: ORG, status: 'pending', trade: null, service_plan_id: null, job_id: null, project_id: null, customer_id: null, assigned_user_id: null, created_by: 'boss', ...over })
    await db.from('work_orders').insert([wo('o-proj', { project_id: 'p1', customer_id: 'c1' }), wo('o-their-proj', { project_id: 'p2', customer_id: 'c1' }), wo('o-cust', { customer_id: 'c1' }), wo('o-their-cust', { customer_id: 'c2' }), wo('o-made', { created_by: A }), wo('o-loose', {})])
    const ids = ['o-proj', 'o-their-proj', 'o-cust', 'o-their-cust', 'o-made', 'o-loose']
    const hidden = (who: typeof closerProfile) => Promise.all(ids.map((id) => recordHiddenFrom(db as never, who, id, workOrderInScope)))
    expect(await hidden(closerProfile)).toEqual([false, true, false, true, false, true])
    expect(await hidden(officeProfile)).toEqual(ids.map(() => false))
    const actor = (who: typeof closerProfile) => ({ userId: who.id, orgId: ORG, scope: recordScopeOf(who) })
    expect(await changeWorkOrderStatus(db as never, actor(closerProfile), 'o-their-proj', 'completed', 'pending')).toMatchObject({ ok: false, status: 404 })
    expect(await addWorkOrderComment(db as never, actor(closerProfile), 'o-their-cust', 'hi', false)).toMatchObject({ ok: false, status: 404 })
    expect(await changeWorkOrderStatus(db as never, actor(closerProfile), 'o-proj', 'completed', 'pending')).toMatchObject({ ok: true })
    const make = (who: typeof closerProfile, over: Record<string, unknown>) => createWorkOrder(db as never, actor(who), { title: 'Go back', ...over })
    expect(await make(closerProfile, { customer_id: 'c2' })).toMatchObject({ ok: false, status: 400 })
    expect(await make(closerProfile, { project_id: 'p2', customer_id: 'c1' })).toMatchObject({ ok: false, status: 400 })
    expect(await make(closerProfile, { project_id: 'p1', customer_id: 'c1' })).toMatchObject({ ok: true })
    expect(await make(officeProfile, { customer_id: 'c2' })).toMatchObject({ ok: true })
  })
  it('Developments: a closer gets their own builder’s lots, without a lot that carries another rep’s job; the office gets all', async () => {
    const db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      customers: [{ id: 'c1', org_id: ORG, name: 'My Builder' }, { id: 'c2', org_id: ORG, name: 'Their Builder' }],
      opportunities: [{ id: 'd1', org_id: ORG, customer_id: 'c1', owner_user_id: A, setter_user_id: null, status: 'won' }, { id: 'd2', org_id: ORG, customer_id: 'c1', owner_user_id: B, setter_user_id: null, status: 'won' }],
      projects: [{ id: 'p1', org_id: ORG, customer_id: 'c1', owner_user_id: A, opportunity_id: 'd1' }, { id: 'p2', org_id: ORG, customer_id: 'c1', owner_user_id: B, opportunity_id: 'd2' }],
      production_jobs: [{ id: 'j1', org_id: ORG, customer_id: 'c1', project_id: 'p1', salesperson_id: A, property_id: 'lot1', status: 'sold' }, { id: 'j2', org_id: ORG, customer_id: 'c1', project_id: 'p2', salesperson_id: B, property_id: 'lot2', status: 'sold' }],
      properties: ['lot1', 'lot2', 'lot3'].map((id, i) => ({ id, org_id: ORG, customer_id: 'c1', community: 'Oak Ridge', lot: String(i + 1), address_text: id, active: true })).concat([{ id: 'lot9', org_id: ORG, customer_id: 'c2', community: 'Oak Ridge', lot: '9', address_text: 'lot9', active: true }]),
      work_orders: [], service_plans: [], org_trades: [], sub_contractors: [], scheduled_appointments: [], leads: [], job_invoices: [], job_payments: [], development_agreements: [],
    }).client as never
    const lots = async (own?: ReturnType<typeof ownScopeOfProfile>) => {
      const b = await loadDevelopmentBoard(db, ORG, { development: 'Oak Ridge', own })
      return { ids: b.lots.map((l) => l.propertyId).sort(), total: b.total }
    }
    expect(await lots(ownScopeOfProfile(closerProfile))).toEqual({ ids: ['lot1', 'lot3'], total: 2 })
    expect(await lots(ownScopeOfProfile(officeProfile))).toEqual({ ids: ['lot1', 'lot2', 'lot3', 'lot9'], total: 4 })
    expect((await lots()).total).toBe(4)
  })
})
