/** @jest-environment node */
/**
 * The dashboard's ticker row (Nathan, 2026-12-01: "tickers on top, graphs stay"):
 *  - the classic (ARX) dashboard is the SAME markup as before with one row added on top (text asserted separately);
 *  - the card dashboards show their first four number cards as the ticker row (each number once);
 *  - the to-do lists moved to Today and cannot come back as cards.
 */
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

import DashboardClient from '@/app/dashboard/DashboardClient'
import CardDashboard, { tickerTile } from '@/components/dashboard/CardDashboard'
import { HARNESS_DASHBOARD } from '@/e2e/fixtures'
import { classicTickers } from '@/lib/dashboard-tickers'
import { DASHBOARD_CARD_KEYS, parseCardsInput, splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'

beforeAll(() => {
  jest.useFakeTimers()
  jest.setSystemTime(new Date('2026-11-06T15:00:00Z'))
})
afterAll(() => jest.useRealTimers())

const goals = { doors_knocked: { current: 120, goal: 100 }, inspections: { current: 4, goal: 20 }, sales: { current: 1, goal: 5 } }
const cur = { doors: 120, inspectionsSet: 4, sits: 3, sales: 1 }
const prev = { doors: 100, inspectionsSet: 5, sits: 3, sales: 0 }

describe('classic tickers', () => {
  it('four tiles with this week against last week, goal hints, and green only once a goal is met', () => {
    const t = classicTickers(cur, prev, goals, { canvassing: true })
    expect(t.map((x) => [x.label, x.value])).toEqual([['Doors this week', 120], ['Inspections set', 4], ['Sits this week', 3], ['Sales this week', 1]])
    expect(t[0]).toMatchObject({ hint: 'Goal 100', tone: 'good', compare: { current: 120, previous: 100, vs: 'vs last week' } })
    expect(t[1].tone).toBeUndefined()
    expect(t[2].hint).toBeUndefined()
  })
  it('no door knocking = no Doors tile; an earlier week that could not load = no change line, never a made-up one', () => {
    const t = classicTickers(cur, null, goals, { canvassing: false })
    expect(t.map((x) => x.label)).not.toContain('Doors this week')
    expect(t.every((x) => x.compare?.previous === undefined)).toBe(true)
  })
})

describe('classic dashboard: the same screen with a row on top', () => {
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(<DashboardClient profile={{ ...HARNESS_DASHBOARD.profile, role: 'sales_rep' }} stats={HARNESS_DASHBOARD.stats} progress={HARNESS_DASHBOARD.progress} pendingPrompts={[]} settings={{}} {...extra} />)
  const tickers = classicTickers(cur, prev, goals, { canvassing: true })

  it('without the row it is byte-identical (the roofing golden); with it, taking the row out gives the old markup back', () => {
    const before = render()
    const after = render({ tickers })
    const row = after.match(/<section aria-label="This week"[\s\S]*?<\/section>/)![0]
    expect(after.replace(row, '')).toBe(before)
  })
  it('the row shows each number and its change, and every old number is still on the page', () => {
    const after = render({ tickers })
    expect(after).toContain('Sits this week')
    expect(after).toContain('Doors this week')
    expect(after).toContain('vs last week')
    expect(after).toContain('Welcome back')
    expect(after).toContain('Progress vs goals')
  })
  it('hiding Quick stats in Dashboard settings hides the row with it', () => {
    const html = render({ tickers, sections: ['progress'] })
    expect(html).not.toContain('aria-label="This week"')
  })
})

const tile = (key: string, value: number | null, extra: Partial<TileData> = {}): TileData => ({ kind: 'tile', key, label: key, display: 'count', value, goal: null, ...extra })
const list = (key: string): CardData => ({ kind: 'list', key, label: key, failed: false, rows: [], count: 0, empty: 'none' } as unknown as CardData)

describe('card dashboards', () => {
  it('the first four number cards are the ticker row, each shown once; lists and the rest stay in the grid, in order', () => {
    const cards: CardData[] = [tile('a', 1), list('l1'), tile('b', 2), tile('c', 3), tile('d', 4), tile('e', 5)]
    const { tickers, rest } = splitTickers(cards)
    expect(tickers.map((t) => t.key)).toEqual(['a', 'b', 'c', 'd'])
    expect(rest.map((c) => c.key)).toEqual(['l1', 'e'])
  })
  it('a ticker tile keeps the card’s own value, a dash for a number that could not load, and goes green when the goal is met', () => {
    expect(tickerTile(tile('x', 9, { display: 'money', goal: 5 }))).toMatchObject({ value: '$9', tone: 'good', hint: 'Goal $5' })
    expect(tickerTile(tile('x', null))).toMatchObject({ value: null })
    expect(tickerTile(tile('x', 2, { goal: 5, sub: 'of 30 scheduled' }))).toMatchObject({ hint: 'of 30 scheduled · Goal 5', tone: undefined })
  })
  it('a phone name that says the period goes when the page dates replaced it', () => {
    expect(tickerTile(tile('dollars-sold-month', 5, { label: 'Sold this month' })).shortLabel).toBe('Sold · mo')
    expect(tickerTile(tile('dollars-sold-month', 5, { label: 'Sold' })).shortLabel).toBeUndefined()
  })
  it('renders the row then the grid', () => {
    const html = renderToStaticMarkup(<CardDashboard firstName="Pat" canEdit={false} cards={[tile('Billed', 1200, { display: 'money' }), list('Quotes')]} />)
    expect(html.indexOf('$1,200')).toBeLessThan(html.indexOf('Quotes'))
    expect(html).toContain('aria-label="Your numbers"')
  })
})

describe('the to-do lists live on Today', () => {
  it('their card keys are gone from the catalog and cannot be saved', () => {
    for (const gone of ['office-carried-over', 'office-skipped', 'office-unassigned', 'office-callbacks', 'my-followups']) {
      expect(DASHBOARD_CARD_KEYS).not.toContain(gone)
      expect(parseCardsInput({ cards: [{ key: gone }] }, null).ok).toBe(false)
    }
  })
  it('My day is Today’s card only: still loadable there, never offered or savable on the dashboard', () => {
    expect(DASHBOARD_CARD_KEYS).toContain('my-day')
    expect(parseCardsInput({ cards: [{ key: 'my-day' }] }, null).ok).toBe(false)
  })
})
