import { dayWords, neighbourWeeks, payWeekScreen, plansHeadline, weekHeadline, weekRangeWords } from '@/lib/payroll-pay-week-view'
import { lastCutoffAtOrBefore, payDateFor, readPayWeekSchedule, weekDays } from '@/lib/payroll-week-schedule'
import { ymdInZone } from '@/lib/timezone'

// Precision (2026-12-23): nothing saved = the legacy Thursday–Wednesday week, closes Wednesday 11:59 PM, paid Friday, Eastern.
const legacy = readPayWeekSchedule({}, 'America/New_York')

/** The week the Payroll page opens on at `now`, and the headline it prints. */
function opens(nowIso: string, state: 'draft' | 'approved' = 'draft') {
  const now = new Date(nowIso)
  const cutoff = lastCutoffAtOrBefore(now, legacy)
  const { start, end } = weekDays(cutoff, legacy)
  const period = { weekStart: start, weekEnding: end, payDate: payDateFor(cutoff, legacy) }
  return weekHeadline({ period, state } as never, ymdInZone(now, legacy.timeZone))
}

describe('payday on the Payroll page (company zone, legacy week)', () => {
  it('Wed Dec 23, 12:31 PM: the last CLOSED week is Dec 10–16, payday Fri Dec 18, already gone by', () => {
    expect(opens('2026-12-23T17:31:00Z')).toEqual({ range: 'Pay week Dec 10–16', payday: 'Payday was Fri Dec 18', overdue: true })
  })
  it('one minute after Wednesday 11:59 PM Eastern (04:59 UTC Thursday): Dec 17–23, payday Fri Dec 25', () => {
    expect(opens('2026-12-24T05:00:30Z')).toEqual({ range: 'Pay week Dec 17–23', payday: 'Payday Fri Dec 25', overdue: false })
  })
  it('evening in Eastern is still Wednesday even when UTC is already Thursday', () => {
    expect(opens('2026-12-24T03:00:00Z').range).toBe('Pay week Dec 10–16')
  })
  it('an approved week never says "was"', () => {
    expect(opens('2026-12-23T17:31:00Z', 'approved')).toEqual({ range: 'Pay week Dec 10–16', payday: 'Payday Fri Dec 18', overdue: false })
  })
  it('year end: the week Dec 24–30 pays Fri Jan 1, 2027; a week across New Year names both years', () => {
    expect(opens('2026-12-31T15:00:00Z')).toEqual({ range: 'Pay week Dec 24–30', payday: 'Payday Fri Jan 1', overdue: false })
    expect(opens('2027-01-07T15:00:00Z').range).toBe('Pay week Dec 31, 2026 – Jan 6, 2027')
  })
  it('March DST (spring forward Sun Mar 14, 2027): the week holding it is 7 days and pays Friday', () => {
    expect(opens('2027-03-18T15:00:00Z')).toEqual({ range: 'Pay week Mar 11–17', payday: 'Payday Fri Mar 19', overdue: false })
  })
  it('November DST (fall back Sun Nov 7, 2027): the week holding it is 7 days and pays Friday', () => {
    expect(opens('2027-11-11T15:00:00Z')).toEqual({ range: 'Pay week Nov 4–10', payday: 'Payday Fri Nov 12', overdue: false })
  })
  it('words', () => {
    expect(weekRangeWords('2026-11-30', '2026-12-06')).toBe('Nov 30 – Dec 6')
    expect(dayWords('2026-12-25')).toBe('Fri Dec 25')
  })
})

const base = { state: 'draft' as const, canApprove: false, blockedBy: null, needs: [], warnings: [] }
describe('one state per week, from the same data', () => {
  it('nothing to pay: no Approve at all', () => {
    expect(payWeekScreen(base)).toMatchObject({ state: 'nothing', showApprove: false })
  })
  it('something needs fixing: fix state; Approve follows the server alone', () => {
    const needs = [{ kind: 'plans', text: '1 person has no pay plan, so they are paid nothing', names: ['Evan Waltz'], href: '/admin/comp-plans' }] as never
    expect(payWeekScreen({ ...base, needs })).toMatchObject({ state: 'fix', showApprove: false, fixCount: 1 })
    expect(payWeekScreen({ ...base, needs, canApprove: true })).toMatchObject({ state: 'fix', showApprove: true })
  })
  it('ready: Approve shown; a blocked week shows it too (with its reason)', () => {
    expect(payWeekScreen({ ...base, canApprove: true })).toMatchObject({ state: 'ready', showApprove: true })
    expect(payWeekScreen({ ...base, blockedBy: { code: 'minimum_unanswered', text: 'x', count: 1 } }).showApprove).toBe(true)
  })
  it('a bonus put off with "Not now" leaves the list', () => {
    const needs = [{ kind: 'bonus', id: 'b1', userId: 'u', name: 'Pat', amount: 50, what: 'x' }] as never
    expect(payWeekScreen({ ...base, canApprove: true, needs }, { b1: true }).state).toBe('ready')
  })
  it('approved: no Approve, nothing to fix', () => {
    expect(payWeekScreen({ ...base, state: 'approved', canApprove: true, needs: [{ kind: 'hours' }] as never })).toMatchObject({ state: 'approved', showApprove: false, fixCount: 0 })
  })
  it('one person by name; several keep the count and the names', () => {
    expect(plansHeadline({ kind: 'plans', text: '1 person has no pay plan, so they are paid nothing', names: ['Evan Waltz'], href: '' })).toEqual({ text: 'Evan Waltz has no pay plan, so they are paid nothing', names: [] })
    expect(plansHeadline({ kind: 'plans', text: '2 people have no pay plan, so they are paid nothing', names: ['A', 'B'], href: '' }).names).toEqual(['A', 'B'])
  })
  it('previous / next week from the closed-week list', () => {
    const earlier = [{ id: 'new', weekEnding: '2026-12-16', payDate: '', status: 'open' }, { id: 'old', weekEnding: '2026-12-02', payDate: '', status: 'open' }, { id: 'mid', weekEnding: '2026-12-09', payDate: '', status: 'open' }]
    expect(neighbourWeeks({ period: { weekEnding: '2026-12-09' }, earlier: earlier.filter((e) => e.id !== 'mid') } as never)).toEqual({ prev: 'old', next: 'new' })
    expect(neighbourWeeks({ period: { weekEnding: '2026-12-16' }, earlier: earlier.filter((e) => e.id !== 'new') } as never)).toEqual({ prev: 'mid', next: null })
  })
})
