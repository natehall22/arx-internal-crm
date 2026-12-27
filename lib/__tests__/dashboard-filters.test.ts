/** @jest-environment node */
// The dashboard's page filters (lib/dashboard-filters.ts): the URL round-trip, the company days each date range covers, and which
// card honors which filter (and says so when it cannot).
import { DASHBOARD_CARDS, dashboardCardByKey } from '@/lib/dashboard-cards'
import { DATE_RANGES,
  NO_FILTERS,
  anyCardTakesFilters,
  cardFilterSupport,
  filterNoteFor,
  filterSpan,
  filtersToQuery,
  parseDashboardFilters,
  periodFreeLabel,
  spanLabel,
  type DashboardFilters, sayDates } from '@/lib/dashboard-filters'
import { filteredCard } from '@/lib/dashboard-cards-server'

const DIVS = ['roofing', 'gutters', 'lawn_care']
const card = (k: string) => dashboardCardByKey(k)!

describe('URL round-trip', () => {
  const cases: DashboardFilters[] = [
    NO_FILTERS,
    { ...NO_FILTERS, division: 'gutters' },
    { ...NO_FILTERS, dates: 'month' },
    { ...NO_FILTERS, division: 'lawn_care', dates: '30d', focus: true },
    { division: 'roofing', dates: 'custom', from: '2026-11-01', to: '2026-12-15', focus: false },
    ...DATE_RANGES.filter((r) => r !== 'custom').map((r) => ({ ...NO_FILTERS, dates: r })),
  ]
  it.each(cases.map((c) => [filtersToQuery(c) || '(none)', c] as const))('%s', (_q, f) => {
    expect(parseDashboardFilters(new URLSearchParams(filtersToQuery(f)), DIVS)).toEqual(f)
    // Next's searchParams object reads the same.
    expect(parseDashboardFilters(Object.fromEntries(new URLSearchParams(filtersToQuery(f))), DIVS)).toEqual(f)
  })
  it('nothing set writes nothing (the plain /dashboard link)', () => {
    expect(filtersToQuery(NO_FILTERS)).toBe('')
  })
  it('a division that is not one of the company trades is dropped, never trusted', () => {
    expect(parseDashboardFilters(new URLSearchParams('division=siding'), DIVS).division).toBeNull()
    expect(parseDashboardFilters(new URLSearchParams("division=roofing'%20or"), DIVS).division).toBeNull()
  })
  it('a broken custom range falls back to no date filter', () => {
    for (const q of ['dates=custom', 'dates=custom&from=2026-12-10&to=2026-12-01', 'dates=custom&from=2026-02-30&to=2026-03-01', 'dates=custom&from=2024-01-01&to=2026-01-01', 'dates=year']) {
      const f = parseDashboardFilters(new URLSearchParams(q), DIVS)
      expect(f.dates).toBeNull()
      expect(f.from).toBeNull()
    }
  })
  it('an extra param (an open chart sheet) rides along', () => {
    expect(filtersToQuery({ ...NO_FILTERS, dates: 'week' }, { open: 'production-progress.scheduled' })).toBe('dates=week&open=production-progress.scheduled')
  })
})

describe('the days a range covers (company days)', () => {
  const today = '2026-12-23' // a Wednesday
  it('week = Sunday through Saturday', () => expect(filterSpan({ dates: 'week', from: null, to: null }, today)).toMatchObject({ from: '2026-12-20', to: '2026-12-26' }))
  it('month = the calendar month', () => expect(filterSpan({ dates: 'month', from: null, to: null }, today)).toMatchObject({ from: '2026-12-01', to: '2026-12-31', label: 'Dec 1 – 31' }))
  it('last 30 days ends today', () => expect(filterSpan({ dates: '30d', from: null, to: null }, today)).toMatchObject({ from: '2026-11-24', to: '2026-12-23', label: 'Nov 24 – Dec 23' }))
  it('quarter = the calendar quarter (Q4 ends Dec 31; Q1 of a leap year)', () => {
    expect(filterSpan({ dates: 'quarter', from: null, to: null }, today)).toMatchObject({ from: '2026-10-01', to: '2026-12-31' })
    expect(filterSpan({ dates: 'quarter', from: null, to: null }, '2028-02-29')).toMatchObject({ from: '2028-01-01', to: '2028-03-31' })
  })
  it('February month end and a custom span across years', () => {
    expect(filterSpan({ dates: 'month', from: null, to: null }, '2027-02-10')).toMatchObject({ to: '2027-02-28' })
    expect(filterSpan({ dates: 'custom', from: '2025-12-20', to: '2026-01-05' }, today)?.label).toBe('Dec 20, 2025 – Jan 5')
  })
  it('no date filter = null', () => expect(filterSpan({ dates: null, from: null, to: null }, today)).toBeNull())
  it('one day reads as one day', () => expect(spanLabel('2026-12-23', '2026-12-23', today)).toBe('Dec 23'))
})

describe('which card honors which filter', () => {
  it('billed (Revenue report) honors division by trade; collected cannot (its rows carry no trade)', () => {
    expect(cardFilterSupport(card('billed-week'))).toEqual({ division: 'trade', dates: true })
    expect(cardFilterSupport(card('revenue-month'))).toEqual({ division: 'trade', dates: true })
    expect(cardFilterSupport(card('collected-month'))).toEqual({ division: false, dates: true })
  })
  it('sales cards take the dates, never a division (rpt_sales has no trade)', () => {
    expect(cardFilterSupport(card('dollars-sold-month'))).toEqual({ division: false, dates: true })
    expect(cardFilterSupport(card('billed-7d'))).toEqual({ division: 'trade', dates: false })
  })
  it('the job board cards honor division by the job type', () => {
    for (const k of ['jobs-today', 'jobs-done-week', 'jobs-by-stage', 'production-progress', 'projects-active', 'projects-backlog']) expect(cardFilterSupport(card(k)).division).toBe('jobType')
    expect(cardFilterSupport(card('work-distribution'))).toEqual({ division: false, dates: true })
  })
  it('every card that does not honor an active filter says so in small text', () => {
    const active = { division: true, dates: true }
    expect(filterNoteFor(card('collected-month'), active)).toBe('All divisions')
    expect(filterNoteFor(card('win-rate'), active)).toBe('All divisions · This month')
    expect(filterNoteFor(card('jobs-by-stage'), active)).toBe('Right now')
    expect(filterNoteFor(card('billed-week'), active)).toBeNull()
    // Work distribution IS the split by division: no "All divisions" line.
    expect(filterNoteFor(card('work-distribution'), active)).toBeNull()
    expect(filterNoteFor(card('win-rate'), { division: false, dates: false })).toBeNull()
    for (const c of DASHBOARD_CARDS) expect(typeof (filterNoteFor(c, active) ?? '')).toBe('string')
  })
  it('a card on the filter dates loses its period words', () => {
    expect(periodFreeLabel('Sold this month')).toBe('Sold')
    expect(periodFreeLabel('Jobs finished this week')).toBe('Jobs finished')
    expect(periodFreeLabel('Sold this month by rep')).toBe('Sold by rep')
    expect(periodFreeLabel('Quotes won')).toBe('Quotes won')
  })
  it('the filter bar shows only when some card can take a filter', () => {
    expect(anyCardTakesFilters([card('win-rate'), card('my-quotes-out')])).toBe(false)
    expect(anyCardTakesFilters([card('win-rate'), card('production-progress')])).toBe(true)
  })
})

describe('filteredCard (what the loader runs)', () => {
  const filters = { division: { slug: 'roofing', label: 'Roofing' }, span: { from: '2026-11-24', to: '2026-12-23', label: 'Nov 24 – Dec 23' } }
  it('a billed card gets the trade filter (by label, as rpt_revenue carries it) and drops its weekly goal', () => {
    const out = filteredCard(card('billed-week'), 5000, filters)
    expect(out.card.source.kind === 'report' && out.card.source.spec.filters).toEqual([{ column: 'trade', op: 'eq', value: 'Roofing' }])
    expect(out.card.label).toBe('Billed')
    expect(out.goal).toBeNull()
    expect(out.datesFiltered).toBe(true)
    // the catalog entry itself is never changed
    expect((card('billed-week').source as { spec: { filters: unknown[] } }).spec.filters).toEqual([])
  })
  it('a collected card keeps every division and says so', () => {
    const out = filteredCard(card('collected-month'), null, filters)
    expect(out.card.source.kind === 'report' && out.card.source.spec.filters).toEqual([])
    expect(out.note).toBe('All divisions')
  })
  it('no filters = the card exactly as it was', () => {
    const c = card('billed-week')
    expect(filteredCard(c, 10, null)).toEqual({ card: c, goal: 10, datesFiltered: false, note: null })
  })
})

describe('every number says its dates', () => {
  const tile = (key: string, label: string, sub?: string, extra: object = {}) => ({ kind: 'tile' as const, key, label, display: 'count' as const, value: 3, goal: null, ...(sub ? { sub } : {}), ...extra })
  it('adds its own dates only where the name and note name no period', () => {
    expect(sayDates(tile('projects-active', 'Jobs in progress'))).toMatchObject({ filterNote: 'Right now' })
    expect(sayDates(tile('appointments-week', 'Appointments'))).toMatchObject({ filterNote: 'This week' })
    expect(sayDates(tile('unbilled-visits', 'Done, not billed yet', '2 to bill'))).toMatchObject({ filterNote: 'Last 120 days' })
    for (const t of [tile('sits-week', 'Sits this week'), tile('win-rate', 'Win rate', '3 of 8 closed this month'), tile('projects-active', 'Jobs in progress', undefined, { filtered: true })]) expect(sayDates(t)).toBe(t)
  })
})
