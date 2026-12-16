/** @jest-environment node */
/**
 * makeLotJobs (lib/lot-jobs-make.ts): the ONE lot-job maker. Permission (owners, admins, operations; crew leads, managers and field
 * roles refused), idempotency (a lot with a live job is skipped; a double tap never makes a second), the audit row, company scope.
 * Real code over the in-memory fake DB; only the permission read and the feature switch are stubbed.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let featureOn = true
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: jest.fn(async () => featureOn) }))
// Role → what resolveEffectivePermissionNames would answer (admin = full access; field roles get nothing).
const PERMS: Record<string, { fullAccess: boolean; permissionNames: Set<string> }> = {
  admin: { fullAccess: true, permissionNames: new Set() },
  owner: { fullAccess: true, permissionNames: new Set() },
  operations: { fullAccess: false, permissionNames: new Set(['jobs:view', 'jobs:edit']) },
  manager: { fullAccess: false, permissionNames: new Set(['jobs:view', 'jobs:edit']) },
  sales_manager: { fullAccess: false, permissionNames: new Set(['jobs:view', 'jobs:edit']) },
  field_tech: { fullAccess: false, permissionNames: new Set() }, // crew lead preset = field_tech base role
  setter: { fullAccess: false, permissionNames: new Set() },
}
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: jest.fn(async (_a: unknown, _u: string, p: { role: string }) => PERMS[p.role] ?? { fullAccess: false, permissionNames: new Set() }),
}))
jest.mock('@/lib/job-trades-db', () => ({
  addManualTrade: jest.fn(async (admin: { from: (t: string) => { insert: (r: unknown) => { select: () => { single: () => Promise<unknown> } } } }, orgId: string, jobId: string, slug: string) => {
    await admin.from('work_orders').insert({ org_id: orgId, job_id: jobId, trade: slug, status: 'pending' }).select().single()
    return { trade: {} }
  }),
}))

import { makeLotJobs, planLotJobs, readMakeLotJobsInput, NOT_ALLOWED } from '@/lib/lot-jobs-make'

const ORG = 'org-a'
const OTHER = 'org-b'
const trades = [
  { org_id: ORG, slug: 'grading', label: 'Final grade', sort: 10, active: true },
  { org_id: ORG, slug: 'sod', label: 'Sod and irrigation', sort: 20, active: true },
  { org_id: ORG, slug: 'old', label: 'Old', sort: 30, active: false },
]
const lot = (id: string, n: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, customer_id: 'b1', community: 'Oak Ridge', lot: n, address_text: `${n} Oak Ridge Dr`, lat: null, lng: null, active: true, ...over })

function setup(extra: Record<string, Array<Record<string, unknown>>> = {}, unique = false) {
  return createFakeDb(
    {
      org_trades: trades,
      properties: [lot('p1', '1'), lot('p2', '2'), lot('p3', '3'), lot('pine', '9', { community: 'Pine Hollow' }), lot('mine-b', '4', { org_id: OTHER }), lot('off', '5', { active: false })],
      production_jobs: [],
      ...extra,
    },
    unique ? { unique: { production_jobs: [{ name: 'production_jobs_one_live_lot_job', cols: ['lot_property_id'] }] } } : {}
  )
}
const actor = (role: string, over: Record<string, unknown> = {}) => ({ userId: 'u1', profile: { role, custom_role_id: null, is_super_admin: false, active: true, ...over } })
const input = (over: Record<string, unknown> = {}) => ({ customerId: 'b1', development: 'Oak Ridge', propertyIds: ['p1', 'p2'], trades: ['sod', 'grading'], ...over })

beforeEach(() => {
  featureOn = true
})

describe('permission (inside the function)', () => {
  it.each(['admin', 'owner', 'operations'])('%s may make lot jobs', async (role) => {
    const db = setup()
    const r = await makeLotJobs(db.client, ORG, actor(role), input())
    expect(r).toMatchObject({ ok: true })
    expect(r.ok && r.made).toHaveLength(2)
  })
  it('a super admin in another office role (the owner) may', async () => {
    const r = await makeLotJobs(setup().client, ORG, actor('sales_manager', { is_super_admin: true }), input())
    expect(r.ok).toBe(true)
  })
  it.each(['field_tech', 'setter', 'manager', 'sales_manager'])('%s is refused and nothing is written', async (role) => {
    const db = setup()
    const r = await makeLotJobs(db.client, ORG, actor(role), input())
    expect(r).toEqual({ ok: false, status: 403, error: NOT_ALLOWED })
    expect(db.writes).toEqual([])
  })
  it('a person limited to some work categories gets "not found"; property tools off refuses', async () => {
    const db = setup()
    expect(await makeLotJobs(db.client, ORG, actor('admin', { role: 'operations', category_limit: ['lawn'] }), input())).toMatchObject({ ok: false, status: 404 })
    featureOn = false
    expect(await makeLotJobs(db.client, ORG, actor('admin'), input())).toMatchObject({ ok: false, status: 403 })
    expect(db.writes).toEqual([])
  })
})

describe('what it makes', () => {
  it('one job per lot (no sale fields), a crew per work type in the company order, and an audit row per job', async () => {
    const db = setup()
    const r = await makeLotJobs(db.client, ORG, actor('operations'), input())
    if (!r.ok) throw new Error(r.error)
    expect(r.made.map((m) => m.lot)).toEqual(['Lot 1', 'Lot 2'])
    const jobs = db.tables.production_jobs
    expect(jobs).toHaveLength(2)
    for (const j of jobs) {
      expect(j).toMatchObject({ org_id: ORG, customer_id: 'b1', job_type: 'mixed', created_by: 'u1' })
      expect(j.lot_property_id).toBe(j.property_id)
      for (const k of ['sale_date', 'sale_amount', 'salesperson_id', 'commission_comp_base']) expect(j).not.toHaveProperty(k)
    }
    expect(db.tables.work_orders.filter((w) => w.job_id === jobs[0].id).map((w) => w.trade)).toEqual(['grading', 'sod'])
    const audit = db.tables.production_job_changes
    expect(audit).toHaveLength(2)
    expect(audit[0]).toMatchObject({ org_id: ORG, job_id: jobs[0].id, changed_by: 'u1', source: 'job_edit', note: 'Made from the Developments board' })
    expect((audit[0].changes as Array<{ new: string }>)[0].new).toBe('Oak Ridge · Lot 1 · Final grade, Sod and irrigation')
  })
  it('a work type the company does not use, or turned off, refuses the whole call', async () => {
    const db = setup()
    expect(await makeLotJobs(db.client, ORG, actor('admin'), input({ trades: ['old'] }))).toMatchObject({ ok: false, status: 400 })
    expect(await makeLotJobs(db.client, ORG, actor('admin'), input({ trades: ['grading', 'nope'] }))).toMatchObject({ ok: false, status: 400 })
    expect(db.writes).toEqual([])
  })
})

describe('idempotent', () => {
  it('a lot that already has a live job is skipped and reported; a cancelled job does not count', async () => {
    const db = setup({ production_jobs: [{ id: 'j-old', org_id: ORG, property_id: 'p1', status: 'sold', cancelled_at: null }, { id: 'j-x', org_id: ORG, property_id: 'p2', status: 'cancelled', cancelled_at: '2026-12-01T00:00:00Z' }] })
    const r = await makeLotJobs(db.client, ORG, actor('admin'), input())
    if (!r.ok) throw new Error(r.error)
    expect(r.skipped).toEqual([{ propertyId: 'p1', lot: 'Lot 1', reason: 'has_job' }])
    expect(r.made.map((m) => m.propertyId)).toEqual(['p2'])
  })
  it('running it twice (a retry) makes nothing the second time', async () => {
    const db = setup()
    await makeLotJobs(db.client, ORG, actor('admin'), input())
    const again = await makeLotJobs(db.client, ORG, actor('admin'), input())
    if (!again.ok) throw new Error(again.error)
    expect(again.made).toEqual([])
    expect(again.skipped.map((s) => s.reason)).toEqual(['has_job', 'has_job'])
    expect(db.tables.production_jobs).toHaveLength(2)
  })
  it('two taps at once: with the database key the loser gets "already has a job", never a second live job', async () => {
    const db = setup({}, true)
    const [a, b] = await Promise.all([makeLotJobs(db.client, ORG, actor('admin'), input({ propertyIds: ['p1'] })), makeLotJobs(db.client, ORG, actor('admin'), input({ propertyIds: ['p1'] }))])
    if (!a.ok || !b.ok) throw new Error('refused')
    expect(a.made.length + b.made.length).toBe(1)
    expect([...a.skipped, ...b.skipped].map((s) => s.reason)).toEqual(['has_job'])
    expect(db.tables.production_jobs.filter((j) => j.property_id === 'p1')).toHaveLength(1)
    // The loser's project is closed, never left live.
    expect(db.tables.projects.filter((p) => p.status === 'in_progress')).toHaveLength(1)
  })
  it('before the migration (no lot key column) it still makes the job, without the key', async () => {
    const db = setup()
    const realFrom = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db.client)
    let refused = 0
    ;(db.client as unknown as { from: unknown }).from = (t: string) => {
      const q = realFrom(t)
      if (t !== 'production_jobs') return q
      const insert = q.insert as (row: Record<string, unknown>) => unknown
      return { ...q, insert: (row: Record<string, unknown>) => ('lot_property_id' in row ? (refused++, { select: () => ({ single: async () => ({ data: null, error: { code: '42703', message: 'column "lot_property_id" of relation "production_jobs" does not exist' } }) }) }) : insert.call(q, row)) }
    }
    const r = await makeLotJobs(db.client, ORG, actor('admin'), input({ propertyIds: ['p1', 'p2', 'p3'] }))
    if (!r.ok) throw new Error(r.error)
    expect(r.made).toHaveLength(3)
    expect(refused).toBe(1) // found out once; the other lots of the call skip the keyed try
    for (const j of db.tables.production_jobs) expect(j).not.toHaveProperty('lot_property_id')
  })
  it('a failed existing-job lookup stops with nothing made', async () => {
    const db = setup()
    const realFrom = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db.client)
    ;(db.client as unknown as { from: unknown }).from = (t: string) => {
      const q = realFrom(t)
      if (t !== 'production_jobs') return q
      return { ...q, select: () => { const b: Record<string, unknown> = {}; for (const k of ['eq', 'in', 'is', 'neq']) b[k] = () => b; b.then = (res: (v: unknown) => void) => res({ data: null, error: { message: 'boom' } }); return b } }
    }
    const r = await makeLotJobs(db.client, ORG, actor('admin'), input())
    expect(r).toMatchObject({ ok: false, status: 500 })
    expect(db.writes).toEqual([])
  })
})

describe('company and builder scope', () => {
  it("another company's lot, another development's lot, another builder's lot and an inactive lot are 'not found', untouched", async () => {
    const db = setup({ properties: [lot('p1', '1'), lot('pine', '9', { community: 'Pine Hollow' }), lot('mine-b', '4', { org_id: OTHER }), lot('off', '5', { active: false }), lot('theirs', '6', { customer_id: 'b2' })] })
    const r = await makeLotJobs(db.client, ORG, actor('admin'), input({ propertyIds: ['p1', 'pine', 'mine-b', 'off', 'theirs'] }))
    if (!r.ok) throw new Error(r.error)
    expect(r.made.map((m) => m.propertyId)).toEqual(['p1'])
    expect(r.skipped).toEqual(['pine', 'mine-b', 'off', 'theirs'].map((id) => ({ propertyId: id, lot: null, reason: 'not_found' })))
    for (const w of db.writes) for (const row of w.rows) expect(row.org_id).toBe(ORG)
  })
  it('the plan (connector preview) runs the same gate and checks and writes nothing', async () => {
    const db = setup({ production_jobs: [{ id: 'j-old', org_id: ORG, property_id: 'p1', status: 'sold', cancelled_at: null }] })
    const plan = await planLotJobs(db.client, ORG, actor('operations'), input())
    expect(plan).toMatchObject({ ok: true, make: [{ propertyId: 'p2' }], skipped: [{ propertyId: 'p1', reason: 'has_job' }], trades: [{ slug: 'grading' }, { slug: 'sod' }] })
    expect(await planLotJobs(db.client, ORG, actor('field_tech'), input())).toMatchObject({ ok: false, status: 403 })
    expect(db.writes).toEqual([])
  })
})

describe('readMakeLotJobsInput', () => {
  it('needs a builder, development, lots (at most 50) and a work type; de-duplicates ids', () => {
    expect(readMakeLotJobsInput({ customerId: 'b1', development: ' Oak  Ridge ', propertyIds: ['p1', 'p1', 3], trades: ['sod'] })).toEqual({ ok: true, value: { customerId: 'b1', development: 'Oak Ridge', propertyIds: ['p1'], trades: ['sod'] } })
    expect(readMakeLotJobsInput({ customerId: 'b1', development: 'x', propertyIds: [], trades: ['sod'] }).ok).toBe(false)
    expect(readMakeLotJobsInput({ customerId: 'b1', development: 'x', propertyIds: ['p'], trades: [] }).ok).toBe(false)
    expect(readMakeLotJobsInput({ customerId: 'b1', development: 'x', propertyIds: Array.from({ length: 51 }, (_, i) => `p${i}`), trades: ['s'] }).ok).toBe(false)
  })
})
