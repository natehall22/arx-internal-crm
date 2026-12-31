/**
 * Sisu leaderboard — dashboard-parity date filtering.
 *
 * Covers the two halves of the feature:
 *  - UI: the picker renders, the default period costs no extra fetch, changing the
 *    period refetches with the same query params the dashboard uses, and a custom
 *    range only queries once both ends are picked.
 *  - Team / Region / National picker and server-computed Top Movers (scope rules themselves:
 *    lib/__tests__/sisu-rankings.test.ts).
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { LeaderboardSection } from '@/app/sisu/IncentivesClient'
import { isCalendarDateString, isTimeFrame } from '@/lib/time-frames'

type Entry = {
  user_id: string
  full_name: string
  role: string
  primary_metric: number
  doors_knocked: number
  rank: number
  badge_count: number
}

function entry(overrides: Partial<Entry> & { user_id: string; rank: number }): Entry {
  return {
    full_name: `Rep ${overrides.user_id}`,
    role: 'canvasser',
    primary_metric: 10,
    doors_knocked: 100,
    badge_count: 0,
    ...overrides,
  }
}

const weekBoard = {
  setters: [
    entry({ user_id: 'u1', full_name: 'Week Winner', rank: 1, primary_metric: 9 }),
    entry({ user_id: 'u2', full_name: 'Week Runner', rank: 2, primary_metric: 4 }),
  ],
  closers: [],
  asOf: '2026-08-25T12:00:00.000Z',
}

const monthBoard = {
  setters: [entry({ user_id: 'u3', full_name: 'Month Winner', rank: 1, primary_metric: 40 })],
  closers: [],
  asOf: '2026-08-25T12:05:00.000Z',
}

function renderSection() {
  render(
    <LeaderboardSection
      leaderboard={weekBoard}
      loading={false}
      error={false}
      activeRoleTab="setters"
      setActiveRoleTab={() => {}}
      currentUserId="u2"
      leaderboardAsOf={new Date(weekBoard.asOf)}
    />,
  )
  openFilter()
}

/** Area, dates and Top Movers live behind one Filter button. */
function openFilter() {
  fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
}

describe('Sisu leaderboard date filter', () => {
  let fetchMock: jest.Mock

  beforeEach(() => {
    window.localStorage.clear()
    fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => monthBoard,
    }))
    global.fetch = fetchMock
  })

  it('offers the same timeframe options as the dashboard and defaults to this week', () => {
    renderSection()
    const select = screen.getByLabelText('Leaderboard time period') as HTMLSelectElement
    expect(select.value).toBe('week')
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      'today',
      'yesterday',
      'week',
      'last_week',
      'month',
      'last_month',
      'quarter',
      'year',
      'all',
      'custom',
    ])
  })

  it('renders the default week rankings without an extra request', () => {
    renderSection()
    expect(screen.getByText('Week W.')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refetches with ?timeframe= and swaps in the new rankings', async () => {
    renderSection()

    fireEvent.change(screen.getByLabelText('Leaderboard time period'), {
      target: { value: 'last_month' },
    })

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/sisu/leaderboard?timeframe=last_month')
    expect(init.method).toBe('POST')

    expect(await screen.findByText('Month W.')).toBeInTheDocument()
    expect(screen.queryByText('Week W.')).not.toBeInTheDocument()
  })

  it('waits for both ends of a custom range before querying', async () => {
    renderSection()

    fireEvent.change(screen.getByLabelText('Leaderboard time period'), {
      target: { value: 'custom' },
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText(/Pick a start and end date/i)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Custom range start date'), {
      target: { value: '2026-07-01' },
    })
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Custom range end date'), {
      target: { value: '2026-07-31' },
    })

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/sisu/leaderboard?timeframe=custom&startDate=2026-07-01&endDate=2026-07-31',
    )
  })

  it('Team / Region / National refetch with ?scope= (44px targets, current scope pressed)', async () => {
    renderSection()
    const group = screen.getByRole('group', { name: 'Leaderboard scope' })
    const national = screen.getByRole('button', { name: 'National' })
    expect(group).toContainElement(national)
    expect(national.className).toMatch(/min-h-tap/)
    fireEvent.click(national)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe('/api/sisu/leaderboard?timeframe=week&scope=national')
    await screen.findByText('Month W.')
    expect(screen.getByRole('button', { name: 'National' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('Top Movers come from the server (rank_change), not the browser', async () => {
    render(
      <LeaderboardSection
        leaderboard={{
          ...weekBoard,
          movementWindow: 'today',
          setters: [
            { ...weekBoard.setters[0], rank_change: 0, previous_rank: 1 },
            { ...weekBoard.setters[1], rank_change: 2, previous_rank: 4 },
          ],
        }}
        loading={false}
        error={false}
        activeRoleTab="setters"
        setActiveRoleTab={() => {}}
        currentUserId="u2"
        leaderboardAsOf={new Date(weekBoard.asOf)}
      />,
    )
    openFilter()
    fireEvent.click(screen.getByRole('button', { name: 'Top Movers' }))
    expect(screen.getByText('↑2 today')).toBeInTheDocument()
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('sisu_lb_ranks_'))).toEqual([])
  })

  it('a past period with no activity does not say "Be the first"', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ setters: [], closers: [], asOf: '2026-08-25T12:00:00.000Z', endDate: '2026-08-01T04:00:00.000Z' }),
    })
    renderSection()
    fireEvent.change(screen.getByLabelText('Leaderboard time period'), { target: { value: 'last_month' } })
    expect(await screen.findByText('No activity for last month.')).toBeInTheDocument()
    expect(screen.queryByText(/Be the first/)).not.toBeInTheDocument()
  })

  it('surfaces a failed filtered load instead of showing stale rankings', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) })
    renderSection()

    fireEvent.change(screen.getByLabelText('Leaderboard time period'), {
      target: { value: 'year' },
    })

    expect(await screen.findByText('Leaderboard unavailable')).toBeInTheDocument()
  })
})

describe('timeframe / date param guards', () => {
  it('accepts only the shared timeframe list', () => {
    expect(isTimeFrame('week')).toBe(true)
    expect(isTimeFrame('custom')).toBe(true)
    expect(isTimeFrame('all_time')).toBe(false)
    expect(isTimeFrame("week'; drop table users;--")).toBe(false)
    expect(isTimeFrame(null)).toBe(false)
  })

  it('rejects calendar dates that do not exist or are malformed', () => {
    expect(isCalendarDateString('2026-07-31')).toBe(true)
    expect(isCalendarDateString('2026-02-30')).toBe(false)
    expect(isCalendarDateString('2026-13-01')).toBe(false)
    expect(isCalendarDateString('07/31/2026')).toBe(false)
    expect(isCalendarDateString('')).toBe(false)
    expect(isCalendarDateString(undefined)).toBe(false)
  })
})

describe('points board', () => {
  const pointsBoard = { ...weekBoard, all: [entry({ user_id: 'u9', full_name: 'Points Winner', rank: 1, primary_metric: 1240, doors_knocked: 0 }), entry({ user_id: 'u2', full_name: 'Week Runner', rank: 2, primary_metric: 0, doors_knocked: 0 })] }
  const board = (tab: 'setters' | 'points') => <LeaderboardSection leaderboard={weekBoard} loading={false} error={false} activeRoleTab={tab} setActiveRoleTab={() => {}} currentUserId="u2" leaderboardAsOf={new Date(weekBoard.asOf)} />
  const answer = (body: unknown) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => body })) as never }

  it('asks once with metric=points, shows everyone on one board, and going back needs no new read', async () => {
    answer(pointsBoard)
    const view = render(board('points'))
    expect(await screen.findByText('Points W.')).toBeInTheDocument()
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toBe('/api/sisu/leaderboard?timeframe=week&metric=points')
    view.rerender(board('setters'))
    expect(await screen.findByText('Week W.')).toBeInTheDocument()
    expect(screen.queryByText('Points W.')).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
  it('nobody has points: one plain line, not a list of zeros', async () => {
    answer({ ...pointsBoard, all: pointsBoard.all.map((r) => ({ ...r, primary_metric: 0, rank: 1 })) })
    render(board('points'))
    expect(await screen.findByText('No points earned for this week yet.')).toBeInTheDocument()
    expect(screen.queryByText('Points W.')).toBeNull()
  })
  it('a company that does not use points gets no Points choice', () => {
    render(<LeaderboardSection leaderboard={weekBoard} loading={false} error={false} activeRoleTab="setters" setActiveRoleTab={() => {}} currentUserId="u2" leaderboardAsOf={null} showPoints={false} />)
    expect(screen.getByText('Setters')).toBeInTheDocument()
    expect(screen.queryByText('Points')).toBeNull()
  })
})
