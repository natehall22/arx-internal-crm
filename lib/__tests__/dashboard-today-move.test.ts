/** @jest-environment node */
// Nathan 2026-12-23: Today's number tiles and Financial performance move to the Dashboard. Before Today drops them, every number a
// role saw on Today must be in that role's standard Dashboard (role dashboards) and in the card dashboard's starting list, for
// every industry profile — with the SAME money gate (the catalog's audience and money fields are unchanged; a card a viewer may
// not see is still cut by cardsForViewer).
import { dashboardCardByKey, foldEmptyCards, resolveDashboard, type CardData } from '@/lib/dashboard-cards'
import { presetCardKeys, DASHBOARD_ROLES } from '@/lib/dashboard-roles'
import { earlierTodayCards, todayPreset } from '@/lib/today-cards'
import { resolveOrgProfile } from '@/lib/org-profile'

const PROFILES = ['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder', 'service_trades']
/** Today keeps its live Operations pulse; it is not moving. */
const STAYS_ON_TODAY = new Set(['operations-pulse'])
/** The same number already on that Dashboard (one source): Quotes out = the total of "Quotes waiting on a customer". */
const SAME_NUMBER: Record<string, string> = { 'open-pipeline': 'my-quotes-out' }

describe.each(PROFILES)('%s', (id) => {
  const profile = resolveOrgProfile({ profile: { id } })
  const ownerTiles = profile.today?.ownerTiles ?? null
  it.each(DASHBOARD_ROLES)('every Today number for %s is on the standard role Dashboard', (role) => {
    const dash = new Set(presetCardKeys(role, profile.features))
    const today = new Set([...todayPreset(role, ownerTiles), ...earlierTodayCards(role, ownerTiles)])
    const missing = Array.from(today).filter((k) => !STAYS_ON_TODAY.has(k) && !dash.has(k) && !(SAME_NUMBER[k] && dash.has(SAME_NUMBER[k])))
    // A card whose feature is off for this profile is not drawn on Today either.
    expect(missing.filter((k) => { const c = dashboardCardByKey(k); return !c?.requires || profile.features[c.requires] !== false })).toEqual([])
  })
  // Card dashboards with role dashboards OFF (and the classic dashboard) keep these numbers on Today: Today keeps any earlier
  // number that is not on the person's role Dashboard (earlierTodayCards / roleDashboardKeys, lib/today-cards-server.ts).
})

it('Financial performance keeps its money gate on the Dashboard (reports:financials; owners and office)', () => {
  const c = dashboardCardByKey('financial-performance')!
  expect(c.money).toBe('financials')
  expect(c.audience).toEqual(['owner', 'office'])
  expect(c.todayOnly).toBeUndefined()
  expect(c.todayPanel).toBe(true)
})

describe('empty numbers fold into one line', () => {
  const tile = (key: string, value: number | null, extra: Partial<Extract<CardData, { kind: 'tile' }>> = {}): CardData => ({ kind: 'tile', key, label: key, display: 'count', value, goal: null, ...extra })
  it('a real 0 and "nothing to measure yet" fold; a failed read (a dash) and a number with history stay on their card', () => {
    const { shown, empty } = foldEmptyCards([tile('a', 0), tile('b', null, { unavailable: 'Shows once a finished job has costs' }), tile('c', null), tile('d', 0, { previous: 4 }), tile('e', 3)])
    expect(empty.map((x) => x.key)).toEqual(['a', 'b'])
    expect(shown.map((x) => x.key)).toEqual(['c', 'd', 'e'])
  })
  it('an empty chart folds; a failed chart does not', () => {
    const chart = (key: string, failed: boolean): CardData => ({ kind: 'chart', key, label: key, chart: 'progress', sub: '', center: { value: null, text: '' }, segments: [], total: 0, empty: '', failed })
    expect(foldEmptyCards([chart('x', false), chart('y', true)]).empty.map((e) => e.key)).toEqual(['x'])
  })
})
