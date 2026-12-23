/** @jest-environment node */
// Nathan 2026-12-23: Today's number tiles and Financial performance move to the Dashboard. Before Today drops them, every number a
// role saw on Today must be in that role's standard Dashboard (role dashboards) and in the card dashboard's starting list, for
// every industry profile — with the SAME money gate (the catalog's audience and money fields are unchanged; a card a viewer may
// not see is still cut by cardsForViewer).
import { dashboardCardByKey, foldEmptyCards, loneHalves, resolveDashboard, splitPlainNumbers, type CardData } from '@/lib/dashboard-cards'
import { presetCardKeys, DASHBOARD_ROLES } from '@/lib/dashboard-roles'
import { earlierTodayCards, todayPreset, withDashboardExtras } from '@/lib/today-cards'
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
  it('the card dashboard (role dashboards off) draws the owner and office Today numbers, saved before the move or not', () => {
    const start = resolveDashboard({}, profile.dashboard.cards)
    if (start.mode === 'classic') return // roofing: `standingLayout` (role-dashboards-server.test.ts)
    const said: Record<string, string> = { 'open-pipeline': 'my-quotes-out', 'unpaid-count': 'unpaid-overdue' }
    for (const settings of [{}, { dashboardCards: { cards: [{ key: 'won-vs-lost', goal: null }] } }]) {
      const list = withDashboardExtras(resolveDashboard(settings, profile.dashboard.cards), settings, ownerTiles, profile.features)
      const keys = new Set(list.cards.map((c) => c.key))
      for (const role of ['owner', 'ops'] as const) for (const k of [...todayPreset(role, ownerTiles), ...earlierTodayCards(role, ownerTiles)]) {
        const c = dashboardCardByKey(k)
        if (STAYS_ON_TODAY.has(k) || (c?.requires && profile.features[c.requires] === false)) continue
        expect(keys.has(k) || keys.has(said[k])).toBe(true)
      }
    }
    // Saved after the move: drawn exactly as saved.
    const saved = { dashboardCards: { movedIn: true, cards: [{ key: 'won-vs-lost', goal: null }] } }
    expect(withDashboardExtras(resolveDashboard(saved, profile.dashboard.cards), saved, ownerTiles, profile.features).cards.map((c) => c.key)).toEqual(['won-vs-lost'])
  })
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

it('the numbers after the first four are rows of one card; a number with bars, a dial or a goal keeps its own', () => {
  const t = (key: string, extra = {}): CardData => ({ kind: 'tile', key, label: key, display: 'count', value: 1, goal: null, ...extra })
  const { numbers, rest } = splitPlainNumbers([t('a'), t('b', { goal: 5 }), t('c', { dialShare: 0.3 }), t('d')])
  expect(numbers.map((x) => x.key)).toEqual(['a', 'd'])
  expect(rest.map((x) => x.key)).toEqual(['b', 'c'])
})

it('a half-width card left alone on its row takes the whole row', () => {
  const chart = (key: string): CardData => ({ kind: 'chart', key, label: key, chart: 'progress', sub: '', center: { value: 1, text: '' }, segments: [], total: 1, empty: '', failed: false })
  const wide: CardData = { kind: 'scoreboard', key: 'wide', label: 'wide' }
  expect(Array.from(loneHalves([chart('a'), chart('b'), chart('c'), wide, chart('d'), chart('e')]))).toEqual(['c'])
  expect(Array.from(loneHalves([chart('a'), wide, chart('b')]))).toEqual(['a', 'b'])
})
