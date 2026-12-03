jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/payroll/PayWeekExtras', () => ({ AdvancesSection: () => null, PayWeekExports: () => null, PaySheetButton: () => null }))
jest.mock('@/components/payroll/JobSplitSheet', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/payroll/PayWeekScheduleSheet', () => ({ __esModule: true, default: () => null }))

import { fireEvent, render, screen } from '@testing-library/react'

import PayWeekClient from '@/components/payroll/PayWeekClient'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'
import { adjustmentPayTypeLabel } from '@/lib/payroll-pay-sheet'

const ORG = 'org1'
const NOW = new Date('2026-10-22T20:00:00Z')

function build() {
  const plan = (id: string, pct: number) => ({ id, name: id, plan_type: 'percentage', base_percentage: pct, is_active: true, org_id: ORG })
  return createFakeDb(
    {
      payroll_periods: [],
      production_jobs: [
        { id: 'j1', org_id: ORG, job_number: '26-0141', status: 'complete', address_text: '12 Elm St', sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr1', completed_at: '2026-10-10T15:00:00Z' },
        { id: 'j2', org_id: ORG, job_number: '26-0150', status: 'complete', address_text: '5 Oak Dr', sale_date: '2026-10-06', sale_amount: 21000, commission_comp_base: 21000, commission_pre_tax_subtotal: 21000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr2', completed_at: '2026-10-12T15:00:00Z' },
      ],
      job_payments: [
        { job_id: 'j1', amount_cents: 2000000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' },
        { job_id: 'j2', amount_cents: 1680000, funding_status: 'cleared', paid_at: '2026-10-13', created_at: '2026-10-13T12:00:00Z' },
      ],
      projects: [{ id: 'pr1', org_id: ORG, opportunity_id: 'o1' }, { id: 'pr2', org_id: ORG, opportunity_id: 'o2' }],
      opportunities: ['o1', 'o2'].map((id) => ({ id, org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' })),
      users: [{ id: 'a', org_id: ORG, full_name: 'Owner A', role: 'admin', active: true, is_super_admin: true }, { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true }, { id: 'c1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true }, { id: 's1', org_id: ORG, full_name: 'Riley Moss', role: 'setter', active: true }],
      comp_plans: [plan('plan-closer', 7), plan('plan-setter', 5)],
      user_comp_plans: [
        { user_id: 'c1', org_id: ORG, comp_plan_id: 'plan-closer', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
        { user_id: 's1', org_id: ORG, comp_plan_id: 'plan-setter', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
      ],
    },
    {
      relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } },
      rpc: fakePayrollRpcs,
    }
  )
}


describe('an APPROVED (locked) week on the Pay this week screen', () => {
  it('names job lines number · customer · street and titles job-tied fixes Commission / Withholding; job-less fixes stay Fix', async () => {
    const db = build()
    const j1 = (db.tables.production_jobs as Array<Record<string, unknown>>)[0]
    j1.customer_id = 'cu1'
    j1.address_text = '9917 Brigstock Ct, Charlotte, NC 28269, USA'
    db.tables.customers = [{ id: 'cu1', org_id: ORG, name: 'Jane Smith' }] as never
    const week = await loadPayWeek(db.client, ORG, NOW)
    await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'a', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    const adj = (id: string, amount: number, job: string | null) => ({ id, org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', amount, reason: 'typed', kind: 'fix', status: 'applied', job_id: job })
    ;(db.tables.payroll_adjustments ??= [] as never)
    ;(db.tables.payroll_adjustments as Array<Record<string, unknown>>).push(adj('f1', 40, 'j1'), adj('f2', -15, 'j1'), adj('f3', 5, null))

    const locked = await loadPayWeek(db.client, ORG, NOW, week.period.id)
    expect(locked.state).toBe('approved')
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => JSON.parse(JSON.stringify({ ...locked, viewer: { canApprove: false, canEditSchedule: false } })) })) as never
    render(<PayWeekClient />)
    fireEvent.click(await screen.findByText('Jordan Vale'))

    const label = '26-0141 · Jane Smith · 9917 Brigstock Ct'
    expect(screen.getAllByText(label).length).toBe(3) // the commission line and the two job-tied fixes
    expect(document.body.textContent).not.toMatch(/Charlotte|28269|USA/)
    const pills = Array.from(document.querySelectorAll('li span')).map((e) => e.textContent)
    expect(pills).toEqual(expect.arrayContaining(['Commission', 'Withholding', 'Fix']))
    expect(screen.getAllByText('Withholding')).toHaveLength(1)
    expect(screen.getAllByText('Fix')).toHaveLength(2) // the job-less fix only (its pill and its text)
  })

  it('By job: a job-tied fix and withholding sit under their job with the same pill words, and the job total is the sum of all its lines', async () => {
    const db = build()
    const jobs = db.tables.production_jobs as Array<Record<string, unknown>>
    jobs[0].customer_id = 'cu1'
    jobs[0].address_text = '9917 Brigstock Ct, Charlotte, NC 28269, USA'
    jobs[1].customer_id = 'cu2'
    jobs[1].address_text = '5 Oak Dr, Concord, NC 28027'
    db.tables.customers = [{ id: 'cu1', org_id: ORG, name: 'Jane Smith' }, { id: 'cu2', org_id: ORG, name: 'Carann Brown' }] as never
    const week = await loadPayWeek(db.client, ORG, NOW)
    await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'a', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    const adj = (id: string, amount: number, job: string | null) => ({ id, org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', amount, reason: 'typed', kind: 'fix', status: 'applied', job_id: job })
    ;(db.tables.payroll_adjustments ??= [] as never)
    ;(db.tables.payroll_adjustments as Array<Record<string, unknown>>).push(adj('f1', -226.02, 'j1'), adj('f2', 315.45, 'j2'), adj('f3', 5, null))
    const locked = await loadPayWeek(db.client, ORG, NOW, week.period.id)

    const j1 = locked.jobs.find((j) => j.jobId === 'j1')!
    const j2 = locked.jobs.find((j) => j.jobId === 'j2')!
    expect(j1.paid.map((x) => [x.roleLabel, x.amount]).filter(([l]) => l === 'Withholding')).toEqual([['Withholding', -226.02]])
    expect(j2.paid.some((x) => x.roleLabel === 'Commission' && x.amount === 315.45)).toBe(true)
    for (const j of [j1, j2]) expect(Math.round(j.paid.reduce((a, x) => a + x.amount, 0) * 100) / 100).toBe(j.total)
    expect(locked.jobs.flatMap((j) => j.paid).some((x) => x.amount === 5)).toBe(false) // job-less fixes are not under a job

    global.fetch = jest.fn(async () => ({ ok: true, json: async () => JSON.parse(JSON.stringify({ ...locked, viewer: { canApprove: false, canEditSchedule: false } })) })) as never
    render(<PayWeekClient />)
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /By job/ }), { button: 0 })
    fireEvent.click(screen.getByRole('tab', { name: /By job/ }))
    await screen.findByText('Job 26-0150')
    expect(screen.getByText(/Carann Brown · 5 Oak Dr · sale amount/)).toBeTruthy()
    expect(screen.getByText(/Jane Smith · 9917 Brigstock Ct · sale amount/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Charlotte|28269/)
  })

  it('the one pay-type rule', () => {
    const w = (amount: number, jobId: string | null) => adjustmentPayTypeLabel({ kind: 'fix', jobId, amount }, {})
    expect([w(10, 'j'), w(-10, 'j'), w(10, null), w(-10, null)]).toEqual(['Commission', 'Withholding', 'Adjustment', 'Correction'])
    expect(adjustmentPayTypeLabel({ kind: 'advance_recovery', jobId: 'j', amount: -5 }, {})).toBe('Advance Repaid')
  })
})
