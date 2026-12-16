/** @jest-environment node */
/**
 * The moving numbers wired through the dashboards, Sisu, the Ops dashboard and the shared StatTiles kit: the SERVER HTML draws
 * the number the browser counts from, never a false 0 — a remembered count starts at what this person last saw, anything not
 * remembered (and all money) is its REAL value from the first paint.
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
import IncentivesClient from '@/app/sisu/IncentivesClient'
import OpsDashboardView from '@/components/ops/OpsDashboardView'
import GoalBar from '@/components/dashboard/GoalBar'
import TeamScoreboardView from '@/components/dashboard/TeamScoreboardView'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { StatTiles } from '@/components/ui/stat-tiles'
import { motionKey } from '@/lib/count-motion'
import { HARNESS_DASHBOARD, HARNESS_INCENTIVES, HARNESS_OPS_DASHBOARD } from '@/e2e/fixtures'

const withMemory = (initial: Record<string, number>, node: React.ReactElement) => (
  <MotionMemoryProvider userId="u1" initial={Object.fromEntries(Object.entries(initial).map(([k, v]) => [motionKey(k), v]))}>{node}</MotionMemoryProvider>
)

describe('StatTiles kit: every screen that uses it', () => {
  const tiles = [
    { key: 'open', label: 'Open', value: 12 },
    { key: 'none', label: 'Unloaded', value: null },
    { key: 'billed', label: 'Billed', value: '$12,400' },
  ]
  it('a count with nothing remembered shows its real value; money and a dash are never counted', () => {
    const html = renderToStaticMarkup(<StatTiles tiles={tiles} memoryPrefix="scr" />)
    expect(html).toContain('>12<')
    expect(html).toContain('$12,400')
    expect(html).toContain('>—<')
  })
  it('a remembered count starts where this person left it (the browser counts up from there); money stays real', () => {
    const html = renderToStaticMarkup(withMemory({ 'scr:open': 5, 'scr:billed': 99 }, <StatTiles tiles={tiles} memoryPrefix="scr" />))
    expect(html).toContain('>5<')
    expect(html).not.toContain('>12<')
    expect(html).toContain('$12,400')
  })
  it('a screen that passes no prefix is never remembered', () => {
    expect(renderToStaticMarkup(withMemory({ 'scr:open': 5 }, <StatTiles tiles={[{ key: 'open', label: 'Open', value: 12 }]} />))).toContain('>12<')
  })
  it('a money tile is never counted or remembered, whatever its text', () => {
    const html = renderToStaticMarkup(withMemory({ 'scr:billed': 5 }, <StatTiles tiles={[{ key: 'billed', label: 'Billed', money: true, value: '$12,400' }]} memoryPrefix="scr" />))
    expect(html).toContain('$12,400')
  })
  it('a tile with no key is never remembered', () => {
    expect(renderToStaticMarkup(withMemory({ 'scr:': 3 }, <StatTiles tiles={[{ label: 'Open', value: 12 }]} memoryPrefix="scr" />))).toContain('>12<')
  })
})

describe('classic dashboard', () => {
  const render = (role: string, memory: Record<string, number> = {}) =>
    renderToStaticMarkup(withMemory(memory, <DashboardClient profile={{ ...HARNESS_DASHBOARD.profile, role }} stats={HARNESS_DASHBOARD.stats} progress={HARNESS_DASHBOARD.progress} pendingPrompts={[]} settings={{}} />))
  it('unremembered counts, goal bars and the account overview show real values', () => {
    const html = render('setter')
    expect(html).toContain('>412<')
    expect(html).toContain('412 / 100')
    expect(html).toContain('>120<')
  })
  it('a remembered stat starts from the last value seen, the rest stay real', () => {
    const html = render('setter', { 'classic:week:stat:doors': 300, 'classic:week:goal:doors:n': 250 })
    expect(html).toContain('>300<')
    expect(html).toContain('250 / 100')
    expect(html).toContain('>96<')
  })
  it('estimated pay (money) is never counted or remembered: its real figure', () => {
    expect(render('setter', { 'classic:week:stat:doors': 300 })).toContain('$0')
  })
  it('the team scoreboard numbers are real values (never remembered)', () => {
    const member = { id: 'm1', name: 'Sam Setter', role: 'setter', doorsKnocked: 120, contacts: 30, inspectionsSet: 4, inspectionsReceived: 3, sits: 3, sales: 1, closeRate: '33', efficiency: '20' }
    const board = () => <TeamScoreboardView orgProfile={{ terms: {} } as never} canvassing isManager={false} showSetterStack showCloserStack={false} filteredSetterStats={[member]} filteredCloserStats={[]} teamMemberCount={1} distinctDealCounts={null} loadingStats={false} periodLabel="this week" />
    // Never remembered (a cell per person per column would fill the 2 KB cookie): real values even with a stray stored one.
    const html = renderToStaticMarkup(withMemory({ 'b:m1:s.doors': 80 }, board()))
    expect(html).toContain('>120<')
    expect(html).not.toContain('>80<')
  })
})

describe('GoalBar', () => {
  const bar = (key?: string) => <GoalBar label="Doors" current={40} goal={100} color="bg-blue-500" memoryKey={key} />
  it('real value and a bar at the real share without memory; a remembered bar starts where it was', () => {
    expect(renderToStaticMarkup(bar())).toContain('40 / 100')
    expect(renderToStaticMarkup(bar())).toContain('width:40%')
    const html = renderToStaticMarkup(withMemory({ 'g:n': 10, 'g:bar': 0.1 }, bar('g')))
    expect(html).toContain('10 / 100')
    expect(html).toContain('width:10%')
  })
})

describe('Ops dashboard', () => {
  const view = () => <OpsDashboardView {...(HARNESS_OPS_DASHBOARD as unknown as React.ComponentProps<typeof OpsDashboardView>)} />
  it('pipeline tiles and totals show real values; a remembered one starts from the last look', () => {
    const html = renderToStaticMarkup(withMemory({}, view()))
    expect(html).toContain('>7<')
    expect(html).toContain('35 active jobs')
    const remembered = renderToStaticMarkup(withMemory({ 'opsview:sold': 2 }, view()))
    expect(remembered).toContain('>2<')
    expect(remembered).toContain('35 active jobs')
  })
})

describe('Sisu', () => {
  const props = HARNESS_INCENTIVES as unknown as React.ComponentProps<typeof IncentivesClient>
  it('hero number, chips and goal progress show real values; remembered ones start from the last look', () => {
    const html = renderToStaticMarkup(withMemory({}, <IncentivesClient {...props} />))
    expect(html).toContain('whitespace-nowrap tabular-nums">212<')
    const remembered = renderToStaticMarkup(withMemory({ 'sisu:hero:doors2': 150, 'sisu:hero:primary': 1 }, <IncentivesClient {...props} />))
    expect(remembered).toContain('whitespace-nowrap tabular-nums">150<')
    expect(remembered).toContain('>1<')
  })
  it('dollars won in heats is real money from the first paint, never remembered', () => {
    const won = { ...props, activeSpiffs: [{ ...(props.activeSpiffs[0] as object), qualified: true, payout_amount: 250 }] } as unknown as typeof props
    expect(renderToStaticMarkup(withMemory({ 'sisu:hero:won': 1 }, <IncentivesClient {...won} />))).toContain('$250')
  })
  it('a dollars heat (closed revenue) is never remembered', () => {
    const revenue = { ...props, activeSpiffs: [{ ...(props.activeSpiffs[0] as object), trigger_metric: 'closed_revenue', threshold: 20000, currentValue: 5000 }] } as unknown as typeof props
    const html = renderToStaticMarkup(withMemory({ 'sisu:heat:h1:n': 1, 'sisu:heat:h1:bar': 0.9 }, <IncentivesClient {...revenue} />))
    expect(html).toContain('5,000')
  })
})
