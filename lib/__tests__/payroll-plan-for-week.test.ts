/**
 * loadPlanForWeek reads the other days of the week side by side (perf/pay-week-speed). It must still answer exactly like the
 * old one-day-after-another walk: the first day (in day order) with a plan wins, the first day whose read FAILED before any
 * plan was found throws, and a failure on a later day than the winner is ignored.
 */
const answers = new Map<string, unknown>()
const calls: string[] = []
jest.mock('@/lib/payroll-export', () => ({
  loadActiveCompPlanForUser: jest.fn(async (_s: unknown, userId: string, _o: string, day: string) => {
    calls.push(`${userId}|${day}`)
    const a = answers.get(day)
    if (a instanceof Error) throw a
    return a ?? null
  }),
}))

import { loadPlanForWeek, payWeekDays, type PlanDayCache } from '@/lib/payroll-hours'

const CUTOFF = '2026-10-22T03:59:59.999Z' // Wed 2026-10-21 11:59 PM Eastern
const days = payWeekDays(CUTOFF).days
const plan = (n: string) => ({ comp_plans: { id: n } })

beforeEach(() => {
  answers.clear()
  calls.length = 0
})

describe('loadPlanForWeek day walk', () => {
  it('first day with a plan wins (day order, not finish order)', async () => {
    answers.set(days[3], plan('d3'))
    answers.set(days[5], plan('d5'))
    expect(await loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true })).toEqual(plan('d3'))
  })

  it('a failure on an earlier day than any plan throws, as the one-by-one walk did', async () => {
    answers.set(days[2], new Error('read failed'))
    answers.set(days[4], plan('d4'))
    await expect(loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true })).rejects.toThrow('read failed')
  })

  it('a failure on a later day than the plan is ignored (the old walk never read it)', async () => {
    answers.set(days[2], plan('d2'))
    answers.set(days[4], new Error('read failed'))
    expect(await loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true })).toEqual(plan('d2'))
  })

  it('not left or saved: only the first day is read', async () => {
    answers.set(days[3], plan('d3'))
    expect(await loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: false })).toBeNull()
    expect(calls).toEqual([`u|${days[0]}`])
  })

  it('no plan on any day = null', async () => {
    expect(await loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true })).toBeNull()
    expect(calls).toHaveLength(days.length)
  })

  it('a shared cache reads each (person, day) once across callers, and forgets a failed read', async () => {
    const cache: PlanDayCache = new Map()
    answers.set(days[1], plan('d1'))
    await Promise.all([
      loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true, cache }),
      loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: false, cache }),
      loadPlanForWeek({} as never, 'u', 'o', CUTOFF, { leftOrSaved: true, cache }),
    ])
    expect(calls.filter((c) => c === `u|${days[0]}`)).toHaveLength(1)
    expect(calls.filter((c) => c === `u|${days[1]}`)).toHaveLength(1)

    answers.set(days[0], new Error('flaky'))
    await expect(loadPlanForWeek({} as never, 'v', 'o', CUTOFF, { leftOrSaved: false, cache })).rejects.toThrow('flaky')
    answers.delete(days[0])
    expect(await loadPlanForWeek({} as never, 'v', 'o', CUTOFF, { leftOrSaved: false, cache })).toBeNull()
    expect(calls.filter((c) => c === `v|${days[0]}`)).toHaveLength(2)
  })
})
