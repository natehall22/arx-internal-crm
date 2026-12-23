import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const OTHER = 'org-b'

let invoiceCalls = 0
let invoiceFail = false
jest.mock('@/lib/invoices', () => ({
  createCustomAmountInvoice: jest.fn(async (_c: unknown, _job: string, _by: string, cents: number) => {
    invoiceCalls++
    if (invoiceFail) throw new Error('Amount exceeds full contract amount')
    return { id: `inv-${invoiceCalls}`, invoice_number: `INV-${invoiceCalls}`, total_cents: cents }
  }),
  computeInvoiceBalance: jest.fn(async () => ({ total_cents: 0, applied_cents: 0, balance_cents: 0, is_paid: false })),
}))
let hourly = false
jest.mock('@/lib/job-commission-base', () => ({ isTimeAndMaterialsJob: jest.fn(async () => hourly) }))
jest.mock('@/lib/job-sold-scope', () => ({ resolveJobProposalId: jest.fn(async () => null), resolveJobOpportunityId: jest.fn(async () => 'o1') }))

import { createStageInvoice, loadClaimQueueRows, loadJobMeetings, parseClaimPatch, saveClaimPatch } from '@/lib/insurance-claims/db'

const NOW = new Date('2026-12-10T15:00:00Z')

const ON = { insuranceClaims: { nextSteps: true, packageEnabled: true } }

function seed(extra: Record<string, Record<string, unknown>[]> = {}, settings: Record<string, unknown> = ON) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/Chicago', settings }, { id: OTHER, timezone: 'America/Chicago', settings: {} }],
      production_jobs: [
        { id: 'j1', org_id: ORG, job_number: '26-0001', status: 'sold', job_source: 'insurance', insurance_stage: 'claim_filed', acv_amount: 8000, depreciation_amount: 2000, supplement_amount: null, claim_number: 'C-1', address_text: '1 Main St', customer_id: null, project_id: null },
        { id: 'j2', org_id: ORG, job_number: '26-0002', status: 'sold', job_source: 'insurance', insurance_stage: 'fully_collected', address_text: '2 Main St' },
        { id: 'j3', org_id: ORG, job_number: '26-0003', status: 'cancelled', job_source: 'insurance', insurance_stage: 'claim_filed', address_text: '3 Main St' },
        { id: 'jx', org_id: OTHER, job_number: 'X-1', status: 'sold', job_source: 'insurance', insurance_stage: 'claim_filed', address_text: '9 Other St' },
        { id: 'j4', org_id: ORG, job_number: '26-0004', status: 'sold', job_source: 'retail', insurance_stage: null },
      ],
      job_insurance_stage_log: [
        { id: 'l1', org_id: ORG, job_id: 'j1', to_stage: 'claim_filed', entered_at: '2026-11-20T15:00:00Z', source: 'trigger' },
        { id: 'l2', org_id: ORG, job_id: 'j3', to_stage: 'claim_filed', entered_at: '2026-11-20T15:00:00Z', source: 'trigger' },
        { id: 'lx', org_id: OTHER, job_id: 'jx', to_stage: 'claim_filed', entered_at: '2026-11-20T15:00:00Z', source: 'trigger' },
      ],
      job_insurance_claims: [],
      job_claim_invoices: [],
      job_invoices: [],
      ...extra,
    },
    { unique: { job_claim_invoices: [['job_id', 'kind']], job_insurance_claims: [['job_id']] } }
  )
}

describe('claim queue', () => {
  it('lists only this company, open, not cancelled; late default step; no customer text', async () => {
    const db = seed()
    const q = await loadClaimQueueRows(db.client, ORG, NOW)
    expect(q.rows.map((r) => r.jobNumber)).toEqual(['26-0001'])
    expect(q.rows[0].reasons[0].text).toMatch(/3 days late/)
  })
  it('a claim whose stage was entered today is not late; a missing log makes no default', async () => {
    const db = seed({ job_insurance_stage_log: [{ id: 'l1', org_id: ORG, job_id: 'j1', to_stage: 'claim_filed', entered_at: '2026-12-10T12:00:00Z', source: 'trigger' }] })
    expect((await loadClaimQueueRows(db.client, ORG, NOW)).count).toBe(0)
    const none = seed({ job_insurance_stage_log: [] })
    expect((await loadClaimQueueRows(none.client, ORG, NOW)).count).toBe(0)
  })
  it('a package sent 8 days ago with no answer shows up; once received it does not', async () => {
    const claim = { id: 'c1', org_id: ORG, job_id: 'j1', package_sent_at: '2026-12-02T15:00:00Z', updated_at: 't' }
    const jobs = { production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0001', status: 'completed', job_source: 'insurance', insurance_stage: 'depreciation_filed', address_text: 'x' }], job_insurance_stage_log: [{ id: 'l', org_id: ORG, job_id: 'j1', to_stage: 'depreciation_filed', entered_at: '2026-12-10T15:00:00Z', source: 'trigger' }], job_insurance_claims: [claim] }
    const q = await loadClaimQueueRows(seed(jobs).client, ORG, NOW)
    expect(q.rows[0].reasons.map((r) => r.kind)).toEqual(['package'])
    const done = { ...jobs, production_jobs: [{ ...jobs.production_jobs[0], insurance_stage: 'depreciation_received' }], job_insurance_stage_log: [{ id: 'l', org_id: ORG, job_id: 'j1', to_stage: 'depreciation_received', entered_at: '2026-12-10T15:00:00Z', source: 'trigger' }] }
    expect((await loadClaimQueueRows(seed(done).client, ORG, NOW)).count).toBe(0)
  })
  it('the migration not being applied is "nothing", not an error', async () => {
    const db = seed()
    const real = db.client as unknown as { from: (t: string) => unknown }
    const gone: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' ? (res: (v: unknown) => void) => res({ data: null, error: { code: '42P01', message: 'x' }, count: null }) : gone), apply: () => gone })
    const broken = { from: (t: string) => (t === 'job_insurance_claims' || t === 'job_insurance_stage_log' ? gone : real.from(t)) }
    await expect(loadClaimQueueRows(broken as never, ORG, NOW)).resolves.toMatchObject({ count: 0 })
  })
})

describe('saving the claim', () => {
  it('parse refuses unknown fields and bad values', () => {
    expect(parseClaimPatch({ hack: 1 })).toHaveProperty('error')
    expect(parseClaimPatch({ adjusterEmail: 'nope' })).toHaveProperty('error')
    expect(parseClaimPatch({ deductibleCents: -5 })).toHaveProperty('error')
    expect(parseClaimPatch({ mortgageCheckStatus: 'lost' })).toHaveProperty('error')
    expect(parseClaimPatch({ nextDueOn: '12/01/2026' })).toHaveProperty('error')
    expect(parseClaimPatch({ nextStep: 'Call', nextDueOn: '2026-12-12', version: 'v' })).toMatchObject({ version: 'v' })
  })
  it('a second tab with an old version gets a conflict, not an overwrite', async () => {
    const db = seed()
    const a = await saveClaimPatch(db.client, ORG, 'u1', 'j1', { nextStep: 'Call' }, null, 'America/Chicago', new Date('2026-12-10T15:00:00Z'))
    expect(a.ok).toBe(true)
    const row = { updated_at: (db.tables.job_insurance_claims[0] as { updated_at: string }).updated_at }
    const b = await saveClaimPatch(db.client, ORG, 'u2', 'j1', { nextStep: 'Email' }, row.updated_at, 'America/Chicago', new Date('2026-12-10T16:00:00Z'))
    expect(b.ok).toBe(true)
    const c = await saveClaimPatch(db.client, ORG, 'u3', 'j1', { nextStep: 'Text' }, row.updated_at, 'America/Chicago', new Date('2026-12-10T17:00:00Z'))
    expect(c).toMatchObject({ ok: false, status: 409 })
  })
  it('another company\'s job gets no claim row written by an org-scoped caller', async () => {
    const db = seed()
    const r = await saveClaimPatch(db.client, ORG, 'u1', 'jx', { nextStep: 'x' }, null, 'America/Chicago')
    expect(r).toMatchObject({ ok: false, status: 404 })
    const rows = db.tables.job_insurance_claims as { org_id: string }[]
    expect(rows.length).toBe(0)
  })
})

describe('stage invoice (money follows the stages)', () => {
  beforeEach(() => { invoiceCalls = 0; invoiceFail = false; hourly = false })
  it('makes one invoice from the amount on the job; a double tap makes only one', async () => {
    const db = seed()
    const [a, b] = await Promise.all([createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null), createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null)])
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    expect(invoiceCalls).toBe(1)
    expect(a.ok ? a.amountCents : (b as { amountCents: number }).amountCents).toBe(800000)
  })
  it('asks for an amount when none is known; refuses non-insurance, cancelled and hourly jobs', async () => {
    const db = seed()
    expect(await createStageInvoice(db.client, ORG, 'u1', 'j1', 'supplement', null)).toMatchObject({ ok: false, status: 400 })
    expect(await createStageInvoice(db.client, ORG, 'u1', 'j4', 'acv', 100)).toMatchObject({ ok: false, status: 409 })
    expect(await createStageInvoice(db.client, ORG, 'u1', 'j3', 'acv', 100)).toMatchObject({ ok: false, status: 409 })
    hourly = true
    expect(await createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null)).toMatchObject({ ok: false, status: 409 })
  })
  it('a job from another company is not found', async () => {
    expect(await createStageInvoice(seed().client, ORG, 'u1', 'jx', 'acv', 100)).toMatchObject({ ok: false, status: 404 })
  })
  it('a failed invoice frees the step so it can be tried again', async () => {
    const db = seed()
    invoiceFail = true
    expect((await createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null)).ok).toBe(false)
    invoiceFail = false
    expect((await createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null)).ok).toBe(true)
  })
  it('a voided invoice lets the step be made again', async () => {
    const db = seed({ job_claim_invoices: [{ id: 'k', org_id: ORG, job_id: 'j1', kind: 'acv', invoice_id: 'old', created_at: '2026-12-01T00:00:00Z' }], job_invoices: [{ id: 'old', job_id: 'j1', status: 'void' }] })
    expect((await createStageInvoice(db.client, ORG, 'u1', 'j1', 'acv', null)).ok).toBe(true)
    const live = seed({ job_claim_invoices: [{ id: 'k', org_id: ORG, job_id: 'j1', kind: 'acv', invoice_id: 'old', created_at: '2026-12-01T00:00:00Z' }], job_invoices: [{ id: 'old', job_id: 'j1', status: 'sent' }] })
    expect(await createStageInvoice(live.client, ORG, 'u1', 'j1', 'acv', null)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('adjuster meetings are the appointments inside sales already books', () => {
  it('lists only this deal\'s adjuster_meeting appointments, not cancelled, and writes nothing', async () => {
    const db = seed({
      scheduled_appointments: [
        { id: 'a1', org_id: ORG, opportunity_id: 'o1', appointment_type: 'adjuster_meeting', status: 'scheduled', scheduled_for: '2026-12-12T16:00:00Z', closer_user_id: 'u1' },
        { id: 'a2', org_id: ORG, opportunity_id: 'o1', appointment_type: 'inspection', status: 'scheduled', scheduled_for: '2026-12-13T16:00:00Z', closer_user_id: 'u1' },
        { id: 'a3', org_id: ORG, opportunity_id: 'o1', appointment_type: 'adjuster_meeting', status: 'cancelled', scheduled_for: '2026-12-14T16:00:00Z', closer_user_id: 'u1' },
        { id: 'a4', org_id: ORG, opportunity_id: 'o2', appointment_type: 'adjuster_meeting', status: 'scheduled', scheduled_for: '2026-12-15T16:00:00Z', closer_user_id: 'u1' },
        { id: 'a5', org_id: OTHER, opportunity_id: 'o1', appointment_type: 'adjuster_meeting', status: 'scheduled', scheduled_for: '2026-12-16T16:00:00Z', closer_user_id: 'u1' },
      ],
      users: [{ id: 'u1', org_id: ORG, full_name: 'Closer One' }],
    })
    const job = { id: 'j1', project_id: null, address_text: '1 Main St', linked_proposal_id: null, accepted_proposal_id: null } as never
    const rows = await loadJobMeetings(db.client, ORG, job, 'America/Chicago')
    expect(rows.map((r) => r.id)).toEqual(['a1'])
    expect(rows[0]).toMatchObject({ localTime: '10:00 AM', attendee: 'Closer One' })
    expect(db.writes.length).toBe(0)
  })
})

describe('what a company with nothing turned on sees (ARX on deploy)', () => {
  it('no next-step or package row for any claim, whatever its stage', async () => {
    const jobs = ['contingency_signed', 'claim_approved', 'acv_received', 'job_complete', 'depreciation_filed'].map((st, i) => ({ id: `a${i}`, org_id: ORG, job_number: `26-1${i}`, status: i % 2 ? 'collected' : 'complete', job_source: 'insurance', insurance_stage: st, address_text: 'x' }))
    const log = jobs.map((j) => ({ id: `l-${j.id}`, org_id: ORG, job_id: j.id, to_stage: j.insurance_stage, entered_at: '2026-09-01T15:00:00Z', source: 'trigger' }))
    const db = seed({ production_jobs: jobs, job_insurance_stage_log: log }, {})
    expect(await loadClaimQueueRows(db.client, ORG, NOW)).toEqual({ rows: [], count: 0 })
  })
  it('even with next steps on, collected jobs, cancelled jobs and finished jobs stuck at an early stage are left out', async () => {
    const mk = (id: string, status: string, stage: string) => ({ id, org_id: ORG, job_number: id, status, job_source: 'insurance', insurance_stage: stage, address_text: 'x' })
    const jobs = [mk('collected-early', 'collected', 'acv_received'), mk('complete-early', 'complete', 'claim_approved'), mk('collected-late', 'collected', 'depreciation_filed'), mk('cancelled', 'cancelled', 'claim_filed'), mk('live', 'scheduled', 'claim_filed'), mk('complete-chase', 'complete', 'job_complete')]
    const log = jobs.map((j) => ({ id: `l-${j.id}`, org_id: ORG, job_id: j.id, to_stage: j.insurance_stage, entered_at: '2026-09-01T15:00:00Z', source: 'trigger' }))
    const q = await loadClaimQueueRows(seed({ production_jobs: jobs, job_insurance_stage_log: log }).client, ORG, NOW)
    expect(q.rows.map((r) => r.jobNumber).sort()).toEqual(['complete-chase', 'live'])
  })
})

describe('stage invoice: running total and clean failure', () => {
  beforeEach(() => { invoiceCalls = 0; invoiceFail = false; hourly = false })
  it('asks first when the invoices on the job would pass the contract plus approved supplements', async () => {
    const db = seed({
      production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0001', status: 'sold', job_source: 'insurance', insurance_stage: 'job_complete', acv_amount: 8000, depreciation_amount: 2000, supplement_amount: 500, sale_amount: 10000, claim_number: 'C-1' }],
      job_invoices: [{ id: 'i1', job_id: 'j1', status: 'sent', total_cents: 900000 }, { id: 'i2', job_id: 'j1', status: 'void', total_cents: 900000 }],
    })
    const refused = await createStageInvoice(db.client, ORG, 'u1', 'j1', 'final', 300000)
    expect(refused).toMatchObject({ ok: false, status: 409, needsConfirm: true })
    expect(invoiceCalls).toBe(0)
    expect(db.tables.job_claim_invoices.length).toBe(0)
    expect((await createStageInvoice(db.client, ORG, 'u1', 'j1', 'final', 150000)).ok).toBe(true)
    const db2 = seed({ production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0001', status: 'sold', job_source: 'insurance', insurance_stage: 'job_complete', sale_amount: 10000, claim_number: 'C-1' }], job_invoices: [{ id: 'i1', job_id: 'j1', status: 'sent', total_cents: 900000 }] })
    expect((await createStageInvoice(db2.client, ORG, 'u1', 'j1', 'final', 300000, { confirmOver: true })).ok).toBe(true)
  })
  it('a supplement past the sale amount is made: the claim card skips the Create-invoice cover check (its own guard + confirmOver decide)', async () => {
    const { createCustomAmountInvoice } = jest.requireMock('@/lib/invoices') as { createCustomAmountInvoice: jest.Mock }
    createCustomAmountInvoice.mockClear()
    const db = seed({
      production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0001', status: 'sold', job_source: 'insurance', insurance_stage: 'job_complete', acv_amount: 8000, depreciation_amount: 2000, supplement_amount: 1500, sale_amount: 10000, claim_number: 'C-1' }],
      job_invoices: [{ id: 'i1', job_id: 'j1', status: 'sent', total_cents: 1000000 }],
    })
    expect((await createStageInvoice(db.client, ORG, 'u1', 'j1', 'supplement', null)).ok).toBe(true)
    expect(createCustomAmountInvoice).toHaveBeenCalledWith(expect.anything(), 'j1', 'u1', 150000, expect.any(String), { noContractCap: true })
  })
})
