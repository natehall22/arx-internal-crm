import { pickDefaultAssignee, buildQuickTimes, addDaysYmd, quickDayLabel, missingBookingFields, pinDefaultAssigneeKey } from '../canvass-pin-scheduling'

const slot = (time: string, display: string, available = true) => ({ time, display, available })

describe('pickDefaultAssignee', () => {
  const teams = [{ id: 't1' }, { id: 't2' }]
  const users = [{ id: 'u1' }]
  it('uses the saved default when still listed', () => {
    expect(pickDefaultAssignee({ saved: 'u1', teams, users })).toBe('u1')
    expect(pickDefaultAssignee({ saved: 'team:t2', teams, users })).toBe('team:t2')
  })
  it('falls back to the first team when the saved default is gone', () => {
    expect(pickDefaultAssignee({ saved: 'gone', teams, users })).toBe('team:t1')
    expect(pickDefaultAssignee({ saved: 'team:zzz', teams, users })).toBe('team:t1')
  })
  it('single team, none, and empty', () => {
    expect(pickDefaultAssignee({ teams: [{ id: 'only' }], users })).toBe('team:only')
    expect(pickDefaultAssignee({ teams: [], users })).toBe('')
  })
})

describe('storage key', () => {
  it('needs both ids', () => {
    expect(pinDefaultAssigneeKey('o', 'u')).toBe('capitol:pin-default-assignee:o:u')
    expect(pinDefaultAssigneeKey(null, 'u')).toBeNull()
  })
})

describe('quick times', () => {
  it('adds days across month end without a time zone', () => {
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysYmd('2026-03-07', 2)).toBe('2026-03-09')
  })
  it('labels Today / Tomorrow / weekday', () => {
    expect(quickDayLabel('2026-12-21', '2026-12-21')).toBe('Today')
    expect(quickDayLabel('2026-12-22', '2026-12-21')).toBe('Tomorrow')
    expect(quickDayLabel('2026-12-23', '2026-12-21')).toBe('Wed, Dec 23')
  })
  it('takes at most 2 open slots per day, 2+ hours apart, up to 6, skipping busy ones', () => {
    const t = (d: string, h: number, m = 0) => `${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    const d1 = '2026-12-21', d2 = '2026-12-22', d3 = '2026-12-23', d4 = '2026-12-24'
    const days = [
      { ymd: d1, slots: [slot(t(d1, 20), '3:00 PM', false), slot(t(d1, 21), '4:00 PM'), slot(t(d1, 21, 15), '4:15 PM'), slot(t(d1, 22, 30), '5:30 PM'), slot(t(d1, 23), '6:00 PM'), slot(t(d1, 23, 30), '6:30 PM')] },
      { ymd: d2, slots: [slot(t(d2, 15), '10:00 AM'), slot(t(d2, 16), '11:00 AM'), slot(t(d2, 17), '12:00 PM'), slot(t(d2, 18), '1:00 PM')] },
      { ymd: d3, slots: [slot(t(d3, 14), '9:00 AM'), slot(t(d3, 14, 15), '9:15 AM'), slot(t(d3, 18), '1:00 PM')] },
      { ymd: d4, slots: [slot(t(d4, 14), '9:00 AM')] },
    ]
    const q = buildQuickTimes(days, d1)
    expect(q.map((x) => x.display)).toEqual(['4:00 PM', '6:00 PM', '10:00 AM', '12:00 PM', '9:00 AM', '1:00 PM'])
    expect(q[0].label).toBe('Today 4:00 PM')
    expect(q[2].label).toBe('Tomorrow 10:00 AM')
  })
  it('returns nothing when no day has an open slot', () => {
    expect(buildQuickTimes([{ ymd: '2026-12-21', slots: [slot('a', '1', false)] }], '2026-12-21')).toEqual([])
  })
})

describe('missingBookingFields', () => {
  it('lists in fix order with plain messages', () => {
    const m = missingBookingFields({ closer: 'u', time: '', first_name: 'A', last_name: ' ', phone: '', address: 'x' })
    expect(m.map((x) => x.field)).toEqual(['time', 'last_name', 'phone'])
    expect(m[0].message).toBe('Pick a time')
    expect(m[2].message).toBe('Add the phone number')
  })
  it('empty when complete', () => {
    expect(missingBookingFields({ closer: 'u', time: 't', first_name: 'a', last_name: 'b', phone: 'p', address: 'x' })).toEqual([])
  })
})
