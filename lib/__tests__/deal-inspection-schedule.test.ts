import { dealInspectionState, missingInspectionBasics } from '@/lib/deal-inspection-schedule'

const NOW = new Date('2026-12-02T15:00:00Z')
const slot = (id: string, scheduled_for: string, status = 'scheduled', appointment_type = 'inspection') => ({ id, scheduled_for, status, appointment_type })

describe('dealInspectionState', () => {
  it('nothing booked', () => {
    expect(dealInspectionState([], NOW)).toEqual({ kind: 'none' })
    expect(dealInspectionState(null, NOW)).toEqual({ kind: 'none' })
  })
  it('ignores cancelled, completed and other appointment types', () => {
    expect(dealInspectionState([slot('a', '2026-12-05T15:00:00Z', 'cancelled'), slot('b', '2026-12-05T15:00:00Z', 'completed'), slot('c', '2026-12-05T15:00:00Z', 'scheduled', 'close')], NOW)).toEqual({ kind: 'none' })
  })
  it('picks the next upcoming one', () => {
    const r = dealInspectionState([slot('late', '2026-12-09T15:00:00Z'), slot('soon', '2026-12-04T15:00:00Z'), slot('old', '2026-11-30T15:00:00Z')], NOW)
    expect(r).toMatchObject({ kind: 'booked', overdue: false, slot: { id: 'soon' } })
  })
  it('a booked time already past is overdue (result still owed)', () => {
    expect(dealInspectionState([slot('old', '2026-11-30T15:00:00Z', 'confirmed')], NOW)).toMatchObject({ kind: 'booked', overdue: true, slot: { id: 'old' } })
  })
  it('skips unreadable dates', () => {
    expect(dealInspectionState([slot('x', 'nope')], NOW)).toEqual({ kind: 'none' })
  })
})

describe('missingInspectionBasics', () => {
  it('lists what is blank', () => {
    expect(missingInspectionBasics({ name: 'Melony', phone: ' ', address: null })).toEqual(['phone', 'address'])
    expect(missingInspectionBasics({ name: 'A', phone: '1', address: 'x' })).toEqual([])
  })
})
