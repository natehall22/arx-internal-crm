/** Claim reports: the datasets wait for their migration, are hidden when the insurance switch is off, and keep money behind reports:financials. */
import { readFileSync } from 'fs'
import { join } from 'path'

import { resolveOrgProfile } from '@/lib/org-profile'
import { DATASETS } from '@/lib/reporting/catalog'
import { offeredDatasets, offeredTemplates } from '@/lib/reporting/offered'
import { parseSpec } from '@/lib/reporting/report-spec'
import { ReportAccessError, runReport, type ReportContext } from '@/lib/reporting/run'
import { specTouchesFinancials, templateByKey } from '@/lib/reporting/templates'

const features = resolveOrgProfile({}).features
const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({ orgId: 'org-1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null, features, ...over })
const KEYS = ['claims-by-stage', 'insurer-money-outstanding', 'days-in-claim-stage', 'supplements-requested-vs-approved']
const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612010131_rpt_insurance_claims.sql'), 'utf8')

function fakeAdmin() {
  const calls: string[] = []
  const q: Record<string, any> = {}
  for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'gt', 'neq', 'ilike', 'order']) q[m] = (...a: unknown[]) => { calls.push(`${m}:${a[0]}${m === 'eq' ? '=' + a[1] : ''}`); return q }
  q.range = async () => ({ data: [], error: null })
  return { admin: { from: (v: string) => { calls.push(`from:${v}`); return q } } as any, calls }
}

describe('claim report datasets', () => {
  it('are valid specs, and every column the catalog names is in the view', () => {
    for (const k of KEYS) expect(parseSpec(templateByKey(k)!.spec).ok).toBe(true)
    for (const [key, view] of [['insurance_claims', 'rpt_insurance_claims'], ['insurance_stage_history', 'rpt_insurance_stage_history']] as const) {
      const ds = DATASETS[key]
      expect(ds.view).toBe(view)
      const body = sql.slice(sql.indexOf(`view public.${view}`)).split(/create or replace view/i)[0]
      for (const col of [ds.idColumn, ds.dateColumn, ...(ds.columns ?? []).map((c) => c.key)]) expect(body).toMatch(new RegExp(`\\b${col}\\b`))
    }
  })
  it('wait for the migration: not offered, not runnable while the view is pending', async () => {
    expect(DATASETS.insurance_claims.viewPending).toBe(true)
    expect(offeredDatasets(ctx()).map((d) => d.key)).not.toContain('insurance_claims')
    await expect(runReport(fakeAdmin().admin, ctx(), templateByKey('claims-by-stage')!.spec)).rejects.toBeInstanceOf(ReportAccessError)
  })
  describe('once the view is applied', () => {
    beforeAll(() => { DATASETS.insurance_claims.viewPending = false; DATASETS.insurance_stage_history.viewPending = false })
    afterAll(() => { DATASETS.insurance_claims.viewPending = true; DATASETS.insurance_stage_history.viewPending = true })
    it('are hidden when the insurance switch is off (ARX-unchanged for a company that never had it)', () => {
      const off = ctx({ features: { ...features, insurance: false } })
      expect(offeredDatasets(off).map((d) => d.key)).not.toEqual(expect.arrayContaining(['insurance_claims']))
      expect(offeredTemplates(off).map((t) => t.key).filter((k) => KEYS.includes(k))).toEqual([])
      expect(offeredTemplates(ctx()).map((t) => t.key)).toEqual(expect.arrayContaining(KEYS))
    })
    it('keep money behind reports:financials, while stage counts and days stay open', async () => {
      expect(specTouchesFinancials(templateByKey('claims-by-stage')!.spec)).toBe(false)
      expect(specTouchesFinancials(templateByKey('days-in-claim-stage')!.spec)).toBe(false)
      for (const k of ['insurer-money-outstanding', 'supplements-requested-vs-approved']) expect(templateByKey(k)!.finance).toBe(true)
      const noFin = ctx({ finance: false })
      const keys = offeredTemplates(noFin).map((t) => t.key)
      expect(keys).toEqual(expect.arrayContaining(['claims-by-stage', 'days-in-claim-stage']))
      expect(keys).not.toContain('insurer-money-outstanding')
      await expect(runReport(fakeAdmin().admin, noFin, templateByKey('insurer-money-outstanding')!.spec)).rejects.toBeInstanceOf(ReportAccessError)
    })
    it('reads only its own company', async () => {
      const { admin, calls } = fakeAdmin()
      await runReport(admin, ctx(), templateByKey('claims-by-stage')!.spec)
      expect(calls).toContain('from:rpt_insurance_claims')
      expect(calls).toContain('eq:org_id=org-1')
    })
  })
})
