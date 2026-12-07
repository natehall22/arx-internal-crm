/** @jest-environment node */
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: jest.fn(async () => '2026-12-07') }))

import { compPlanWriteError, loadSalesOnDate, setTeamOverrideRate } from '@/lib/comp-plan-team-override'

type Rows = Record<string, unknown>
/** A tiny query-builder fake: records filters and inserts, answers per table. */
function fakeClient(answers: Record<string, { data: unknown; error?: unknown }>) {
  const calls: Array<{ table: string; op: string; filters: Array<[string, string, unknown]>; values?: Rows }> = []
  const from = (table: string) => {
    const call = { table, op: 'select', filters: [] as Array<[string, string, unknown]>, values: undefined as Rows | undefined }
    calls.push(call)
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'lte', 'gte', 'order', 'limit']) {
      b[m] = (col: string, val: unknown) => {
        if (m !== 'select' && m !== 'order' && m !== 'limit') call.filters.push([m, col, val])
        return b
      }
    }
    b.insert = (values: Rows) => {
      call.op = 'insert'
      call.values = values
      return Promise.resolve(answers[`${table}:insert`] ?? { data: null, error: null })
    }
    b.maybeSingle = () => Promise.resolve(answers[table] ?? { data: null, error: null })
    b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answers[table] ?? { data: [], error: null }).then(res, rej)
    return b
  }
  return { client: { from } as never, calls }
}

const input = { orgId: 'org-1', planId: 'plan-1', lane: 'closer', rate: 1.5, effectiveFrom: '2026-12-07', byUserId: 'admin-1', reason: 'Raised' }

describe('setTeamOverrideRate', () => {
  it('adds one rate version from the date, company-scoped, with who and why', async () => {
    const { client, calls } = fakeClient({ comp_plans: { data: { id: 'plan-1', is_active: true } }, management_comp_overlay_plan_versions: { data: [{ override_percent: '1.00', effective_from: '2026-10-23' }] } })
    expect(await setTeamOverrideRate(client, input)).toEqual({ ok: true, changed: true })
    const ins = calls.find((c) => c.op === 'insert')!
    expect(ins.values).toEqual({ org_id: 'org-1', comp_plan_id: 'plan-1', lane: 'closer', override_percent: 1.5, effective_from: '2026-12-07', created_by_user_id: 'admin-1', change_reason: 'Raised' })
    for (const c of calls.filter((x) => x.op !== 'insert')) expect(c.filters).toContainEqual(['eq', 'org_id', 'org-1'])
  })

  it('same rate already in force = nothing written', async () => {
    const { client, calls } = fakeClient({ comp_plans: { data: { id: 'plan-1', is_active: true } }, management_comp_overlay_plan_versions: { data: [{ override_percent: '1.50', effective_from: '2026-10-23' }] } })
    expect(await setTeamOverrideRate(client, input)).toEqual({ ok: true, changed: false })
    expect(calls.some((c) => c.op === 'insert')).toBe(false)
  })

  it('refuses the past, no reason, a typo rate, another lane, a turned-off or unknown plan, and a second change the same day', async () => {
    const ok = { comp_plans: { data: { id: 'plan-1', is_active: true } }, management_comp_overlay_plan_versions: { data: [] } }
    expect(await setTeamOverrideRate(fakeClient(ok).client, { ...input, effectiveFrom: '2026-12-06' })).toMatchObject({ ok: false, status: 400 })
    expect(await setTeamOverrideRate(fakeClient(ok).client, { ...input, reason: ' ' })).toMatchObject({ ok: false, status: 400 })
    expect(await setTeamOverrideRate(fakeClient(ok).client, { ...input, rate: 30 })).toMatchObject({ ok: false, status: 400 })
    expect(await setTeamOverrideRate(fakeClient(ok).client, { ...input, lane: 'other' })).toMatchObject({ ok: false, status: 400 })
    expect(await setTeamOverrideRate(fakeClient({ comp_plans: { data: { id: 'plan-1', is_active: false } } }).client, input)).toMatchObject({ ok: false, status: 404 })
    expect(await setTeamOverrideRate(fakeClient({ comp_plans: { data: null } }).client, input)).toMatchObject({ ok: false, status: 404 })
    const sameDay = { ...ok, management_comp_overlay_plan_versions: { data: [{ override_percent: '1.00', effective_from: '2026-12-07' }] } }
    expect(await setTeamOverrideRate(fakeClient(sameDay).client, input)).toMatchObject({ ok: false, status: 409, code: 'same_day' })
  })
})

describe('loadSalesOnDate', () => {
  it('finds jobs sold that day crediting the person as salesperson, deal setter or deal owner (cancelled excluded by the query)', async () => {
    const { client, calls } = fakeClient({
      production_jobs: { data: [
        { id: 'j1', job_number: '101', salesperson_id: 'cam', project_id: 'p1', sale_date: '2026-12-07' },
        { id: 'j2', job_number: '102', salesperson_id: 'tim', project_id: 'p2', sale_date: '2026-12-07' },
      ] },
      projects: { data: [{ id: 'p1', opportunity_id: 'o1' }, { id: 'p2', opportunity_id: 'o2' }] },
      opportunities: { data: [{ id: 'o1', owner_user_id: 'cam', setter_user_id: null }, { id: 'o2', owner_user_id: 'tim', setter_user_id: 'jason' }] },
    })
    expect(await loadSalesOnDate(client, 'org-1', ['cam', 'jason'], '2026-12-07')).toEqual([
      { jobId: 'j1', jobNumber: '101', userId: 'cam' },
      { jobId: 'j2', jobNumber: '102', userId: 'jason' },
    ])
    expect(calls[0].filters).toEqual(expect.arrayContaining([['eq', 'org_id', 'org-1'], ['eq', 'sale_date', '2026-12-07'], ['neq', 'status', 'cancelled']]))
  })
})

describe('compPlanWriteError', () => {
  it('names the database update the old functions still need, and nothing else', () => {
    expect(compPlanWriteError('primary comp-plan changes must start after today')).toMatchObject({ needsUpdate: true })
    expect(compPlanWriteError('active management overlay plan not found', { planPurpose: 'primary' })).toMatchObject({ needsUpdate: true })
    expect(compPlanWriteError('active management overlay plan not found', { planPurpose: 'management_overlay' })).toMatchObject({ needsUpdate: false, message: expect.stringMatching(/turned off/) })
    expect(compPlanWriteError('future primary comp-plan assignment not found', { undo: true })).toMatchObject({ needsUpdate: true })
    expect(compPlanWriteError({ message: 'conflicting key value violates exclusion constraint', code: '23P01' }).message).toMatch(/Refresh and try again/)
    expect(compPlanWriteError('management overlay assignments may only be cancelled or end-dated through audited payroll operations').message).toMatch(/already changed today/)
    expect(compPlanWriteError('pay for today is already settled').message).toMatch(/already approved/)
    // The database's own plain sentences pass through untouched.
    for (const m of ['Quinn Rep has another plan starting Dec 9. Cancel that one first.', 'This was ended after it started. End the old plan instead.', 'Someone is on this rate from Dec 12. Undo that first.']) {
      expect(compPlanWriteError({ message: m, code: 'P0001' }).message).toBe(m)
    }
    expect(compPlanWriteError('overlay recipient has no direct reports on the effective date').message).toMatch(/Nobody reports/)
    expect(compPlanWriteError('something else')).toEqual({ message: 'something else', needsUpdate: false })
  })
})
