import { capacityTone, dispatchDay, type DispatchCard } from '@/lib/dispatch'
import { crewDoesTrade, crewlessReason, monthWeeks, weekDays, weekStartOf } from '@/lib/dispatch-week'
import { ymdInZone } from '@/lib/service-plans'

const card = (over: Partial<DispatchCard>): DispatchCard => ({ key: 'wo:1', id: '1', kind: 'trade', column: 'unassigned', start: null, installDays: 1, hours: 8, what: 'Roofing · 26-0001', ...over }) as DispatchCard

describe('why a Month drop lands with no crew', () => {
  const crews = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
  const full = (crew: string) => [card({ key: `wo:${crew}`, column: crew, start: '2027-03-16' })]
  const reason = (o: Partial<Parameters<typeof crewlessReason>[0]>) =>
    crewlessReason({ card: card({}), crews, matches: () => true, busy: () => false, day: '2027-03-16', cellCardsOn: () => [], tradeName: 'Roofing', ...o })
  it('says "full" only at real capacity', () => {
    expect(reason({ cellCardsOn: (_d, c) => full(c) })).toBe('Roofing crews full')
    expect(reason({ cellCardsOn: (_d, c) => full(c), tradeName: '' })).toBe('Crews full')
  })
  it('no crew listed for the trade', () => expect(reason({ matches: () => false })).toBe('No crew set'))
  it('room, but the calendars are busy', () => {
    expect(reason({ busy: () => true })).toBe('Calendars busy')
    expect(reason({ cellCardsOn: (_d, c) => (c === 'a' ? full(c) : []), busy: (c) => c === 'b' })).toBe('Calendars busy')
  })
})

describe('one trade rule', () => {
  const trades = [{ slug: 'roofing', label: 'Roofing' }]
  it('a gutters crew does not do a roofing job; a crew with no Services does every trade', () => {
    expect(crewDoesTrade(card({}), { id: 'g', name: 'G', services: ['gutters'] }, trades)).toBe(false)
    expect(crewDoesTrade(card({}), { id: 'r', name: 'R', services: ['roofing'] }, trades)).toBe(true)
    expect(crewDoesTrade(card({}), { id: 'n', name: 'N', services: [] }, trades)).toBe(true)
  })
})

describe('one capacity scale', () => {
  it('open, nearly full (full included), over', () => {
    expect([capacityTone(0, 8), capacityTone(6, 8), capacityTone(7, 8), capacityTone(8, 8), capacityTone(9, 8)]).toEqual(['fits', 'fits', 'near', 'near', 'over'])
  })
})

// Company-zone dates across both clock changes (America/New_York: 2027-03-14 forward, 2026-11-01 back).
describe.each<[string, string, Array<[string, string]>]>([
  ['March', '2027-03-14', [['2027-03-14T04:59:00Z', '2027-03-13'], ['2027-03-15T03:59:00Z', '2027-03-14'], ['2027-03-15T04:00:00Z', '2027-03-15']]],
  ['November', '2026-11-01', [['2026-11-01T03:59:00Z', '2026-10-31'], ['2026-11-02T04:59:00Z', '2026-11-01'], ['2026-11-02T05:00:00Z', '2026-11-02']]],
])('DST: %s', (_name, sunday, instants) => {
  it('the Day view opens on the company day on both sides of the change', () => {
    for (const [at, day] of instants) {
      expect(ymdInZone(new Date(at), 'America/New_York')).toBe(day)
      expect(dispatchDay(null, new Date(at), 'America/New_York')).toBe(day)
    }
  })
  it('the week and month have no missing or doubled day', () => {
    const week = weekDays(weekStartOf(sunday, 1))
    expect(new Set(week).size).toBe(7)
    expect(week[6]).toBe(sunday)
    const month = monthWeeks(sunday, 1).flat()
    expect(new Set(month).size).toBe(month.length)
  })
})
