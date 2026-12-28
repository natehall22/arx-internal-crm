/** @jest-environment node */
/** Who may see job labor: job board only (field roles have none), time clock on, report refused to category-limited people; dollars only with reports:financials. */
const requireAuthApi = jest.fn()
const resolveOpsAccess = jest.fn()
const loadOrgFeatures = jest.fn()
const jobHiddenFrom = jest.fn(async () => false)
jest.mock('@/lib/auth', () => ({ requireAuthApi: () => requireAuthApi() }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: (...a: unknown[]) => resolveOpsAccess(...a) }))
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: (...a: unknown[]) => loadOrgFeatures(...a) }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: (...a: unknown[]) => (jobHiddenFrom as unknown as (...x: unknown[]) => Promise<boolean>)(...a) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))

import { laborGate } from '@/lib/job-labor-access'
import { excelCsvCell } from '@/lib/csv'
import { jobRevenueDollars, NO_INVOICE_FACTS } from '@/lib/job-invoice-tax'

const perms = (names: string[], full = false) => ({ fullAccess: full, permissionNames: new Set(names), denied: new Set<string>() })
beforeEach(() => {
  requireAuthApi.mockResolvedValue({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'operations' } })
  loadOrgFeatures.mockResolvedValue({ timeTracking: true })
  jobHiddenFrom.mockResolvedValue(false)
})

describe('laborGate', () => {
  it('401 when signed out', async () => {
    requireAuthApi.mockRejectedValue(new Error('no'))
    const g = await laborGate()
    expect(g.ok).toBe(false)
    if (!g.ok) expect(g.res.status).toBe(401)
  })
  it('403 without the job board (field roles: stripped before any grant)', async () => {
    resolveOpsAccess.mockResolvedValue({ canJobBoard: false, permissions: perms(['reports:financials']) })
    const g = await laborGate('j1')
    expect(g.ok).toBe(false)
    if (!g.ok) expect(g.res.status).toBe(403)
  })
  it('404 when the time clock is off (ARX)', async () => {
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: perms([]) })
    loadOrgFeatures.mockResolvedValue({ timeTracking: false })
    const g = await laborGate('j1')
    if (!g.ok) expect(g.res.status).toBe(404)
    expect(g.ok).toBe(false)
  })
  it('404 for a job outside the person’s categories; report refused to a category-limited person', async () => {
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: perms([]) })
    jobHiddenFrom.mockResolvedValue(true)
    const g = await laborGate('j1')
    if (!g.ok) expect(g.res.status).toBe(404)
    requireAuthApi.mockResolvedValue({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'operations', category_limit: ['residential'] } })
    const r = await laborGate()
    if (!r.ok) expect(r.res.status).toBe(403)
    expect(r.ok).toBe(false)
  })
  it('a closer with the job board: no company report, their own job still opens', async () => {
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: perms(['jobs:view', 'reports:financials']) })
    requireAuthApi.mockResolvedValue({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'sales_rep' } })
    const r = await laborGate()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.res.status).toBe(403)
    expect((await laborGate('j1')).ok).toBe(true)
  })
  it('dollars only with reports:financials (and not when switched off)', async () => {
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: perms([]) })
    let g = await laborGate()
    expect(g.ok && g.c.withMoney).toBe(false)
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: perms(['reports:financials']) })
    g = await laborGate()
    expect(g.ok && g.c.withMoney).toBe(true)
    resolveOpsAccess.mockResolvedValue({ canJobBoard: true, permissions: { ...perms([], true), denied: new Set(['reports:financials']) } })
    g = await laborGate()
    expect(g.ok && g.c.withMoney).toBe(false)
  })
})

describe('shared helpers', () => {
  it('excelCsvCell guards formulas, leaves numbers and phones alone, quotes commas', () => {
    expect(excelCsvCell('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(excelCsvCell('-1.5')).toBe('-1.5')
    expect(excelCsvCell(-2)).toBe('-2')
    expect(excelCsvCell('+1 704 555 0100')).toBe('+1 704 555 0100')
    expect(excelCsvCell('Steve 3 h, Ana 3 h')).toBe('"Steve 3 h, Ana 3 h"')
    expect(excelCsvCell(null)).toBe('')
  })
  it('jobRevenueDollars: T&M = issued before tax; else contract + issued lot extras', () => {
    expect(jobRevenueDollars('2400', NO_INVOICE_FACTS, 0)).toBe(2400)
    expect(jobRevenueDollars(null, { ...NO_INVOICE_FACTS, lotExtrasPreTaxCents: 15000 }, 0)).toBe(150)
    expect(jobRevenueDollars(9999, { ...NO_INVOICE_FACTS, timeAndMaterials: true, issuedPreTaxCents: 50000 }, 0)).toBe(500)
  })
})
