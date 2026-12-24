/** @jest-environment node */
/** Reports follow the closers' own-records rule (owner, 2026-12-22): a grant never opens another rep's rows or a company-wide report. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Profile = { id: string; org_id: string; role: string; is_super_admin?: boolean; category_limit: null; custom_role_id: string | null }
let profile: Profile
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: profile.id }, profile })) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
const loadForecastRows = jest.fn(async (..._a: unknown[]) => { throw new Error('company read') })
jest.mock('@/lib/forecast-rows', () => ({ ...jest.requireActual('@/lib/forecast-rows'), loadForecastRows: (...a: unknown[]) => loadForecastRows(...a) }))

import { GET as forecastGET } from '@/app/api/reports/forecast/route'
import { GET as idsGET } from '@/app/api/reports/forecast/ids/route'
import { GET as runGET, POST as runPOST } from '@/app/api/reports/run/route'
import { DATASETS } from '@/lib/reporting/catalog'

const GRANTS = ['reports:view_all', 'reports:financials', 'reports:export', 'jobs:view']
const person = (id: string, role: string, over: Partial<Profile> = {}): Profile => ({ id, org_id: 'o1', role, category_limit: null, custom_role_id: null, ...over })
const CLOSERS: Array<[string, Profile]> = [
  ['closer with every report grant', person('a', 'closer')],
  ['sales_rep with an office custom role', person('a2', 'sales_rep', { custom_role_id: 'cr' })],
]
const OTHERS: Array<[string, Profile]> = [
  ['admin', person('adm', 'admin')],
  ['operations with financials', person('ops', 'operations')],
  ['sales manager with the grants', person('mgr', 'sales_manager')],
  ['super admin whose role is sales_rep', person('own', 'sales_rep', { is_super_admin: true })],
]
const req = (path: string, body?: unknown) => {
  const { NextRequest } = jest.requireActual('next/server') as typeof import('next/server')
  return new NextRequest(`https://crm.example${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : {})
}
const run = (dataset: string) => runPOST(req('/api/reports/run', { spec: { dataset, mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [] } }))

beforeEach(() => {
  loadForecastRows.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = createFakeDb({
    orgs: [{ id: 'o1', timezone: 'America/New_York', settings: {} }],
    custom_roles: [{ id: 'cr', org_id: 'o1', name: 'Office', display_name: 'Office' }],
    role_permissions: GRANTS.map((name) => ({ role_id: 'cr', permission: { name } })),
    user_permissions: ['a', 'ops', 'mgr', 'own'].flatMap((user_id) => GRANTS.map((name) => ({ user_id, permission: { name } }))),
    rpt_sales: ['a', 'a2', 'b', 'b'].map((closer_user_id, i) => ({ id: `s${i}`, contract_id: `s${i}`, org_id: 'o1', closer_user_id, signed_at: '2026-12-01T12:00:00Z', amount: 100 })),
    rpt_payroll_lines: [{ id: 'p1', org_id: 'o1', scheduled_pay_date: '2026-12-01' }],
  })
})

describe.each(CLOSERS)('%s', (_l, p) => {
  beforeEach(() => { profile = p })
  it('Forecast and the list behind a row: 404, nothing read; neither tab nor Labor hours offered', async () => {
    expect((await forecastGET(req('/api/reports/forecast'))).status).toBe(404)
    expect((await idsGET(req('/api/reports/forecast/ids?row=insurance'))).status).toBe(404)
    expect(loadForecastRows).not.toHaveBeenCalled()
    expect(await (await runGET()).json()).toMatchObject({ forecast: false, labor: false, scope: 'own' })
  })
  it('a report counts their rows only, even with "view all reports"', async () => {
    const res = await run('sales')
    expect(res.status).toBe(200)
    expect((await res.json()).result.summary.value).toBe(1)
  })
  it('every report that names no owner is refused, and not offered', async () => {
    const keys = (await (await runGET()).json()).datasets.map((d: { key: string }) => d.key)
    const company = Object.values(DATASETS).filter((d) => !d.ownerColumn)
    expect(company.map((d) => d.key)).toEqual(expect.arrayContaining(['payroll_lines', 'payments', 'revenue']))
    for (const d of company) {
      expect(keys).not.toContain(d.key)
      expect((await run(d.key)).status).toBe(403)
    }
  })
})

describe.each(OTHERS)('%s loses nothing', (_l, p) => {
  beforeEach(() => { profile = p })
  it('Forecast is read and offered; reports cover the company', async () => {
    await forecastGET(req('/api/reports/forecast'))
    expect(loadForecastRows).toHaveBeenCalledTimes(1)
    expect(await (await runGET()).json()).toMatchObject({ forecast: true, scope: 'all' })
    expect((await (await run('sales')).json()).result.summary.value).toBe(4)
    expect((await run('payroll_lines')).status).toBe(200)
  })
})

it('scheduled reports read is_super_admin, so an owner with a closer role is not cut to their own rows', () => {
  const src = (jest.requireActual('fs') as typeof import('fs')).readFileSync('lib/reporting/scheduled.ts', 'utf8')
  expect(src.match(/'id, org_id, role, is_super_admin,/g)).toHaveLength(2)
})
