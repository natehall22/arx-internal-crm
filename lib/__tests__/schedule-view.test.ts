import { companyHasVisits } from '@/lib/all-work-db'
import { openingView, scheduleTabs, scheduleViewFor } from '@/lib/schedule-view'

describe('scheduleViewFor', () => {
  it('opens on All work when service plans are on, Week when not (ARX unchanged)', () => {
    expect(scheduleViewFor(true, undefined)).toBe('all')
    expect(scheduleViewFor(true, '')).toBe('all')
    expect(scheduleViewFor(false, undefined)).toBe('board')
    expect(scheduleViewFor(false, 'visits')).toBe('board')
    expect(scheduleViewFor(false, 'all')).toBe('board')
  })
  it('every view stays reachable', () => {
    expect(scheduleViewFor(true, 'visits')).toBe('visits')
    expect(scheduleViewFor(true, 'all')).toBe('all')
    expect(scheduleViewFor(true, 'board')).toBe('board')
    expect(scheduleViewFor(true, 'week')).toBe('board')
    expect(scheduleViewFor(true, 'day')).toBe('day')
    expect(scheduleViewFor(true, 'calendar')).toBe('calendar')
    expect(scheduleViewFor(false, 'month')).toBe('calendar')
  })
  it('every tab opens its own view', () => {
    for (const on of [true, false]) {
      for (const t of scheduleTabs(on, 'Visits')) expect(scheduleViewFor(on, new URL(t.href, 'https://x.test').searchParams.get('view'))).toBe(t.key)
    }
    expect(scheduleTabs(false, 'Visits').map((t) => t.key)).toEqual(['day', 'board', 'calendar'])
  })
})

describe('openingView: All work only for a company that really has visits', () => {
  const open = (on: boolean, read: jest.Mock, requested?: string) => openingView(on, requested, read)
  it('plans off: Week, and nothing is read', async () => {
    const read = jest.fn(async () => true)
    expect(await open(false, read)).toBe('board')
    expect(read).not.toHaveBeenCalled()
  })
  it('plans on, no visits (ARX as it is): Week; a named view still opens', async () => {
    expect(await open(true, jest.fn(async () => false))).toBe('board')
    const read = jest.fn(async () => false)
    expect([await open(true, read, 'all'), await open(true, read, 'visits')]).toEqual(['all', 'visits'])
    expect(read).not.toHaveBeenCalled()
  })
  it('plans on with visits: All work', async () => {
    expect(await open(true, jest.fn(async () => true))).toBe('all')
  })
  it('a failed read: Week', async () => {
    expect(await open(true, jest.fn(async () => Promise.reject(new Error('down'))))).toBe('board')
  })
})

describe('companyHasVisits', () => {
  const admin = (answer: { data?: unknown[]; error?: unknown }) => {
    const calls: unknown[][] = []
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => void) => ok({ data: answer.data ?? null, error: answer.error ?? null }) }
    for (const m of ['select', 'eq', 'neq', 'gte', 'limit']) q[m] = (...a: unknown[]) => { calls.push([m, ...a]); return q }
    const zone = { select: () => zone, eq: () => zone, maybeSingle: async () => ({ data: { timezone: 'America/New_York' } }) }
    return { calls, client: { from: (t: string) => (t === 'orgs' ? zone : q) } as never }
  }
  it('one company-scoped row, dated from 30 days back, never a cancelled one', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-02T17:00:00Z'))
    const some = admin({ data: [{ id: 'v' }] })
    expect(await companyHasVisits(some.client, 'org-1')).toBe(true)
    expect(some.calls).toEqual(expect.arrayContaining([['eq', 'org_id', 'org-1'], ['eq', 'work_order_type', 'service_visit'], ['neq', 'status', 'cancelled'], ['gte', 'scheduled_date', '2026-12-03'], ['limit', 1]]))
    expect(await companyHasVisits(admin({ data: [] }).client, 'org-1')).toBe(false)
    jest.useRealTimers()
  })
  it('throws when it cannot say', async () => {
    await expect(companyHasVisits(admin({ error: new Error('x') }).client, 'org-1')).rejects.toThrow()
  })
})
