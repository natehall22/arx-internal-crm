/** @jest-environment jsdom */
// Each card kind says what a page filter could not change; opening a chart sheet never reruns the page; a new company gets the next steps.
import { cleanup, fireEvent, render } from '@testing-library/react'

const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams('dates=month') }))

import CardGrid from '@/components/dashboard/CardGrid'
import RoleDashboard from '@/components/dashboard/RoleDashboard'
import { buildPerfView } from '@/lib/financial-performance'
import type { CardData } from '@/lib/dashboard-cards'
import { NO_FILTERS } from '@/lib/dashboard-filters'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

const NOTE = 'All divisions · Its own dates'
const scoreboard = { role: 'admin', orgProfile: clientOrgProfile(resolveOrgProfile({ profile: { id: 'roofing' } })), canvassing: true }
const perf = (rows: Array<[string, number]> = []) => buildPerfView({ period: 'month', metric: 'sold', today: '2026-12-23', span: { start: '2026-12-01', end: '2026-12-31' }, daily: new Map(rows), goals: new Map() })
const lb = { kind: 'leaderboard' as const, label: 'L', columns: [{ key: 'n', label: 'N', format: 'count' as const }], rows: [{ id: 'current', name: 'A', values: [1] }], empty: '', failed: false }
const chart = { kind: 'chart' as const, key: 'production-progress', label: 'Progress', chart: 'progress' as const, sub: '', center: { value: 1, text: 'open job' }, segments: [{ id: 'sold', label: 'Sold', count: 1, rows: [{ id: 'j', title: '1 Main', detail: '', href: '/ops/jobs/1' }], more: 0 }], total: 1, empty: '', failed: false }
const tile = { kind: 'tile' as const, key: 'win-rate', label: 'Win', display: 'percent' as const, value: 4, goal: null }

const KINDS: Array<[string, CardData]> = [
  ['tile', tile],
  ['tile with bars', { ...tile, key: 'profit-month', parts: [{ key: 'sold', label: 'Price of finished jobs', value: 1, display: 'money' }] }],
  ['table', { ...lb, key: 'salespeople' }],
  ['bars', { ...lb, key: 'sold-by-rep-month', bars: true }],
  ['aging', { ...lb, key: 'ar-aging', columns: [{ key: 'o', label: 'Owed', format: 'money' }] }],
  ['list', { kind: 'list', key: 'my-quotes-out', label: 'Q', count: 0, rows: [], empty: '', failed: false }],
  ['goal', { kind: 'goal', key: 'monthly-goal', label: 'Goal', goalType: 'sales', dollars: null, sales: { value: 1, goal: 2 }, whose: 'company' }],
  ['chart', chart],
  ['performance', { kind: 'performance', key: 'financial-performance', label: 'Financial performance', initial: perf([['2026-12-02', 5]]) }],
  ['scoreboard', { kind: 'scoreboard', key: 'classic-team-scoreboard', label: 'Team scoreboard' }],
  ['classic', { kind: 'classic', key: 'classic-quick-stats', label: 'Quick stats', section: 'quick-stats' }],
  ['widget', { kind: 'widget', key: 'ops-overview', label: 'Operations overview', widget: 'ops-dashboard' }],
]

const dash = (cards: CardData[], over: Partial<Parameters<typeof RoleDashboard>[0]> = {}) =>
  render(<RoleDashboard firstName="P" role="owner" cards={cards} layout={cards.map((c) => c.key)} offered={[]} custom={false} userId="u" scoreboard={scoreboard} classicNode={<p>classic</p>} ops={{ profile: {} as never, canJobBoard: true }} {...over} />)

beforeEach(() => { jest.clearAllMocks(); global.fetch = jest.fn(() => new Promise(() => undefined)) as never })
afterEach(cleanup)

describe('every card kind draws its filter note', () => {
  it.each(KINDS)('%s', (_n, card) => {
    const filters = { ...NO_FILTERS, dates: 'month' as const }
    const { container } = dash([{ ...card, filterNote: NOTE } as CardData], { filters })
    expect(container.textContent).toContain(NOTE)
    cleanup()
    expect(dash([card], { filters }).container.textContent).not.toContain(NOTE)
  })
})

it('a filtered $0 is drawn as $0; unfiltered it says there is nothing yet', () => {
  const zero = { ...tile, key: 'dollars-sold-month', label: 'Sold', display: 'money' as const, value: 0 }
  const on = dash([{ ...zero, filtered: true }], { filters: { ...NO_FILTERS, dates: 'month' } }).container.textContent!
  expect(on).toContain('$0')
  expect(on).not.toMatch(/Nothing yet|No sales yet/)
  cleanup()
  expect(dash([zero, { ...tile, value: 5 }]).container.textContent).toContain('1 number with nothing yet')
})

it('opening and closing a stage writes the URL without a router call', () => {
  const spy = jest.spyOn(window.history, 'replaceState')
  const { container } = render(<CardGrid cards={[chart]} />)
  fireEvent.click(container.querySelector('[data-segment="sold"]')!)
  expect(String(spy.mock.calls[0][2])).toContain('open=production-progress.sold')
  expect(router.replace).not.toHaveBeenCalled()
  expect(router.push).not.toHaveBeenCalled()
})

describe('a new company', () => {
  const none: CardData[] = [{ ...tile, value: null, unavailable: 'No deals closed yet' }, { ...KINDS[6][1], sales: { value: 0, goal: null } } as CardData, { kind: 'performance', key: 'financial-performance', label: 'Financial performance', initial: perf() }]
  it('gets the next steps in place of a lone goal card, and keeps its classic sections', () => {
    const { container } = dash([...none, KINDS[10][1]])
    expect(container.querySelector('[data-empty-start]')).not.toBeNull()
    expect(container.querySelector('[data-card="monthly-goal"]')).toBeNull()
    expect(container.textContent).toContain('classic')
  })
  it('a quiet month (numbers last month), a sales rep and a filtered page do not', () => {
    expect(dash([...none, { ...tile, key: 'x', value: 0, previous: 9 }]).container.querySelector('[data-empty-start]')).toBeNull()
    cleanup()
    // A layout someone chose stays, zeros and all.
    expect(dash(none, { custom: true }).container.querySelector('[data-empty-start]')).toBeNull()
    expect(dash(none, { role: 'sales' }).container.querySelector('[data-empty-start]')).toBeNull()
    cleanup()
    expect(dash(none, { filters: { ...NO_FILTERS, division: 'roofing' } }).container.querySelector('[data-empty-start]')).toBeNull()
  })
})
