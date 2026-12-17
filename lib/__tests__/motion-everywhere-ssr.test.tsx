/** @jest-environment node */
/**
 * The moving numbers wired through the dashboards, Sisu, the Ops dashboard, the work board's stage strip and the StatTiles kit:
 * the SERVER HTML always carries the REAL values (never a false 0), held invisible only until the page runs.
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
import { StageStrip } from '@/components/ops/StageStrip'
import TeamScoreboardView from '@/components/dashboard/TeamScoreboardView'
import { StatTiles } from '@/components/ui/stat-tiles'
import { HARNESS_DASHBOARD, HARNESS_INCENTIVES, HARNESS_OPS_DASHBOARD } from '@/e2e/fixtures'


describe('StatTiles kit: every screen that uses it', () => {
  const tiles = [
    { key: 'open', label: 'Open', value: 12 },
    { key: 'none', label: 'Unloaded', value: null },
    { key: 'billed', label: 'Billed', value: '$12,400' },
  ]
  it('a count shows its real value, held until mounted; money and a dash are plain', () => {
    const html = renderToStaticMarkup(<StatTiles tiles={tiles} />)
    expect(html).toContain('>12<')
    expect(html).toContain('count-pre')
    expect(html).toContain('$12,400')
    expect(html).toContain('>—<')
  })
  it('a money tile is never counted: no held class', () => {
    const html = renderToStaticMarkup(<StatTiles tiles={[{ key: 'billed', label: 'Billed', money: true, value: '$12,400' }]} />)
    expect(html).toContain('$12,400')
    expect(html).not.toContain('count-pre')
  })
})

describe('work board stage strip', () => {
  it('every stage count and the stuck count carry their real value and count', () => {
    const html = renderToStaticMarkup(<StageStrip onJump={() => undefined} tiles={[{ key: 'to_schedule', count: 8, stuck: 3 }, { key: 'scheduled', count: 5, stuck: null }, { key: 'done', count: 0, stuck: 0 }]} />)
    expect(html).toContain('>8<')
    expect(html).toContain('>3<')
    expect(html).toContain(' stuck')
    expect(html).toContain('>5<')
    expect(html.match(/count-pre/g)?.length).toBe(4) // 8, 3, 5, 0
    expect(html).toContain('tabular-nums')
  })
})

describe('classic dashboard', () => {
  const render = (role: string) =>
    renderToStaticMarkup(<DashboardClient profile={{ ...HARNESS_DASHBOARD.profile, role }} stats={HARNESS_DASHBOARD.stats} progress={HARNESS_DASHBOARD.progress} pendingPrompts={[]} settings={{}} />)
  it('counts, goal bars and the account overview show real values', () => {
    const html = render('setter')
    expect(html).toContain('>412<')
    expect(html).toContain('412 / 100')
    expect(html).toContain('>120<')
  })
  it('estimated pay (money) is its real figure', () => {
    expect(render('setter')).toContain('$0')
  })
  it('the team scoreboard numbers are real values', () => {
    const member = { id: 'm1', name: 'Sam Setter', role: 'setter', doorsKnocked: 120, contacts: 30, inspectionsSet: 4, inspectionsReceived: 3, sits: 3, sales: 1, closeRate: '33', efficiency: '20' }
    const html = renderToStaticMarkup(<TeamScoreboardView orgProfile={{ terms: {} } as never} canvassing isManager={false} showSetterStack showCloserStack={false} filteredSetterStats={[member]} filteredCloserStats={[]} teamMemberCount={1} distinctDealCounts={null} loadingStats={false} periodLabel="this week" />)
    expect(html).toContain('>120<')
  })
})

describe('GoalBar', () => {
  it('real value and a bar at the real share, held until mounted; money is not held', () => {
    const html = renderToStaticMarkup(<GoalBar label="Doors" current={40} goal={100} color="bg-blue-500" />)
    expect(html).toContain('40 / 100')
    expect(html).toContain('width:40%')
    expect(html).toContain('count-pre')
    expect(renderToStaticMarkup(<GoalBar label="Sold" current={40} goal={100} color="bg-blue-500" money />)).not.toContain('count-pre')
  })
})

describe('Ops dashboard', () => {
  it('pipeline tiles and totals show real values', () => {
    const html = renderToStaticMarkup(<OpsDashboardView {...(HARNESS_OPS_DASHBOARD as unknown as React.ComponentProps<typeof OpsDashboardView>)} />)
    expect(html).toContain('>7<')
    expect(html).toContain('>35<')
  })
})

describe('Sisu', () => {
  const props = HARNESS_INCENTIVES as unknown as React.ComponentProps<typeof IncentivesClient>
  it('hero number, chips and goal progress show real values', () => {
    expect(renderToStaticMarkup(<IncentivesClient {...props} />)).toContain('count-pre" style="min-width:3ch">212<')
  })
  it('dollars won in heats is real money', () => {
    const won = { ...props, activeSpiffs: [{ ...(props.activeSpiffs[0] as object), qualified: true, payout_amount: 250 }] } as unknown as typeof props
    expect(renderToStaticMarkup(<IncentivesClient {...won} />)).toContain('$250')
  })
  it('a dollars heat (closed revenue) is drawn at its real value, never held', () => {
    const revenue = { ...props, activeSpiffs: [{ ...(props.activeSpiffs[0] as object), trigger_metric: 'closed_revenue', threshold: 20000, currentValue: 5000 }] } as unknown as typeof props
    expect(renderToStaticMarkup(<IncentivesClient {...revenue} />)).toContain('5,000')
  })
})
