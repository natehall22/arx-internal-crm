import { loadForecastRows } from '@/lib/forecast-rows'

type Row = Record<string, unknown>
// A tiny in-memory client: select + eq/in/not/gte/lt/neq/order/range, enough for the loader.
function fakeClient(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? []
      let single = false
      const b: any = {
        select: () => b,
        eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), b),
        neq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] !== v)), b),
        in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), b),
        not: (c: string, op: string) => ((rows = rows.filter((r) => (op === 'is' ? r[c] != null : true))), b),
        gte: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) >= v)), b),
        lt: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) < v)), b),
        order: () => b,
        range: (a: number, z: number) => ((rows = rows.slice(a, z + 1)), b),
        maybeSingle: () => ((single = true), b),
        then: (ok: (v: unknown) => unknown) => ok({ data: single ? rows[0] ?? null : rows, error: null }),
      }
      return b
    },
  } as any
}
const ORG = 'org1'
const base = (o: Row) => ({ org_id: ORG, ...o })

describe('loadForecastRows with ARX-like data', () => {
  const NOW = new Date('2026-12-04T15:00:00Z')
  const tables: Record<string, Row[]> = {
    orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
    production_jobs: [
      base({ id: 'j1', project_id: 'p1', customer_id: null, status: 'collected', job_source: 'retail', sale_amount: 16000, sale_date: '2026-11-20' }),
      base({ id: 'j2', project_id: 'p2', customer_id: null, status: 'collected', job_source: 'retail', sale_amount: 12000, sale_date: '2026-10-02' }),
      base({ id: 'j3', project_id: null, customer_id: null, status: 'cancelled', job_source: 'retail', sale_amount: 9000, sale_date: '2026-11-01' }),
    ],
    // p1 backs a WON insurance deal whose job is retail + collected (the ARX shape)
    projects: [base({ id: 'p1', opportunity_id: 'oWon', contract_sent_at: null }), base({ id: 'p2', opportunity_id: null, contract_sent_at: null }), base({ id: 'p3', opportunity_id: 'oSent', contract_sent_at: '2026-11-01' })],
    opportunities: [
      base({ id: 'oWon', status: 'won', job_source: 'insurance', insurance_stage: 'contingency_signed', estimated_value: null, inspection_outcome: null, customer_id: null, lead_id: null }),
      base({ id: 'oStamp', status: 'in_progress', job_source: 'insurance', insurance_stage: null, estimated_value: null, inspection_outcome: null, customer_id: null, lead_id: null }),
      base({ id: 'oReal', status: 'in_progress', job_source: 'insurance', insurance_stage: 'claim_filed', estimated_value: null, inspection_outcome: null, customer_id: null, lead_id: null }),
      base({ id: 'oSent', status: 'open', job_source: 'retail', insurance_stage: null, estimated_value: null, inspection_outcome: null, customer_id: null, lead_id: null }),
    ],
    scheduled_appointments: [],
    leads: [], customers: [],
  }
  it('counts collected sales as Signed, with the company quarter (bug a)', async () => {
    const { rows, bounds } = await loadForecastRows(fakeClient(tables), ORG, 'quarter', NOW)
    expect(bounds.startYmd).toBe('2026-10-01')
    expect(rows.get('retail_signed')!.jobs.map((j) => j.id).sort()).toEqual(['j1', 'j2'])
  })
  it('a won insurance deal whose sale is already a (collected, retail) job is not counted again (bug b)', async () => {
    const { rows } = await loadForecastRows(fakeClient(tables), ORG, 'quarter', NOW)
    const insDeals = Array.from(rows.values()).filter((r) => r.key.startsWith('ins_')).flatMap((r) => r.deals.map((d) => d.id))
    expect(insDeals).toEqual(['oReal'])
    expect(rows.get('retail_contract_sent')!.deals.map((d) => d.id)).toEqual(['oSent'])
  })
})
