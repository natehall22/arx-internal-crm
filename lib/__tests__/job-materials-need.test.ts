/**
 * Owner decision (Nathan, 2026-11-30): for a company that is not roofing, whether a JOB has a materials step is decided by what
 * was SOLD (a line on a price book item ticked "Needs ordering") or by a purchase order that already exists - not a company-wide
 * switch and not a per-job button. Roofing keeps the step on every job, byte for byte; `materialOrdering` off = nowhere.
 */
import { evaluateJobHealth, type JobHealthInput } from '@/lib/data-health'
import { deriveNextStep } from '@/lib/job-catch-up'
import { jobMaterialsNeedDeps, loadFlaggedSoldLines, loadMaterialsNeed, enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import {
  deriveMaterialsState,
  jobHasMaterialsStep,
  jobNeedsMaterialsFromFacts,
  MATERIALS_NEED_ALWAYS,
  MATERIALS_NEED_OFF,
  type MaterialsPolicy,
} from '@/lib/job-materials-state'
import { purchaseOrderMaterialsTarget, syncMaterialsFromPurchaseOrders } from '@/lib/job-status-events'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
type Row = Record<string, unknown>

function setPolicy(p: MaterialsPolicy) {
  jobMaterialsNeedDeps.policy = async () => p
}
const realPolicy = jobMaterialsNeedDeps.policy
afterEach(() => {
  jobMaterialsNeedDeps.policy = realPolicy
})

/** A lawn company: a sod item (flagged), a mowing item (not), a mulch item with no flag value at all (null). */
function lawnSeed(over: Record<string, Row[]> = {}): Record<string, Row[]> {
  return {
    pricebook_items: [
      { id: 'sod', org_id: ORG, needs_ordering: true, cost_price: 4.5 },
      { id: 'mow', org_id: ORG, needs_ordering: false },
      { id: 'mulch', org_id: ORG, needs_ordering: null },
    ],
    proposals: [
      { id: 'p-sod', org_id: ORG, project_id: 'proj-sod', accepted_at: '2026-11-01' },
      { id: 'p-mow', org_id: ORG, project_id: 'proj-mow', accepted_at: '2026-11-01' },
    ],
    proposal_line_items: [
      { id: 'l1', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'sod', name: 'Sod install', quantity: 12, unit: 'pallet', sort_order: 1 },
      { id: 'l2', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'mow', name: 'Mowing', quantity: 1, unit: 'visit', sort_order: 2 },
      { id: 'l3', org_id: ORG, proposal_id: 'p-mow', pricebook_item_id: 'mow', name: 'Mowing', quantity: 1, unit: 'visit', sort_order: 1 },
      { id: 'l4', org_id: ORG, proposal_id: 'p-mow', pricebook_item_id: 'mulch', name: 'Mulch', quantity: 3, unit: 'yard', sort_order: 2 },
    ],
    supplier_orders: [],
    production_jobs: [
      { id: 'job-sod', org_id: ORG, project_id: 'proj-sod', materials_status: 'not_ordered' },
      { id: 'job-mow', org_id: ORG, project_id: 'proj-mow', materials_status: 'not_ordered' },
    ],
    ...over,
  }
}

const jobs = [
  { id: 'job-sod', project_id: 'proj-sod', materials_status: 'not_ordered' },
  { id: 'job-mow', project_id: 'proj-mow', materials_status: 'not_ordered' },
]

describe('the one rule', () => {
  it('a sold flagged line, a purchase order, or a recorded order each give the job a materials step; nothing else does', () => {
    expect(jobNeedsMaterialsFromFacts({ soldFlaggedLine: true, hasPurchaseOrder: false, storedStatus: 'not_ordered' })).toBe(true)
    expect(jobNeedsMaterialsFromFacts({ soldFlaggedLine: false, hasPurchaseOrder: true, storedStatus: null })).toBe(true)
    expect(jobNeedsMaterialsFromFacts({ soldFlaggedLine: false, hasPurchaseOrder: false, storedStatus: 'ordered' })).toBe(true)
    expect(jobNeedsMaterialsFromFacts({ soldFlaggedLine: false, hasPurchaseOrder: false, storedStatus: 'not_ordered' })).toBe(false)
    expect(jobNeedsMaterialsFromFacts({ soldFlaggedLine: false, hasPurchaseOrder: false, storedStatus: undefined })).toBe(false)
  })

  it('the company answer: off = nowhere, roofing = every job, per job = only the listed ones', () => {
    expect(jobHasMaterialsStep(MATERIALS_NEED_OFF, 'j')).toBe(false)
    expect(jobHasMaterialsStep(MATERIALS_NEED_ALWAYS, 'j')).toBe(true)
    expect(jobHasMaterialsStep({ policy: 'per_job', jobIds: new Set(['a']) }, 'a')).toBe(true)
    expect(jobHasMaterialsStep({ policy: 'per_job', jobIds: new Set(['a']) }, 'b')).toBe(false)
  })
})

describe('loadMaterialsNeed', () => {
  it('lawn job with a sod line needs materials; a mowing-only job does not (and a null flag is not a flag)', async () => {
    setPolicy('per_job')
    const db = createFakeDb(lawnSeed())
    const need = await loadMaterialsNeed(db.client as never, ORG, jobs)
    expect(need.policy).toBe('per_job')
    expect(jobHasMaterialsStep(need, 'job-sod')).toBe(true)
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(false)
  })

  it('a job sold before any item is flagged needs nothing and nobody is asked', async () => {
    setPolicy('per_job')
    const seed = lawnSeed({ pricebook_items: [{ id: 'sod', org_id: ORG }, { id: 'mow', org_id: ORG }] })
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, jobs)
    expect(need.jobIds.size).toBe(0)
  })

  it('an existing purchase order gives the step; a cancelled one does not; a roofing-kind order is not a general PO', async () => {
    setPolicy('per_job')
    const seed = lawnSeed({
      supplier_orders: [
        { id: 'po1', org_id: ORG, job_id: 'job-mow', kind: 'general', status: 'draft' },
        { id: 'po2', org_id: ORG, job_id: 'job-sod', kind: 'general', status: 'cancelled' },
        { id: 'po3', org_id: ORG, job_id: 'job-sod', kind: 'materials', status: 'sent' },
      ],
    })
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, [jobs[0], jobs[1]].map((j) => (j.id === 'job-sod' ? { ...j, project_id: 'proj-none' } : j)))
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(true) // PO on the job
    expect(jobHasMaterialsStep(need, 'job-sod')).toBe(false) // only a cancelled general PO + a materials-kind order
  })

  it('a job already marked ordered keeps its step (nothing is hidden from a job that has one)', async () => {
    setPolicy('per_job')
    const need = await loadMaterialsNeed(createFakeDb(lawnSeed()).client as never, ORG, [{ id: 'job-mow', project_id: 'proj-mow', materials_status: 'ordered' }])
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(true)
  })

  it('the explicit proposal link wins over the project fallback; the fallback takes the latest accepted proposal', async () => {
    setPolicy('per_job')
    const seed = lawnSeed({
      proposals: [
        { id: 'p-old', org_id: ORG, project_id: 'proj-x', accepted_at: '2026-10-01' },
        { id: 'p-sod', org_id: ORG, project_id: 'proj-sod', accepted_at: '2026-11-01' },
        { id: 'p-new', org_id: ORG, project_id: 'proj-x', accepted_at: '2026-11-20' },
      ],
      proposal_line_items: [
        { id: 'a', org_id: ORG, proposal_id: 'p-old', pricebook_item_id: 'sod', name: 'Sod', quantity: 1 },
        { id: 'b', org_id: ORG, proposal_id: 'p-new', pricebook_item_id: 'mow', name: 'Mow', quantity: 1 },
        { id: 'c', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'sod', name: 'Sod', quantity: 1 },
      ],
    })
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, [
      { id: 'j-latest', project_id: 'proj-x' }, // latest accepted (p-new) has only mowing
      { id: 'j-linked', project_id: 'proj-x', linked_proposal_id: 'p-sod' }, // explicit link
    ])
    expect(jobHasMaterialsStep(need, 'j-latest')).toBe(false)
    expect(jobHasMaterialsStep(need, 'j-linked')).toBe(true)
  })

  it('a lot work line on a flagged item makes the lot job need materials (removed lines and unflagged items do not); the suggestion includes it', async () => {
    setPolicy('per_job')
    const seed = lawnSeed({
      lot_work_lines: [
        { id: 'w1', org_id: ORG, job_id: 'job-mow', item_id: 'sod', description: 'Sod, lot 4', qty: 5, unit: 'pallet', removed_at: null },
        { id: 'w2', org_id: ORG, job_id: 'job-lot2', item_id: 'sod', description: 'Sod, lot 5', qty: 2, unit: 'pallet', removed_at: '2026-11-02' },
        { id: 'w3', org_id: ORG, job_id: 'job-lot3', item_id: 'mow', description: 'Mow lot 6', qty: 1, unit: 'visit', removed_at: null },
      ],
      production_jobs: [
        { id: 'job-mow', org_id: ORG, project_id: 'proj-mow', materials_status: 'not_ordered' },
        { id: 'job-lot2', org_id: ORG, project_id: null, materials_status: 'not_ordered' },
        { id: 'job-lot3', org_id: ORG, project_id: null, materials_status: 'not_ordered' },
      ],
    })
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, [{ id: 'job-mow', project_id: 'proj-mow' }, { id: 'job-lot2' }, { id: 'job-lot3' }])
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(true)
    expect(jobHasMaterialsStep(need, 'job-lot2')).toBe(false)
    expect(jobHasMaterialsStep(need, 'job-lot3')).toBe(false)
    const lines = await loadFlaggedSoldLines(createFakeDb(seed).client as never, ORG, 'job-mow', { withCost: false })
    expect(lines.map((l) => l.description)).toEqual(['Sod, lot 4'])
  })

  it('the price book column missing (migration not applied) = nothing flagged, no error', async () => {
    setPolicy('per_job')
    const db = createFakeDb(lawnSeed())
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client) as (t: string) => unknown
    const client = {
      from: (t: string) => {
        const q = (real as (t: string) => unknown)(t) as { select: (c?: string, o?: unknown) => unknown }
        if (t !== 'pricebook_items') return q
        return { ...q, select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { code: '42703', message: 'column pricebook_items.needs_ordering does not exist' } }) }) }) }
      },
    }
    const need = await loadMaterialsNeed(client as never, ORG, jobs)
    expect(need.jobIds.size).toBe(0)
  })

  it('roofing / off read nothing per job: no company-table query at all', async () => {
    for (const p of ['always', 'off'] as const) {
      setPolicy(p)
      const seen: string[] = []
      const db = createFakeDb(lawnSeed(), { onSelect: (t) => seen.push(t) })
      const need = await loadMaterialsNeed(db.client as never, ORG, jobs)
      expect(need.policy).toBe(p)
      expect(seen).toEqual([])
      const rows: Array<Record<string, unknown> & { id: string }> = jobs.map((j) => ({ ...j }))
      await enrichJobsWithMaterialsNeed(db.client as never, ORG, rows)
      expect(rows.every((r) => !('needs_materials' in r))).toBe(true) // roofing rows carry nothing new: byte-identical
    }
  })

  it('a failed read of what was sold NEVER turns the step on for every job: the legs that were read still count; an unreadable company keeps only stored facts (never every job)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    // (a) the company itself cannot be read at all: only jobs whose stored status is past not-ordered keep the step (no flood)
    jobMaterialsNeedDeps.policy = async () => {
      throw new Error('boom')
    }
    const a = await loadMaterialsNeed(createFakeDb(lawnSeed()).client as never, ORG, jobs)
    expect(a.policy).toBe('per_job')
    for (const j of jobs) expect(jobHasMaterialsStep(a, j.id)).toBe(typeof j.materials_status === 'string' && j.materials_status !== 'not_ordered')
    // (b) the quote-line read fails: the purchase-order leg and the stored status still count, nothing is added for the rest
    setPolicy('per_job')
    const db = createFakeDb(lawnSeed({ supplier_orders: [{ id: 'po1', org_id: ORG, job_id: 'job-mow', kind: 'general', status: 'sent' }] }))
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client) as (t: string) => unknown
    const client = { from: (t: string) => (t === 'proposal_line_items' ? { select: () => ({ in: () => ({ in: () => ({ order: () => ({ range: async () => ({ data: null, error: { message: 'boom' } }) }) }) }) }) } : real(t)) }
    const b = await loadMaterialsNeed(client as never, ORG, jobs)
    spy.mockRestore()
    expect(jobHasMaterialsStep(b, 'job-mow')).toBe(true) // its PO
    expect(jobHasMaterialsStep(b, 'job-sod')).toBe(false) // sold line unknown: not added
  })

  it('nothing flagged: no line, lot or proposal read at all', async () => {
    setPolicy('per_job')
    const seen: string[] = []
    const seed = lawnSeed()
    seed.pricebook_items = seed.pricebook_items.map((r) => ({ ...r, needs_ordering: false }))
    await loadMaterialsNeed(createFakeDb(seed, { onSelect: (t) => seen.push(t) }).client as never, ORG, jobs)
    expect(seen).not.toContain('proposal_line_items')
    expect(seen).not.toContain('lot_work_lines')
    expect(seen).not.toContain('proposals')
  })

  it('a purchase order to a sub (labor) does not make a job need materials or mark it ordered; supplier and both do', async () => {
    setPolicy('per_job')
    const vendors = [
      { id: 'v-sub', org_id: ORG, vendor_type: 'sub' },
      { id: 'v-sup', org_id: ORG, vendor_type: 'supplier' },
      { id: 'v-both', org_id: ORG, vendor_type: 'both' },
    ]
    const seed = lawnSeed({
      vendors,
      supplier_orders: [
        { id: 'p1', org_id: ORG, job_id: 'job-mow', kind: 'general', status: 'sent', vendor_id: 'v-sub' },
        { id: 'p2', org_id: ORG, job_id: 'job-x', kind: 'general', status: 'sent', vendor_id: 'v-sup' },
        { id: 'p3', org_id: ORG, job_id: 'job-y', kind: 'general', status: 'sent', vendor_id: 'v-both' },
      ],
    })
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, [{ id: 'job-mow', project_id: 'proj-mow', materials_status: 'not_ordered' }, { id: 'job-x', materials_status: 'not_ordered' }, { id: 'job-y', materials_status: 'not_ordered' }])
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(false)
    expect(jobHasMaterialsStep(need, 'job-x')).toBe(true)
    expect(jobHasMaterialsStep(need, 'job-y')).toBe(true)
    // and it never marks the job ordered
    const db = createFakeDb({ vendors, production_jobs: [{ id: 'job-s', org_id: ORG, status: 'sold', materials_status: 'not_ordered' }], supplier_orders: [{ id: 'p', org_id: ORG, job_id: 'job-s', kind: 'general', status: 'sent', vendor_id: 'v-sub' }] })
    expect((await syncMaterialsFromPurchaseOrders(db.client as never, ORG, 'job-s')).changed).toBe(false)
    expect(db.tables.production_jobs[0].materials_status).toBe('not_ordered')
  })

  it('400 flagged items: no .in() list longer than 200 (the id chunk) is sent, and the result is still right', async () => {
    setPolicy('per_job')
    const items = Array.from({ length: 400 }, (_, i) => ({ id: `it-${i}`, org_id: ORG, needs_ordering: true }))
    const seed = lawnSeed({
      pricebook_items: [...items, { id: 'mow', org_id: ORG, needs_ordering: false }],
      proposal_line_items: [
        { id: 'a', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'it-399', name: 'Sod', quantity: 1 },
        { id: 'b', org_id: ORG, proposal_id: 'p-mow', pricebook_item_id: 'mow', name: 'Mow', quantity: 1 },
      ],
    })
    const db = createFakeDb(seed)
    const longest = { n: 0 }
    const real = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db.client)
    const wrap = (q: unknown): unknown => new Proxy(q as object, { get: (t, k) => { const v = (t as Record<string | symbol, unknown>)[k]; if (typeof v !== 'function') return v; return (...args: unknown[]) => { if (k === 'in' && Array.isArray(args[1])) longest.n = Math.max(longest.n, (args[1] as unknown[]).length); return wrap(v.apply(t, args)) } } })
    const client = { from: (t: string) => wrap(real(t)) }
    const need = await loadMaterialsNeed(client as never, ORG, jobs)
    expect(longest.n).toBeLessThanOrEqual(200)
    expect(jobHasMaterialsStep(need, 'job-sod')).toBe(true)
    expect(jobHasMaterialsStep(need, 'job-mow')).toBe(false)
  })

  it('an unticked optional quote line was not sold', async () => {
    setPolicy('per_job')
    const seed = lawnSeed()
    seed.proposal_line_items = [{ id: 'o1', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'sod', name: 'Sod', quantity: 1, is_optional: true, optional_default_on: false }]
    const need = await loadMaterialsNeed(createFakeDb(seed).client as never, ORG, jobs)
    expect(jobHasMaterialsStep(need, 'job-sod')).toBe(false)
  })

  it('a long job list is read past the 1000-row cut (every row of a chunk, not the first 1000)', async () => {
    setPolicy('per_job')
    const manyJobs = Array.from({ length: 150 }, (_, i) => ({ id: `lot-${i}`, project_id: null, materials_status: 'not_ordered' }))
    const lines = Array.from({ length: 1500 }, (_, i) => ({ id: `w${i}`, org_id: ORG, job_id: `lot-${i % 150}`, item_id: 'sod', removed_at: null, description: 'Sod', qty: 1, unit: 'pallet' }))
    const need = await loadMaterialsNeed(createFakeDb(lawnSeed({ lot_work_lines: lines })).client as never, ORG, manyJobs)
    expect(manyJobs.every((j) => jobHasMaterialsStep(need, j.id))).toBe(true)
  })

  it('the starter reports for non-roofing companies do not include the materials-ordered report', () => {
    const { INDUSTRY_PROFILES } = require('@/lib/industry-profiles')
    for (const id of Object.keys(INDUSTRY_PROFILES).filter((k) => k !== 'roofing')) {
      const list = INDUSTRY_PROFILES[id].starterReports as string[] | null
      expect(list ?? []).not.toContain('materials-status')
    }
  })

  it('the board gets needs_materials on each row, from a fixed number of reads whatever the job count', async () => {
    setPolicy('per_job')
    const count = async (n: number) => {
      const seen: string[] = []
      const rows = Array.from({ length: n }, (_, i) => ({ id: `job-${i}`, project_id: i % 2 ? 'proj-sod' : 'proj-mow', materials_status: 'not_ordered' } as Record<string, unknown> & { id: string }))
      await enrichJobsWithMaterialsNeed(createFakeDb(lawnSeed(), { onSelect: (t) => seen.push(t) }).client as never, ORG, rows)
      return { seen, rows }
    }
    const small = await count(2)
    const big = await count(40)
    expect(big.seen.length).toBe(small.seen.length)
    expect(big.rows[1].needs_materials).toBe(true)
    expect(big.rows[0].needs_materials).toBe(false)
  })
})

describe('what a no-step job shows (and what a step job still shows)', () => {
  const job = { id: 'j', status: 'scheduled', scheduled_date: '2026-12-02', materials_status: 'not_ordered', sale_amount: 1000 } as unknown as JobHealthInput['job']
  const base = (over: Partial<JobHealthInput>): JobHealthInput => ({ job, contractTotal: 1000, changeOrderDelta: 0, commissionableChangeOrderDelta: 0, paidCents: 0, costLineCount: 0, deal: null, trades: [], todayYmd: '2026-12-01', ...over })

  it('Needs-you: no "materials aren\'t marked ordered" row for a job without the step; a job with it (and every roofing job) still gets one', () => {
    const codes = (over: Partial<JobHealthInput>) => evaluateJobHealth(base(over)).map((p) => p.code)
    expect(codes({ materialsStep: false })).not.toContain('materials_not_ordered')
    expect(codes({ materialsStep: true })).toContain('materials_not_ordered')
    expect(codes({})).toContain('materials_not_ordered') // roofing / left out: unchanged
  })

  it('catch-up next step: no "Order materials" without the step', () => {
    const f = (materialsStep: boolean | undefined) =>
      deriveNextStep({ job: { id: 'j', status: 'sold', materials_status: 'not_ordered' } as never, trades: [], materials: deriveMaterialsState({ stored: 'not_ordered' }), payment: null, problems: [], materialsStep } as never, '2026-12-01').text
    expect(f(true)).toBe('Order materials')
    expect(f(undefined)).toBe('Order materials')
    expect(f(false)).not.toBe('Order materials')
  })
})

describe('a purchase order is the order', () => {
  it('sent / confirmed / received count; drafts and cancelled orders do not', () => {
    const t = (orders: Array<{ status: string; received_at?: string | null }>, stored: string | null = 'not_ordered') =>
      purchaseOrderMaterialsTarget(orders.map((o) => ({ status: o.status, received_at: o.received_at ?? null })), stored)
    expect(t([{ status: 'draft' }])).toBeNull()
    expect(t([{ status: 'cancelled' }])).toBeNull()
    expect(t([{ status: 'sent' }])).toBe('ordered')
    expect(t([{ status: 'acknowledged' }])).toBe('ordered')
    expect(t([{ status: 'sent' }, { status: 'draft' }])).toBe('ordered') // a draft beside a sent order does not block
    expect(t([{ status: 'received', received_at: 'x' }])).toBe('received')
    expect(t([{ status: 'received', received_at: 'x' }, { status: 'sent' }])).toBe('ordered')
    expect(t([{ status: 'sent' }], 'ordered')).toBeNull() // already right
    expect(t([{ status: 'sent' }], 'received')).toBe('ordered') // a later order reopens it
    expect(t([{ status: 'sent' }], 'partial')).toBeNull() // never writes or fights "partial"
  })

  it('lawn job: PO sent -> the job is ordered (moves to Material Ordering) and the nag clears', async () => {
    setPolicy('per_job')
    const db = createFakeDb({
      production_jobs: [{ id: 'job-sod', org_id: ORG, status: 'sold', materials_status: 'not_ordered', materials_ordered_at: null }],
      supplier_orders: [{ id: 'po1', org_id: ORG, job_id: 'job-sod', kind: 'general', status: 'sent', received_at: null }],
    })
    expect((await syncMaterialsFromPurchaseOrders(db.client as never, ORG, 'job-sod')).changed).toBe(true)
    const row = db.tables.production_jobs[0]
    expect(row.materials_status).toBe('ordered')
    expect(row.status).toBe('materials')
    // the Needs-you row for a crew starting soon is gone now that it is ordered
    const health = evaluateJobHealth({ job: { ...row, scheduled_date: '2026-12-02' } as never, contractTotal: 1, changeOrderDelta: 0, commissionableChangeOrderDelta: 0, paidCents: 0, costLineCount: 0, deal: null, trades: [], todayYmd: '2026-12-01', materialsStep: true })
    expect(health.map((p) => p.code)).not.toContain('materials_not_ordered')
    // received: every sent order received -> the record says received
    db.tables.supplier_orders[0].status = 'received'
    db.tables.supplier_orders[0].received_at = '2026-12-03T10:00:00Z'
    await syncMaterialsFromPurchaseOrders(db.client as never, ORG, 'job-sod')
    expect(db.tables.production_jobs[0].materials_status).toBe('received')
  })

  it('a draft order records nothing; roofing and switch-off companies are never touched by a general PO', async () => {
    const seed = () => ({
      production_jobs: [{ id: 'j', org_id: ORG, status: 'sold', materials_status: 'not_ordered' }],
      supplier_orders: [{ id: 'po', org_id: ORG, job_id: 'j', kind: 'general', status: 'sent', received_at: null }],
    })
    setPolicy('per_job')
    const draft = createFakeDb({ ...seed(), supplier_orders: [{ id: 'po', org_id: ORG, job_id: 'j', kind: 'general', status: 'draft' }] })
    expect((await syncMaterialsFromPurchaseOrders(draft.client as never, ORG, 'j')).changed).toBe(false)
    for (const p of ['always', 'off'] as const) {
      setPolicy(p)
      const db = createFakeDb(seed())
      expect((await syncMaterialsFromPurchaseOrders(db.client as never, ORG, 'j')).changed).toBe(false)
      expect(db.tables.production_jobs[0].materials_status).toBe('not_ordered')
      expect(db.writes).toEqual([])
    }
  })
})

describe('Order materials starts a purchase order from the sold lines', () => {
  it('lists only the flagged sold lines, with cost only for people who may see it', async () => {
    setPolicy('per_job')
    const seed = lawnSeed({ production_jobs: [{ id: 'job-sod', org_id: ORG, project_id: 'proj-sod', materials_status: 'not_ordered' }] })
    const withCost = await loadFlaggedSoldLines(createFakeDb(seed).client as never, ORG, 'job-sod', { withCost: true })
    expect(withCost).toEqual([{ description: 'Sod install', quantity: 12, unit: 'pallet', unitCost: 4.5, pricebookItemId: 'sod' }])
    const noCost = await loadFlaggedSoldLines(createFakeDb(seed).client as never, ORG, 'job-sod', { withCost: false })
    expect(noCost[0].unitCost).toBeNull()
  })

  it('a mowing-only job and a roofing company get no suggestion', async () => {
    setPolicy('per_job')
    expect(await loadFlaggedSoldLines(createFakeDb(lawnSeed()).client as never, ORG, 'job-mow', { withCost: true })).toEqual([])
    setPolicy('always')
    expect(await loadFlaggedSoldLines(createFakeDb(lawnSeed()).client as never, ORG, 'job-sod', { withCost: true })).toEqual([])
  })
})
