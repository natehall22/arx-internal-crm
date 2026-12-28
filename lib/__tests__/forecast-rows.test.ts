import { readFileSync } from 'fs'
import { join } from 'path'

import { QUIET_DAYS, buildForecastRows, chanceAtAge, forecastRowHref, forecastRowLabel, isForecastRowKey, type Cohort, type ForecastDeal } from '@/lib/forecast-rows'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-28T17:00:00Z')
const ago = (days: number) => NOW - days * DAY
const deal = (id: string, o: Partial<ForecastDeal> = {}): ForecastDeal => ({ id, open: true, sold: false, soldAt: null, createdAt: ago(20), satAt: null, quotedAt: null, bookedAhead: false, claimStage: null, outcome: null, value: null, touchedAt: ago(2), ...o })
const build = (deals: ForecastDeal[], shape: 'field' | 'quotes' = 'field', averageSale: number | null = 10_000) => buildForecastRows(deals, { shape, now: NOW, averageSale })

describe('gone quiet: the stale-deal rule', () => {
  it('38 insurance deals untouched since September are listed on their own and are worth nothing', () => {
    const rows = build([
      ...Array.from({ length: 38 }, (_, i) => deal(`q${i}`, { createdAt: ago(200), satAt: ago(150), claimStage: 'contingency_signed', touchedAt: ago(94 + i) })),
      // Plenty of history that says such deals do sign, so a figure would exist if quiet deals were ever counted.
      ...Array.from({ length: 30 }, (_, i) => deal(`won${i}`, { open: false, sold: true, createdAt: ago(300), satAt: ago(290), soldAt: ago(100) })),
    ])
    expect(rows.get('quiet_claim')).toMatchObject({ worth: null, chance: null, lastTouch: ago(94) })
    expect(rows.get('quiet_claim')!.ids).toHaveLength(38)
    expect(rows.get('inspected')).toBeUndefined()
  })
  it('the day it turns: worked within the window is live, one day more is quiet; a visit booked ahead keeps it live', () => {
    const rows = build([deal('live', { satAt: ago(80), touchedAt: ago(QUIET_DAYS) }), deal('quiet', { satAt: ago(80), touchedAt: ago(QUIET_DAYS + 1) }), deal('booked', { bookedAhead: true, touchedAt: ago(200) })])
    expect(rows.get('inspected')!.ids).toEqual(['live'])
    expect(rows.get('quiet_inspected')!.ids).toEqual(['quiet'])
    expect(rows.get('booked')!.ids).toEqual(['booked'])
  })
  it('a deal that said no but is still open is its own group, however lately it was touched', () => {
    expect(build([deal('no', { satAt: ago(5), outcome: 'said_no' })]).get('quiet_no')!.ids).toEqual(['no'])
  })
  it('a sold or closed deal is in no row, and every open deal is in exactly one', () => {
    const rows = build([deal('a'), deal('b', { sold: true, soldAt: ago(1) }), deal('c', { open: false }), deal('d', { satAt: ago(3) }), deal('e', { touchedAt: ago(99) })])
    expect(Array.from(rows.values()).flatMap((r) => r.ids).sort()).toEqual(['a', 'd', 'e'])
  })
})

describe('what a live deal is worth', () => {
  const cohort: Cohort = [...Array.from({ length: 6 }, () => ({ age: 200, ageAtSale: 5 })), ...Array.from({ length: 4 }, () => ({ age: 200, ageAtSale: 60 })), ...Array.from({ length: 10 }, () => ({ age: 200, ageAtSale: null }))]
  it('falls with age: deals still unsigned after 30 days sign less often than fresh ones', () => {
    expect(chanceAtAge(cohort, 0)).toEqual({ chance: 0.5, like: 20 })
    expect(chanceAtAge(cohort, 30)).toEqual({ chance: 4 / 14, like: 14 })
    expect(chanceAtAge(cohort, 90)).toEqual({ chance: 0, like: 10 })
  })
  it('too few like it = no figure, never a made-up one; deals not followed long enough do not count against', () => {
    expect(chanceAtAge(cohort.slice(0, 9), 0).chance).toBeNull()
    expect(chanceAtAge(cohort.map((c) => ({ ...c, age: 20 })), 0)).toEqual({ chance: null, like: 0 })
    expect(build([deal('x')]).get('early')).toMatchObject({ worth: null, chance: null })
  })
  it('uses the deal\'s own value, else the average sale', () => {
    const past = Array.from({ length: 20 }, (_, i) => deal(`p${i}`, { open: false, sold: i < 10, soldAt: i < 10 ? ago(200) : null, createdAt: ago(300), satAt: ago(290) }))
    const row = build([...past, deal('own', { satAt: ago(1), value: 30_000 }), deal('avg', { satAt: ago(1) })]).get('inspected')!
    expect(row.chance).toBeCloseTo(0.5)
    expect(row.worth).toBeCloseTo(0.5 * 30_000 + 0.5 * 10_000)
  })
  it('a company that sells by quote is judged from the day the quote went out', () => {
    const rows = build([deal('q', { quotedAt: ago(3), satAt: ago(2) }), deal('n'), deal('old', { quotedAt: ago(90), touchedAt: ago(90) })], 'quotes')
    expect(rows.get('quoted')!.ids).toEqual(['q'])
    expect(rows.get('early')!.ids).toEqual(['n'])
    expect(rows.get('quiet_quoted')!.ids).toEqual(['old'])
  })
})

describe('row keys and links', () => {
  it('only real rows are keys; the old hardcoded rows and odd input are not', () => {
    for (const k of ['booked', 'inspected', 'quoted', 'early', 'quiet', 'quiet_claim', 'quiet_no']) expect(isForecastRowKey(k)).toBe(true)
    for (const k of ['retail_signed', 'insurance', 'ins_claim_filed', 'toString', '', null, 3]) expect(isForecastRowKey(k)).toBe(false)
    expect(forecastRowHref('quiet_claim')).toBe('/opportunities?forecast=quiet_claim')
    expect(forecastRowLabel('quiet')).toBe('Gone quiet')
  })
  it('the made-up odds are gone', () => {
    const src = ['lib/forecast-rows.ts', 'lib/forecast-page.ts', 'app/api/reports/forecast/route.ts'].map((p) => readFileSync(join(process.cwd(), p), 'utf8')).join('\n')
    expect(src).not.toMatch(/PROBABILITY|0\.35|0\.65/)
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
  it('the data-fix apply summary is read back from the run\'s backup rows', () => {
    const sql = read('supabase/migrations/202612050020_insurance_false_contingency_fix.sql')
    expect(sql).toContain('WHERE r.run_id = v_run AND o.insurance_stage IS NULL')
  })
})
