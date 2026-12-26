import { scheduleTabs, scheduleViewFor } from '@/lib/schedule-view'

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
