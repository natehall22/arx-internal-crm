import { alertText, crewAlerts } from '@/lib/schedule-crew-alerts'
import { tomorrowLine } from '@/lib/crew-tomorrow'

const TODAY = '2027-03-15' // Monday
const lot = (id: string, crew: string | null, day: string | null) => ({ id, crew, day, label: `Golden · Lot ${id}` })

describe('crew lead heads-up after a Schedule move', () => {
  it('only today and tomorrow matter; a far move says nothing', () => {
    expect(crewAlerts([{ workOrderId: '1', fromCrew: 'a', fromDay: '2027-03-20' }], [lot('1', 'a', '2027-03-22')], TODAY).size).toBe(0)
  })
  it('same crew, new day: its lead hears where it went', () => {
    expect(crewAlerts([{ workOrderId: '18', fromCrew: 'a', fromDay: TODAY }], [lot('18', 'a', '2027-03-18')], TODAY).get('a')).toEqual(['Golden · Lot 18 moved to Thu'])
  })
  it('crew change: the old lead hears it is off, the new lead hears it is added', () => {
    const m = crewAlerts([{ workOrderId: '12', fromCrew: 'a', fromDay: '2027-03-16' }], [lot('12', 'b', '2027-03-16')], TODAY)
    expect(m.get('a')).toEqual(['Golden · Lot 12 is off your tomorrow'])
    expect(m.get('b')).toEqual(['Golden · Lot 12 added for tomorrow'])
  })
  it('from the tray onto today: only the new crew; nothing changed = nothing sent', () => {
    expect(Array.from(crewAlerts([{ workOrderId: '3', fromCrew: null, fromDay: null }], [lot('3', 'c', TODAY)], TODAY).entries())).toEqual([['c', ['Golden · Lot 3 added for today']]])
    expect(crewAlerts([{ workOrderId: '3', fromCrew: 'c', fromDay: TODAY }], [lot('3', 'c', TODAY)], TODAY).size).toBe(0)
  })
  it('a batch is one summary per lead', () => {
    const m = crewAlerts(
      ['1', '2', '3'].map((id) => ({ workOrderId: id, fromCrew: null, fromDay: null })),
      ['1', '2', '3'].map((id) => lot(id, 'c', '2027-03-16')),
      TODAY
    )
    expect(alertText(m.get('c') ?? [])).toEqual({ title: '3 schedule changes', body: 'Golden · Lot 1 added for tomorrow · Golden · Lot 2 added for tomorrow · Golden · Lot 3 added for tomorrow' })
    expect(alertText(['x'])).toEqual({ title: 'Schedule change', body: 'x' })
  })
})

describe('crew page Tomorrow line', () => {
  it('counts every stop and names the first in route order; nothing booked = no line', () => {
    expect(tomorrowLine([{ where: '9 Oak', order: 2 }, { where: '1 Elm', order: 1 }], [{ where: 'Pafford · Lot 16', order: null }])).toBe('Tomorrow: 3 stops, first 1 Elm')
    expect(tomorrowLine([], [{ where: 'Pafford · Lot 16', order: null }])).toBe('Tomorrow: 1 stop, first Pafford · Lot 16')
    expect(tomorrowLine([], [])).toBeNull()
  })
})
