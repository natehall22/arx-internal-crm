import { MONTH_CHIPS_MAX, chipTitle, chipsForDay, typeBadge } from '@/lib/schedule-chips'

describe('typeBadge', () => {
  it('two words → initials, one word → first two letters, empty → placeholder', () => {
    expect(typeBadge('Final Grade')).toBe('FG')
    expect(typeBadge('Pressure Wash Add-on')).toBe('PW')
    expect(typeBadge('Sod')).toBe('SO')
    expect(typeBadge('')).toBe('··')
    expect(typeBadge(null)).toBe('··')
  })
})

describe('chipTitle', () => {
  const base = { kind: 'visit', title: 'Weekly mowing', community: null, customerName: null, subtitle: null }
  it('development first, then customer, then address; always ends with what the work is', () => {
    expect(chipTitle({ ...base, community: 'Oak Ridge', customerName: 'Pat' })).toBe('Oak Ridge · Weekly mowing')
    expect(chipTitle({ ...base, customerName: 'Pat' })).toBe('Pat · Weekly mowing')
    expect(chipTitle({ ...base, subtitle: '1 Oak St' })).toBe('1 Oak St · Weekly mowing')
    expect(chipTitle(base)).toBe('Weekly mowing')
  })
})

describe('chipsForDay overflow', () => {
  const list = [1, 2, 3, 4, 5, 6]
  it('shows the first N and counts the rest; never loses an item', () => {
    expect(MONTH_CHIPS_MAX).toBe(4)
    expect(chipsForDay(list)).toEqual({ shown: [1, 2, 3, 4], more: 2 })
    expect(chipsForDay(list, 6)).toEqual({ shown: list, more: 0 })
    expect(chipsForDay([1, 2], 4)).toEqual({ shown: [1, 2], more: 0 })
    expect(chipsForDay([], 4)).toEqual({ shown: [], more: 0 })
    const { shown, more } = chipsForDay(list, 3)
    expect(shown.length + more).toBe(list.length)
  })
})
