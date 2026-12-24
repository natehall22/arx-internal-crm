import { readFileSync } from 'fs'
import { join } from 'path'

import {
  buildForecastRows,
  dealStepMoney,
  forecastBounds,
  forecastRowHref,
  insuranceStageMoney,
  isForecastRowKey,
  isJobRowKey,
  rowListIds,
  type ForecastDeal,
  type ForecastInputs,
  type ForecastJob,
} from '@/lib/forecast-rows'
import { SOLD_JOB_STATUSES } from '@/lib/job-status'

const bounds = { startYmd: '2026-10-01', endYmd: '2026-12-31', label: 'Q4 2026' }
const job = (o: Partial<ForecastJob> & { id: string }): ForecastJob => ({
  project_id: null, opportunity_id: null, status: 'sold', job_source: 'retail', sale_amount: 10000, sale_date: '2026-11-15', insurance_stage: null,
  acv_amount: null, depreciation_amount: null, supplement_amount: null, category: null, ...o,
})
const deal = (o: Partial<ForecastDeal> & { id: string }): ForecastDeal => ({
  status: 'open', job_source: 'retail', insurance_stage: null, estimated_value: null, inspection_outcome: null, category: null, hasJob: false, ...o,
})
const inputs = (o: Partial<ForecastInputs>): ForecastInputs => ({
  commercialOn: false, bounds, jobs: [], deals: [], contractSentDealIds: new Set(), scheduledDealIds: new Set(), ...o,
})
const ids = (rows: ReturnType<typeof buildForecastRows>, key: string) => ({ j: rows.get(key)?.jobs.map((x) => x.id) ?? [], d: rows.get(key)?.deals.map((x) => x.id) ?? [] })

describe('forecast rows: retail', () => {
  const rows = buildForecastRows(inputs({
    jobs: [
      job({ id: 'sold' }), job({ id: 'collected', status: 'collected' }), job({ id: 'hold', status: 'on_hold' }),
      job({ id: 'cancelled', status: 'cancelled' }), job({ id: 'old', sale_date: '2026-09-30' }), job({ id: 'late', sale_date: '2027-01-01' }),
      job({ id: 'ins', job_source: 'insurance', status: 'collected' }),
    ],
    deals: [
      deal({ id: 'sent', status: 'in_progress', inspection_outcome: 'moving_to_close' }),
      deal({ id: 'ran', status: 'in_progress' }),
      deal({ id: 'sched' }),
      deal({ id: 'insDeal', job_source: 'insurance', status: 'in_progress', insurance_stage: 'claim_filed' }),
      deal({ id: 'dup', status: 'in_progress' }),
    ],
    contractSentDealIds: new Set(['sent', 'insDeal']),
    scheduledDealIds: new Set(['sched', 'insDeal', 'dup']),
  }))
  it('Signed counts every sold status incl. collected (bug a) but never cancelled, and only inside the period', () => {
    expect(ids(rows, 'retail_signed').j.sort()).toEqual(['collected', 'hold', 'sold'])
    expect(SOLD_JOB_STATUSES).toContain('collected')
    expect(SOLD_JOB_STATUSES).not.toContain('cancelled')
  })
  it('contract sent / ran pending / scheduled use the deal rules and leave insurance deals to the insurance card', () => {
    expect(ids(rows, 'retail_contract_sent').d).toEqual(['sent'])
    expect(ids(rows, 'retail_ran_pending').d.sort()).toEqual(['dup', 'ran'])
    expect(ids(rows, 'retail_scheduled').d.sort()).toEqual(['dup', 'sched'])
  })
  it('list ids are exactly the counted records', () => {
    expect(rowListIds(rows, 'retail_signed').jobIds.sort()).toEqual(['collected', 'hold', 'sold'])
    expect(rowListIds(rows, 'retail_contract_sent').dealIds).toEqual(['sent'])
  })
  it('money: probabilities unchanged', () => {
    const m = dealStepMoney('contract_sent', rows.get('retail_contract_sent')!, 10000)
    expect(m).toEqual({ count: 1, expectedRevenue: 6500, lockedRevenue: 0 })
    expect(dealStepMoney('scheduled', rows.get('retail_scheduled')!, 10000).expectedRevenue).toBeCloseTo(2 * 10000 * 0.2)
    expect(dealStepMoney('signed', rows.get('retail_signed')!, 10000).expectedRevenue).toBe(30000)
  })
})

describe('forecast rows: inspection scheduled', () => {
  const rows = buildForecastRows(inputs({
    deals: [deal({ id: 'open' }), deal({ id: 'won', status: 'won' }), deal({ id: 'lost', status: 'lost' }), deal({ id: 'prog', status: 'in_progress', inspection_outcome: 'x' })],
    scheduledDealIds: new Set(['open', 'won', 'lost', 'prog']),
    unlinkedScheduled: 3,
  }))
  it('only open deals; won and lost deals with a booked inspection are not pipeline', () => {
    expect(ids(rows, 'retail_scheduled').d.sort()).toEqual(['open', 'prog'])
  })
  it('appointments with no deal record keep counting (count-only line), valued as before', () => {
    const m = dealStepMoney('scheduled', rows.get('retail_scheduled')!, 10000)
    expect(m.count).toBe(5)
    expect(m.expectedRevenue).toBeCloseTo(5 * 10000 * 0.2)
    expect(rowListIds(rows, 'retail_scheduled')).toMatchObject({ dealIds: expect.any(Array), unlinkedAppointments: 3 })
    expect(rowListIds(rows, 'retail_scheduled').dealIds.sort()).toEqual(['open', 'prog'])
  })
})

describe('forecast rows: insurance (bug b + stage rule)', () => {
  const rows = buildForecastRows(inputs({
    jobs: [job({ id: 'jobA', job_source: 'insurance', status: 'in_progress', insurance_stage: 'claim_filed', opportunity_id: 'oA' }), job({ id: 'noStage', job_source: 'insurance', status: 'sold' }), job({ id: 'done', job_source: 'insurance', status: 'collected', insurance_stage: 'fully_collected' })],
    deals: [
      deal({ id: 'wonWithRetailJob', job_source: 'insurance', status: 'won', insurance_stage: 'contingency_signed', hasJob: true }),
      deal({ id: 'wonNoJob', job_source: 'insurance', status: 'won', insurance_stage: 'contingency_signed' }),
      deal({ id: 'lead', job_source: 'insurance', status: 'in_progress', insurance_stage: null }),
      deal({ id: 'signed', job_source: 'insurance', status: 'in_progress', insurance_stage: 'contingency_signed' }),
      deal({ id: 'lost', job_source: 'insurance', status: 'lost', insurance_stage: 'claim_filed' }),
    ],
  }))
  it('a won deal that has ANY production job is not pipeline again', () => {
    expect(ids(rows, 'ins_contingency_signed').d).toEqual(['wonNoJob', 'signed'])
  })
  it('a NULL stage is an insurance lead: in no insurance row', () => {
    const all = Array.from(rows.values()).filter((r) => r.key.startsWith('ins_')).flatMap((r) => r.deals.map((d) => d.id))
    expect(all).not.toContain('lead')
    expect(all).not.toContain('lost')
  })
  it('an insurance job with no stage still reads as the first stage; collected jobs are out', () => {
    expect(ids(rows, 'ins_contingency_signed').j).toEqual(['noStage'])
    expect(ids(rows, 'ins_claim_filed').j).toEqual(['jobA'])
    expect(rows.get('ins_fully_collected')).toBeUndefined()
  })
  it('the header list = every insurance row; a job counts as its deal', () => {
    const r = rowListIds(rows, 'insurance')
    expect(r.dealIds.sort()).toEqual(['oA', 'signed', 'wonNoJob'])
    expect(r.jobIds.sort()).toEqual(['jobA', 'noStage'])
    expect(r.unlinkedJobs).toBe(1)
  })
  it('money keeps the stage probability', () => {
    const m = insuranceStageMoney('contingency_signed', rows.get('ins_contingency_signed')!, 10000)
    expect(m.count).toBe(3)
    expect(m.expectedRevenue).toBeCloseTo((10000 + 10000 + 10000) * 0.35)
  })
})

describe('forecast rows: commercial split', () => {
  const rows = buildForecastRows(inputs({
    commercialOn: true,
    jobs: [job({ id: 'cj', category: 'commercial' }), job({ id: 'rj' }), job({ id: 'cIns', job_source: 'insurance', status: 'in_progress', category: 'commercial' })],
    deals: [
      deal({ id: 'cd', status: 'in_progress', category: 'commercial' }), deal({ id: 'rd', status: 'in_progress' }),
      deal({ id: 'cIns', job_source: 'insurance', status: 'in_progress', insurance_stage: 'claim_filed', category: 'commercial' }),
    ],
    contractSentDealIds: new Set(['cd', 'rd', 'cIns']),
    scheduledDealIds: new Set(['cd', 'rd']),
  }))
  it('commercial work is taken OUT of retail and insurance so nothing counts twice', () => {
    expect(ids(rows, 'commercial_signed').j.sort()).toEqual(['cIns', 'cj'])
    expect(ids(rows, 'retail_signed').j).toEqual(['rj'])
    expect(ids(rows, 'commercial_contract_sent').d.sort()).toEqual(['cIns', 'cd'])
    expect(ids(rows, 'retail_contract_sent').d).toEqual(['rd'])
    expect(ids(rows, 'commercial_scheduled').d).toEqual(['cd'])
    expect(ids(rows, 'ins_claim_filed')).toEqual({ j: [], d: [] })
    expect(ids(rows, 'ins_contingency_signed').j).toEqual([])
    // every job / deal sits in exactly one of retail / insurance / commercial
    const buckets = (id: string, kind: 'jobs' | 'deals') =>
      Array.from(rows.values()).filter((r) => r[kind].some((x) => x.id === id)).map((r) => r.key.split('_')[0])
    expect(new Set(buckets('cd', 'deals')).size).toBe(1)
    expect(buckets('cIns', 'deals').every((b) => b === 'commercial')).toBe(true)
    expect(buckets('cIns', 'jobs').every((b) => b === 'commercial')).toBe(true)
  })
  it('with the commercial category off nothing is split out', () => {
    const off = buildForecastRows(inputs({ commercialOn: false, jobs: [job({ id: 'cj', category: 'commercial' })] }))
    expect(ids(off, 'retail_signed').j).toEqual(['cj'])
    expect(ids(off, 'commercial_signed').j).toEqual([])
  })
})

describe('forecast period: the company calendar, not UTC', () => {
  it('quarter / month / year bounds from the company day', () => {
    expect(forecastBounds('quarter', '2026-12-04')).toMatchObject({ startYmd: '2026-10-01', endYmd: '2026-12-31', label: 'Q4 2026' })
    expect(forecastBounds('month', '2026-02-10')).toMatchObject({ startYmd: '2026-02-01', endYmd: '2026-02-28', label: 'February 2026' })
    expect(forecastBounds('year', '2026-12-31')).toMatchObject({ startYmd: '2026-01-01', endYmd: '2026-12-31' })
  })
  it('the last evening of a quarter in a US zone is still that quarter (UTC would already be the next one)', () => {
    // 2026-12-31 22:00 New York = 2027-01-01 03:00 UTC. The company day is 12-31.
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date('2027-01-01T03:00:00Z'))
    expect(forecastBounds('quarter', ymd).label).toBe('Q4 2026')
  })
})

describe('forecast links and one shared rule', () => {
  it('keys and links', () => {
    expect(isForecastRowKey('retail_signed')).toBe(true)
    expect(isForecastRowKey('ins_claim_filed')).toBe(true)
    expect(isForecastRowKey('insurance')).toBe(true)
    expect(isForecastRowKey('ins_')).toBe(false)
    expect(isForecastRowKey('drop table')).toBe(false)
    expect(isJobRowKey('commercial_signed')).toBe(true)
    expect(forecastRowHref('retail_signed', 'quarter')).toBe('/ops?forecast=retail_signed&period=quarter')
    expect(forecastRowHref('insurance', 'year')).toBe('/opportunities?forecast=insurance&period=year')
    expect(forecastRowHref('retail_contract_sent', 'month')).toBe('/opportunities?forecast=retail_contract_sent&period=month')
  })
  it('the forecast route and the list endpoint both read loadForecastRows; neither re-writes a row rule', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
    const route = read('app/api/reports/forecast/route.ts')
    const idsRoute = read('app/api/reports/forecast/ids/route.ts')
    expect(route).toContain('loadForecastRows')
    expect(idsRoute).toContain('loadForecastRows')
    for (const src of [route, idsRoute]) {
      expect(src).not.toMatch(/'sold', 'materials'/)
      expect(src).not.toContain('contract_sent_at')
      expect(src).not.toContain('toISOString().split')
      expect(src).not.toMatch(/\|\| 'contingency_signed'/)
    }
  })
})

describe('the ForecastTab screen', () => {
  const src = readFileSync(join(process.cwd(), 'app/reports/page.tsx'), 'utf8')
  it('treats a failed or malformed answer as an error, not data', () => {
    expect(src).toContain('isForecastData')
    expect(src).toContain('r.ok')
    expect(src).toContain("Couldn&apos;t load the forecast")
  })
  it('shows the real percent of goal (292% stays 292%) and caps only the bar', () => {
    expect(src).not.toMatch(/Math\.min\(Math\.round\(\(forecast \/ goal\) \* 100\), 100\)/)
    expect(src).toContain('Math.min(pct, 100)')
    expect(src).toContain('{pct}% of goal')
  })
  it('has the commercial hint', () => {
    expect(src).toContain('Mark customers Commercial to see them here.')
  })
})

describe('insurance false stamp (Nathan 2026-12-04)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('an insurance inspection / close outcome no longer stamps contingency_signed', () => {
    expect(read('app/api/inspections/status/route.ts')).not.toContain("'contingency_signed'")
    expect(read('app/api/close-appointments/submit/route.ts')).not.toContain("'contingency_signed'")
    expect(read('app/api/inspections/status/route.ts')).toContain("job_source: isInsuranceOutcome ? 'insurance' : 'retail'")
    expect(read('app/api/inspections/status/route.ts')).toContain('insurance_stage: null')
  })
  it('a really signed contingency / insurance sale agreement still sets the stage', () => {
    expect(read('app/api/contracts/sign/route.ts')).toContain("insurance_stage: 'contingency_signed'")
  })
  it('the data fix is reversible and never applied by running the file', () => {
    const sql = read('supabase/migrations/202612050020_insurance_false_contingency_fix.sql')
    expect(sql).toContain('insurance_false_contingency(p_org uuid')
    expect(sql).toContain('undo_insurance_false_contingency')
    expect(sql).toContain('prev_stage')
    expect(sql).toContain('applied_stage')
    expect(sql).toContain('order_form_contracts')
    expect(sql).toContain('production_jobs')
    expect(sql).toContain('IS NOT DISTINCT FROM t.applied_stage')
    expect(sql).not.toMatch(/^\s*SELECT .*insurance_false_contingency\('/m)
  })
})

describe('forecast list screens', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('the deals list says what it cannot show, how jobs map to deals, and counts "deals in this row"', () => {
    const v = read('components/pipeline/DealsView.tsx')
    expect(v).toContain('not shown (outside your deals)')
    // The deals are read in pages now: the screen must not claim a 1,000 limit it no longer has.
    expect(v).not.toContain('first 1,000 deals')
    expect(readFileSync(join(process.cwd(), 'app/api/opportunities/route.ts'), 'utf8')).toContain('paged: true')
    expect(v).toContain("'job' : 'jobs'}") // "N jobs on M deals"
    expect(v).toContain('deals in this row')
    expect(v).toContain('appointments have')
    expect(v).toContain('!forecastKey && !loading')
  })
  it('the job board shows a loading line while the row loads', () => {
    expect(read('app/ops/OpsClient.tsx')).toContain('Loading the jobs in this row')
  })
  it('the data-fix apply summary is read back from the run\'s backup rows', () => {
    const sql = read('supabase/migrations/202612050020_insurance_false_contingency_fix.sql')
    expect(sql).toContain('WHERE r.run_id = v_run AND o.insurance_stage IS NULL')
  })
})

