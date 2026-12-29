/** @jest-environment node */
/** The permit rules, and what happens before the database update is in. The saves themselves run on a real database: money-e2e/d-permits. */
import { failedWithoutReinspection, nextStageWaiting, permitBadge, type PermitStage, parsePermitInspection, parsePermitPatch, permitChanges, permitExpiring, permitNeeds, toJobPermit, type JobPermit, type PermitInspection } from '@/lib/job-permits'
import { addPermitFeeToJobCosts, loadJobPermits, saveJobPermit, tapJobPermit } from '@/lib/job-permits-db'
import { loadPermitNeeds } from '@/lib/job-permits-today'
import { permitUpdate } from '@/lib/job-status-events'
import { toHistoryEntries } from '@/lib/job-changes'
import { createFakeDb, missingRpc } from '@/lib/test-helpers/fake-db'

const insp = (id: string, type: string, date: string, result: PermitInspection['result'], over: Partial<PermitInspection> = {}): PermitInspection => ({ id, type, date, result, note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: `2026-12-01T00:00:0${id}Z`, ...over })
const permit = (over: Partial<JobPermit> = {}): JobPermit => ({ id: 'p', type: 'Building', number: null, status: 'approved', pulledBy: null, fee: null, appliedOn: null, issuedOn: null, expiresOn: null, note: null, removed: false, files: [], inCosts: false, costAmount: null, inspections: [], ...over })
const TODAY = '2026-12-28'

describe('a failed permit inspection', () => {
  const failed = insp('1', 'Framing', '2026-12-10', 'failed')
  it('needs a date until a later one of the same kind, or its own re-inspection, is on the permit', () => {
    expect(failedWithoutReinspection([failed])).toEqual([failed])
    expect(failedWithoutReinspection([failed, insp('2', 'framing ', '2026-12-20', 'scheduled')])).toEqual([])
    expect(failedWithoutReinspection([failed, insp('2', 'Frame, second look', '2026-12-20', 'scheduled', { reinspectionOf: '1' })])).toEqual([])
  })
  it('an earlier one, or another kind, does not answer it; a second failure needs its own', () => {
    expect(failedWithoutReinspection([failed, insp('2', 'Framing', '2026-12-01', 'passed'), insp('3', 'Final', '2026-12-20', 'passed')])).toEqual([failed])
    const second = insp('2', 'Framing', '2026-12-20', 'failed', { reinspectionOf: '1' })
    expect(failedWithoutReinspection([failed, second])).toEqual([second])
  })
  it('always says permit inspection', () => {
    expect(permitNeeds([permit({ inspections: [failed] })], TODAY, 'complete').map((n) => n.message)).toEqual(['Building framing permit inspection failed Dec 10.'])
  })
})

it('a scheduled one whose day passed asks for its result; not on its day, not once a later one is on file', () => {
  const s = insp('1', 'Rough-in', '2026-12-27', 'scheduled')
  const p = permit({ type: 'Electrical', inspections: [s] })
  expect(permitNeeds([p], TODAY, 'in_progress')).toEqual([{ code: 'permit_result', message: 'Electrical rough-in permit inspection was Dec 27. Add the result.' }])
  expect(permitBadge(p, TODAY).label).toBe('Add result')
  // An expired permit is the bigger problem; one that only expires soon is not.
  expect([permitBadge({ ...p, expiresOn: '2026-12-03' }, TODAY).label, permitBadge({ ...p, expiresOn: '2027-01-14' }, TODAY).label]).toEqual(['Expired Dec 3', 'Add result'])
  expect(permitNeeds([p], '2026-12-27', 'in_progress')).toEqual([])
  expect(permitNeeds([permit({ inspections: [s, insp('2', 'Rough-in', '2026-12-28', 'passed')] })], TODAY, 'in_progress')).toEqual([])
})

describe('what the failure holds up', () => {
  const stage = (key: string, date: string, dependsOn: string[] = [], done = false): PermitStage => ({ id: `s-${key}`, key, name: key[0].toUpperCase() + key.slice(1), date, dependsOn, done })
  const stages = [stage('rough', '2026-12-10'), stage('insulation', '2027-01-04', ['rough'], true), stage('drywall', '2027-01-06', ['insulation']), stage('paint', '2027-01-20', ['drywall']), stage('driveway', '2026-12-30')]
  it('names the first unfinished stage that waits on it, through finished ones, and never an unlinked one', () => {
    expect(nextStageWaiting(stages, 's-rough')?.name).toBe('Drywall')
    expect([nextStageWaiting(stages, 's-paint'), nextStageWaiting(stages, null), nextStageWaiting([stage('a', '2027-01-01', ['b']), stage('b', '2027-01-02', ['a'])], 's-a')?.name]).toEqual([null, null, 'B'])
  })
  it('says so, with who has to fix it', () => {
    const p = permit({ type: 'Electrical', pulledBy: 'Brightline', inspections: [insp('1', 'Rough-in', '2026-12-20', 'failed', { stageId: 's-rough' })] })
    expect(permitNeeds([p], TODAY, 'in_progress', stages)[0].message).toBe('Electrical rough-in permit inspection failed Dec 20. Drywall is set for Jan 6. To fix: Brightline.')
    expect(permitNeeds([p], '2027-01-08', 'in_progress', stages)[0].message).toContain('Drywall was set for Jan 6.')
  })
})

it('the badge is the problem when there is one, else the permit\u2019s own status', () => {
  const failed = [insp('1', 'Final', '2026-12-20', 'failed')]
  const b = (over: Partial<JobPermit>) => { const { label, tone } = permitBadge(permit(over), TODAY); return `${label}/${tone}` }
  expect([b({ inspections: failed }), b({ status: 'denied' }), b({ expiresOn: '2027-01-14' }), b({ expiresOn: '2026-12-03' }), b({}), b({ status: 'pending' })]).toEqual(['Inspection failed/danger', 'Denied/danger', 'Expires Jan 14/warning', 'Expired Dec 3/danger', 'Approved/success', 'Waiting on approval/warning'])
})

describe('a permit about to expire', () => {
  const on = (expiresOn: string | null, over: Partial<JobPermit> = {}) => permitExpiring(permit({ expiresOn, ...over }), TODAY)
  it('30 days out counts, 31 does not, an expired one does, none typed never does', () => {
    expect([on('2027-01-27'), on('2027-01-28'), on('2026-12-01'), on(null)]).toEqual([true, false, true, false])
  })
  it('not a denied or removed one, nor one whose final permit inspection passed', () => {
    expect([on('2027-01-01', { status: 'denied' }), on('2027-01-01', { removed: true }), on('2027-01-01', { inspections: [insp('1', 'Final', '2026-12-20', 'passed')] })]).toEqual([false, false, false])
  })
  it('a collected job is not chased for it, a cancelled job for nothing', () => {
    const p = permit({ expiresOn: '2027-01-01', inspections: [insp('1', 'Rough-in', '2026-12-20', 'failed')] })
    expect(permitNeeds([p], TODAY, 'collected').map((n) => n.code)).toEqual(['permit_reinspect'])
    expect(permitNeeds([p], TODAY, 'cancelled')).toEqual([])
  })
})

it('days are the company’s own: the same instant is a day earlier out west', async () => {
  // 11 pm on Dec 28 in Los Angeles, already Dec 29 in New York. 30 days on: Jan 27 there, Jan 28 here.
  const now = new Date('2026-12-29T07:00:00Z')
  const codes = async (timezone: string) => {
    const db = createFakeDb({
      orgs: [{ id: 'o1', timezone, settings: {} }],
      job_permits: [{ id: 'p1', org_id: 'o1', job_id: 'j1', permit_type: 'Building', permit_number: null, status: 'approved', expires_on: '2027-01-28', voided_at: null }, { id: 'p2', org_id: 'o2', job_id: 'j1', permit_type: 'Theirs', status: 'approved', expires_on: '2027-01-01', voided_at: null }],
      job_permit_inspections: [],
    })
    return ((await loadPermitNeeds(db.client, 'o1', [{ id: 'j1', status: 'sold' }], now)).get('j1') ?? []).map((n) => n.message)
  }
  expect(await codes('America/New_York')).toEqual(['Building permit expires Jan 28, 2027.'])
  expect(await codes('America/Los_Angeles')).toEqual([])
})

describe('what may be typed', () => {
  it('only the keys sent, trimmed; blank clears', () => {
    expect(parsePermitPatch({ permit_number: ' B-1 ', fee: '$1,250.5', expires_on: '', org_id: 'x', job_id: 'y' })).toEqual({ ok: true, value: { permit_number: 'B-1', fee: 1250.5, expires_on: null } })
  })
  it.each([[{ permit_type: ' ' }], [{ status: 'maybe' }], [{ fee: '-5' }], [{ fee: 'ten' }], [{ expires_on: '2027-02-30' }], [{ note: 5 }]])('refuses %j', (b) => expect(parsePermitPatch(b).ok).toBe(false))
  it('a new permit inspection needs its kind and day', () => {
    expect(parsePermitInspection({ inspection_type: 'Final' }, true)).toEqual({ ok: false, error: 'Pick the day' })
    expect(parsePermitInspection({ result: 'passed' }, false)).toEqual({ ok: true, value: { result: 'passed' } })
  })
})

it('fees are money: not in the payload, and not in the history, of somebody who may not see money', () => {
  const row = { id: 'p', permit_type: 'Building', status: 'approved', fee: 150, cost_line_id: 'c1', document_ids: [], permit_number: null }
  expect(toJobPermit(row, [{ id: 'i', permit_id: 'p', inspection_type: 'Final', inspection_date: '2026-12-01', result: 'failed', reinspection_fee: 75 }], new Map(), false, new Map([['c1', 150]]))).toMatchObject({ fee: null, inCosts: true, costAmount: null, inspections: [{ fee: null }] })
  const changes = permitChanges({ ...row, fee: 100 }, row)
  const entry = { id: 'h', source: 'job_edit' as const, changed_at: '2026-12-01T12:00:00Z', changed_by: null, changes, note: null }
  expect(toHistoryEntries([entry], new Map(), false, 'America/New_York')).toEqual([])
  expect(toHistoryEntries([entry], new Map(), true, 'America/New_York')[0].lines).toEqual(['Building permit: fee: $100.00 → $150.00'])
})

describe('before the database update', () => {
  const ctx = { orgId: 'o1', userId: 'u1', jobId: 'j1', canSeeMoney: true }
  const world = () => {
    const db = createFakeDb({ production_jobs: [{ id: 'j1', org_id: 'o1', status: 'sold', permit_required: false, permit_status: 'not_needed', permit_number: 'KEEP' }] }, { rpc: missingRpc('tap_job_permit', 'save_job_permit') })
    const real = db.client as unknown as { from: (t: string) => unknown; rpc: unknown }
    // A table that is not there answers as PostgREST does.
    const gone = () => { const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } }).then(ok) }; for (const m of ['select', 'eq', 'is', 'in', 'lte', 'order', 'range', 'maybeSingle']) q[m] = () => q; return q }
    return { db, admin: { rpc: real.rpc, from: (t: string) => (t.startsWith('job_permit') ? gone() : real.from(t)) } as never }
  }
  it.each([['applied', undefined], ['approved', 'B-2'], ['approved', ''], ['not_needed', undefined]] as const)('the %s button writes the old fields exactly as before', async (action, number) => {
    const { db, admin } = world()
    expect(await tapJobPermit(admin, ctx, action, number)).toHaveProperty('permit')
    expect(db.writes).toEqual([{ table: 'production_jobs', op: 'update', rows: [expect.objectContaining(permitUpdate(action, number))] }])
  })
  it('the list is "not ready", Today says nothing, and nothing can be added', async () => {
    const { db, admin } = world()
    expect(await loadJobPermits(admin, ctx)).toBeNull()
    expect((await loadPermitNeeds(admin, 'o1', [{ id: 'j1', status: 'sold' }], new Date())).size).toBe(0)
    expect(await saveJobPermit(admin, ctx, { permitId: null, body: { permit_type: 'Electrical' } })).toMatchObject({ status: 409 })
    expect(await addPermitFeeToJobCosts(admin, ctx, 'p')).toMatchObject({ status: 409 })
    expect(db.writes).toEqual([])
  })
  it('any other failed read is an error, never "no permits"', async () => {
    const broken = { from: () => { const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) }; for (const m of ['select', 'eq', 'is', 'in', 'lte', 'order', 'range', 'maybeSingle']) q[m] = () => q; return q } } as never
    await expect(loadJobPermits(broken, ctx)).rejects.toMatchObject({ message: 'timeout' })
    await expect(loadPermitNeeds(broken, 'o1', [{ id: 'j1', status: 'sold' }], new Date())).rejects.toThrow('timeout')
  })
})

it('a supplier cost file is neither shown on a permit nor added to one by someone who may not see cost files', async () => {
  const patches: unknown[] = []
  const db = createFakeDb(
    {
      production_jobs: [{ id: 'j1', org_id: 'o1', permit_required: true, permit_status: 'approved', permit_number: null }],
      job_permits: [{ id: 'p1', org_id: 'o1', job_id: 'j1', permit_type: 'Building', status: 'approved', document_ids: ['d-plan', 'd-bill'], voided_at: null }],
      job_permit_inspections: [],
      documents: [
        { id: 'd-plan', org_id: 'o1', job_id: 'j1', filename: 'plan.pdf', category: 'permit', storage_path: 'o1/jobs/j1/documents/plan.pdf', status: 'active', deleted_at: null },
        { id: 'd-bill', org_id: 'o1', job_id: 'j1', filename: 'bill.pdf', category: 'cost_attachment', storage_path: 'o1/jobs/j1/costs/bill.pdf', status: 'active', deleted_at: null },
      ],
    },
    { rpc: { save_job_permit: (a) => { patches.push(a.p_patch); return { permit: { id: 'p1' }, before: null, created: false } } } }
  )
  const ctx = { orgId: 'o1', userId: 'u1', jobId: 'j1', canSeeMoney: false }
  const names = async (seesCostFiles?: boolean) => (await loadJobPermits(db.client, { ...ctx, seesCostFiles }))![0].files.map((f) => f.name)
  expect([await names(), await names(false), await names(true)]).toEqual([['plan.pdf'], ['plan.pdf'], ['plan.pdf', 'bill.pdf']])
  const add = (doc: string, seesCostFiles: boolean) => saveJobPermit(db.client, { ...ctx, seesCostFiles }, { permitId: 'p1', body: { add_document: doc } })
  expect(await add('d-bill', false)).toEqual({ error: 'That file is not on this job', status: 404 })
  expect(patches).toEqual([])
  expect(await add('d-plan', false)).toEqual({ permitId: 'p1' })
  expect(await add('d-bill', true)).toEqual({ permitId: 'p1' })
})
