/** "Fix it" links: every issue type's link, "is it fixed" through the rules that list it, "Already done", and page wiring. */
import fs from 'fs'
import path from 'path'

import { FIX_ISSUES, canFix, fixOutcome, jobFixHref, type FixKey } from '@/lib/needs-fix'
import { buildNeedsYouList, mixKinds } from '@/lib/needs-you-strip'
import { isInstallPastDue, isJobAwaitingMaterials } from '@/lib/job-queue-rules'
import { loadJobFixState } from '@/lib/needs-fix-server'
import type { DataHealthReport, HealthProblemCode } from '@/lib/data-health'
import type { Queue } from '@/lib/today'

const world = {
  job: { id: 'j1', status: 'sold', scheduled_date: null as string | null, materials_status: 'ordered', customer_id: 'c1' },
  problems: [] as HealthProblemCode[],
  invoices: [] as Array<{ jobId: string; dueAt: string; balanceCents: number }>,
  fail: false,
  hidden: false,
  ledgerDown: false,
  costLines: [] as Array<{ approved: boolean }>,
}
const problem = (code: HealthProblemCode, blocksPay = false) => ({ code, area: 'ops' as const, message: '', fixLabel: '', fixHref: '#', blocksPay })
jest.mock('@/lib/data-health', () => {
  const real = jest.requireActual('@/lib/data-health')
  return {
    ...real,
    loadDataHealth: async () => {
      if (world.fail) throw new Error('down')
      return { generatedAt: '', count: 1, appointments: [], jobs: [{ kind: 'job', jobId: 'j1', jobNumber: '1', status: world.job.status, addressText: null, problems: world.problems.map((code) => ({ code, area: 'ops', message: '', fixLabel: '', fixHref: '#', blocksPay: false })) }] }
    },
  }
})
jest.mock('@/lib/org-features', () => ({ ...jest.requireActual('@/lib/org-features'), loadOrgFeatures: async () => ({ jobCosts: true }) }))
jest.mock('@/lib/job-cost-ledger', () => ({ loadJobCostLedger: async () => { if (world.ledgerDown) throw new Error('ledger down'); return new Map() }, ledgerSummaryFor: () => ({ hasUnreviewed: world.costLines.some((l) => !l.approved) }) }))
jest.mock('@/lib/supabase/org-db', () => ({ orgDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: world.job, error: null }) }) }) }) }) }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: true, canEditJobs: true }) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: async () => true }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => ({ limited: false }), jobHiddenFrom: async () => world.hidden }))
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: async () => '2026-12-23' }))
jest.mock('@/lib/job-materials-need', () => ({ loadMaterialsPolicy: async () => 'always', loadMaterialsNeed: async () => new Map() }))
jest.mock('@/lib/job-collection-db', () => ({ jobCollections: async () => new Map() }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: async () => ({ rows: world.invoices, capped: false }) }))
jest.mock('@/lib/today', () => ({ loadCrewNotDoneQueue: async () => ({ items: [] }) }))

const owner = { id: 'u1', org_id: 'o1', role: 'admin', is_super_admin: true }
const ops = { id: 'u2', org_id: 'o1', role: 'operations' }
const state = (p: typeof owner | typeof ops = owner, asked?: string) => loadJobFixState({} as never, p.id, p as never, 'j1', new Date(), asked)

beforeEach(() => {
  world.job = { id: 'j1', status: 'sold', scheduled_date: null, materials_status: 'ordered', customer_id: 'c1' }
  world.problems = []
  world.invoices = []
  world.fail = false
  world.hidden = false
  world.costLines = []
  world.ledgerDown = false
})

const caps = { edit: true, billing: true }
const q = (id: string, itemId: string, over: Partial<Queue['items'][number]> = {}): Queue => ({ id, title: id, count: 1, empty: '', items: [{ id: itemId, title: 'Job 1', detail: '', href: `/ops/jobs/${itemId}`, ref: 'Job 1', note: '', ...over }] })
const list = (queues: Queue[], health: DataHealthReport | null = null, c = caps) => buildNeedsYouList({ queues, health, strip: [], caps: c, names: new Map([['j1', 'Melony']]) })

describe('links', () => {
  it.each([
    ['jobs-to-schedule', 'no_install_date'],
    ['unscheduled-jobs', 'no_install_date'],
    ['overdue-installs', 'install_past_due'],
    ['orders-to-send', 'materials_to_order'],
    ['awaiting-payment', 'awaiting_payment'],
  ])('%s → %s', (queue, key) => {
    expect(list([q(queue, 'j1')]).rows[0].action?.href).toBe(`/ops/jobs/j1?fix=${key}`)
  })
  it('crew not done links the job, not the work order; an overdue invoice links its job; one not due is no work', () => {
    expect(list([q('crew-not-done', 'w9', { href: '/ops/jobs/j1' })]).rows[0].action?.href).toBe('/ops/jobs/j1?fix=crew_not_done')
    expect(list([q('unpaid-invoices', 'i1', { jobId: 'j1', overdue: true })]).rows[0].action?.href).toBe('/ops/jobs/j1?fix=invoice_overdue')
    expect(list([q('unpaid-invoices', 'i1', { jobId: 'j1' })]).rows).toEqual([])
  })
  it.each(Object.keys(FIX_ISSUES).filter((k) => !['unreviewed_costs', 'no_install_date', 'install_past_due', 'materials_to_order', 'awaiting_payment', 'invoice_overdue', 'crew_not_done'].includes(k)))('data health %s', (code) => {
    const health = { generatedAt: '', count: 1, appointments: [], jobs: [{ kind: 'job' as const, jobId: 'j1', jobNumber: '1', status: 'sold', addressText: null, problems: [problem(code as HealthProblemCode)] }] }
    expect(list([], health).rows[0]).toMatchObject({ sentence: `Melony: ${FIX_ISSUES[code as FixKey].problem}`, action: { href: jobFixHref('j1', code as FixKey) } })
  })
  it('one row per job, overdue money first; nothing the person may not fix', () => {
    const r = list([q('jobs-to-schedule', 'j1'), q('unpaid-invoices', 'i2', { jobId: 'j2', overdue: true }), q('orders-to-send', 'j1')])
    expect(r.rows.map((x) => x.key)).toEqual(['unpaid-invoices:i2', 'job:j1'])
    expect(r.rows[0].action).toEqual({ label: 'Collect', href: jobFixHref('j2', 'invoice_overdue') })
    expect(r.rows[1]).toMatchObject({ sentence: 'Melony: needs a date', detail: 'Job 1' })
    expect(r.rows[1].others).toHaveLength(1)
    // Nothing to fix for them; the job waiting on payment stays a plain row that opens the job, as it did before.
    expect(list([q('jobs-to-schedule', 'j1'), q('awaiting-payment', 'j1')], null, { edit: false, billing: false }).rows.map((x) => [x.key, x.action?.href])).toEqual([['awaiting-payment:j1', '/ops/jobs/j1']])
    expect(canFix('awaiting_payment', { edit: true, billing: false })).toBe(false)
  })
  it('every issue has a highlight target on the job page', () => {
    const src = ['app/ops/jobs/[id]/JobDetailClient.tsx', 'components/ops/JobPermitsCard.tsx', 'components/ops/JobFileWorkspaceCard.tsx'].map((f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8')).join('\n')
    const marked = new Set(Array.from(src.matchAll(/data-fix="([^"]+)"/g)).flatMap((m) => m[1].split(' ')))
    // The cost card marks its lines from code (approvalSpot), not a literal attribute.
    if (/\? 'unreviewed_costs' : undefined/.test(src)) marked.add('unreviewed_costs')
    expect(Object.keys(FIX_ISSUES).filter((k) => !marked.has(k))).toEqual([])
  })
})

describe('is it fixed', () => {
  it('no install date: open until the date is saved, then already done', async () => {
    let s = (await state())!
    expect(fixOutcome('no_install_date', s)).toBe('open')
    world.job.scheduled_date = '2027-01-05'
    s = (await state())!
    expect(fixOutcome('no_install_date', s)).toBe('done')
  })
  it('data health, queue predicates and invoices answer from their own rules', async () => {
    world.job = { ...world.job, status: 'scheduled', scheduled_date: '2026-12-01', materials_status: 'not_ordered' }
    world.problems = ['permit_pending', 'no_closer']
    world.invoices = [{ jobId: 'j1', dueAt: '2026-12-01', balanceCents: 100 }, { jobId: 'other', dueAt: '2026-12-01', balanceCents: 100 }]
    expect((await state())!.open.sort()).toEqual(['install_past_due', 'invoice_overdue', 'materials_to_order', 'no_closer', 'permit_pending'])
    expect(isInstallPastDue(world.job, '2026-12-23')).toBe(true)
    expect(isJobAwaitingMaterials(world.job)).toBe(true)
  })
  it('cost lines waiting for approval: payroll admins only, a cancelled job too; approved = already done', async () => {
    const review = (p: typeof owner | typeof ops = owner) => state(p, 'unreviewed_costs')
    world.costLines = [{ approved: false }]
    expect((await review(ops))!.open).toContain('unreviewed_costs')
    world.job.status = 'cancelled'
    expect((await review())!.open).toEqual(['unreviewed_costs'])
    world.costLines[0].approved = true
    expect(fixOutcome('unreviewed_costs', (await review())!)).toBe('done')
    world.job.status = 'sold'
    world.costLines[0].approved = false
    expect(await review({ id: 'u4', org_id: 'o1', role: 'project_manager' })).toBeNull() // nobody else gets an answer at all
  })
  it('another "Fix it" link neither rings the cost lines nor fails with their read', async () => {
    world.costLines = [{ approved: false }]
    const other = (await state(owner, 'no_install_date'))!
    expect(other.open).toEqual(['no_install_date'])
    expect(other.checked).not.toContain('unreviewed_costs')
    world.ledgerDown = true
    expect((await state(owner, 'no_install_date'))!.open).toEqual(['no_install_date'])
    await expect(state(owner, 'unreviewed_costs')).rejects.toThrow('ledger down') // never "fixed"
  })
  it('ops is never checked for (or told about) the owner’s codes', async () => {
    world.problems = ['no_closer', 'permit_pending']
    const s = (await state(ops))!
    expect(s.open).toContain('permit_pending')
    expect(s.open).not.toContain('no_closer')
    expect(fixOutcome('no_closer', s)).toBe('none')
  })
  it('a failed read throws (never "fixed"); a field role or a hidden job gets nothing; a made-up key says nothing', async () => {
    world.fail = true
    await expect(state()).rejects.toThrow('down')
    world.fail = false
    expect(await state({ id: 'u3', org_id: 'o1', role: 'setter' })).toBeNull()
    world.hidden = true
    expect(await state()).toBeNull()
    expect(fixOutcome('<script>', { open: [], checked: [] })).toBe('none')
  })
})

describe('Today’s schedule and the list never say the same thing twice', () => {
  const q = (id: string): Queue => ({ id, title: id, count: 1, empty: '', items: [{ id: 'a', title: '12 Oak St', detail: '1:00 PM', href: '/opportunities/a', ref: 'Appointment', note: '' }] })
  const list = (over: Partial<Parameters<typeof buildNeedsYouList>[0]>) => buildNeedsYouList({ queues: [], health: null, strip: [], caps: { edit: true, billing: true }, ...over })
  it('a queue drawn as the schedule is not a row', () => {
    expect(list({ queues: [q('today-appointments')] }).total).toBe(1)
    expect(list({ queues: [q('today-appointments')], inSchedule: ['today-appointments'] }).total).toBe(0)
  })
  it('a row says the amount or date its source worded, how long a message has waited, and never repeats "overdue" as a tag', () => {
    const inv: Queue = { id: 'unpaid-invoices', title: 'Unpaid', count: 1, empty: '', items: [{ id: 'i', title: 'Pat', detail: '$50.00 owed · 3 days overdue', href: '/invoices/i', ref: '', note: '', jobId: 'j1', overdue: true }] }
    const [job] = list({ queues: [inv] }).rows
    expect(job.detail).toBe('$50.00 · 3 days late')
    expect(job.tag).toBeUndefined()
    const [msg] = list({ now: new Date('2026-12-23T12:00:00Z'), waiting: [{ id: 'n', priority: 'needs_reply', title: 'Dana', body: 'Hi', link_url: null, created_at: '2026-12-21T09:00:00Z' }] }).rows
    expect(msg.detail).toBe('Waiting 2 days')
  })
  it('messages waiting and unsigned forms are rows in the one list', () => {
    const l = list({ waiting: [{ id: 'n1', priority: 'needs_reply', title: 'Dana', body: 'Call me', link_url: '/c/1' }], signatures: { total: 3, items: [{ id: 'r1', customer: 'Pat Lee', form: 'Photo release', sentOn: 'Dec 14', href: '/signing?open=r1' }] } })
    expect(l.rows.map((r) => [r.sentence, r.action?.label, r.waitingId])).toEqual([['Dana: Call me', 'Reply', 'n1'], ['Pat Lee: Photo release not signed', 'Open', undefined]])
    expect(l.more).toEqual([{ group: 'Forms', count: 2 }])
    expect(l.total).toBe(2) // the headline counts rows; "+ 2 more in Forms" says what lies beyond them
  })
})

describe('urgent things mixed', () => {
  const r = (kind: 'money' | 'jobs', rank: 0 | 1 | 2 | 3 | 4, id: string) => ({ kind, rank, id })
  it('no third invoice in a row while another urgent kind waits; "soon" never jumps ahead', () => {
    const rows = [r('money', 0, 'a'), r('money', 0, 'b'), r('money', 0, 'c'), r('money', 0, 'd'), r('jobs', 1, 'j'), r('jobs', 4, 'later')]
    expect(mixKinds(rows).map((x) => x.id)).toEqual(['a', 'b', 'j', 'c', 'd', 'later'])
    expect(mixKinds(rows.slice(0, 4)).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd'])
    // A form not signed, low stock or a margin note (rank 3) never goes above overdue money.
    expect(mixKinds([...rows.slice(0, 4), r('jobs', 3, 'form')]).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'form'])
  })
})
