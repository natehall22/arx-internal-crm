/**
 * The contest page's race and live line, the win screen (only once, only when final, this company only) and the chased
 * prize. Made-up people; the counts come through the real board on the in-memory database.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/reporting/period-metrics', () => ({ ...jest.requireActual('@/lib/reporting/period-metrics'), fetchPeriodMetricRows: jest.fn() }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), usePathname: () => '/sisu', useSearchParams: () => new URLSearchParams() }))

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import StoreClient from '@/components/sisu/StoreClient'
import WinScreen, { shareText } from '@/components/sisu/WinScreen'
import { HARNESS_SISU_STORE, harnessSisuState } from '@/e2e/fixtures'
import { fetchPeriodMetricRows, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { chasedPrize, readChase, writeChase } from '@/lib/sisu-chase'
import { loadContestBoard, type ContestBoard } from '@/lib/sisu-contests-db'
import { latestGain } from '@/lib/sisu-live'
import { BOARD_UNITS } from '@/lib/sisu-look'
import { agoWords, raceFor } from '@/lib/sisu-race'
import { loadUnseenWin, markWinSeen, seenWins, winSeenKey } from '@/lib/sisu-wins-db'
import { createFakeDb, missingRpc } from '@/lib/test-helpers/fake-db'

const sales = BOARD_UNITS.sales
const r = (id: string, name: string, value: number, rank: number) => ({ id, name, value, rank })

afterEach(() => {
  cleanup()
  jest.restoreAllMocks()
  window.localStorage.clear()
})

describe('your race', () => {
  const board = [r('a', 'Marcus Reed', 14, 1), r('b', 'Luis Moreno', 8, 2), r('me', 'Riley Morgan', 7, 3)]
  it('the person just ahead, and how many to pass them', () => {
    expect(raceFor(board, 'me', sales)).toMatchObject({ rival: { id: 'b' }, line: '2 more sales to pass Luis' })
  })
  it('the leader sees who is chasing', () => {
    expect(raceFor(board, 'a', sales)).toMatchObject({ rival: { id: 'b' }, line: 'Luis needs 7 more sales to pass you' })
  })
  it('a tie says tied', () => {
    expect(raceFor([...board, r('t', 'Kate Hall', 7, 3)], 'me', sales)).toMatchObject({ rival: { id: 't' }, line: 'Tied with Kate. 1 more sale to pass.' })
  })
  it('27th place, and 0 chases somebody with a number, never another 0', () => {
    const many = Array.from({ length: 26 }, (_, i) => r(`p${i}`, `Person ${i}`, 40 - i, i + 1))
    expect(raceFor([...many, r('me', 'Riley', 3, 27)], 'me', sales)).toMatchObject({ rival: { id: 'p25' }, line: '13 more sales to pass Person' })
    expect(raceFor([r('a', 'Marcus', 2, 1), r('z', 'Zed', 0, 2), r('me', 'Riley', 0, 2)], 'me', sales)).toMatchObject({ rival: { id: 'a' }, line: '3 more sales to pass Marcus' })
  })
  it('nothing when not entered, alone, or everyone is at 0', () => {
    expect(raceFor(board, 'nobody', sales)).toBeNull()
    expect(raceFor([board[2]], 'me', sales)).toBeNull()
    expect(raceFor(board.map((x) => ({ ...x, value: 0 })), 'me', sales)).toBeNull()
  })
  it('both bars are on one scale', () => {
    render(<ContestBoardClient contestId="c1" initial={harnessSisuState('live') as never} />)
    const widths = Array.from(within(screen.getByRole('region', { name: 'Your race' })).getByRole('heading', { name: 'Your race' }).closest('section')!.querySelectorAll<HTMLElement>('.sisu-bar')).map((b) => parseFloat(b.style.width))
    // Riley 7 beside Chris 8.
    expect(widths[0]).toBeCloseTo(87.5)
    expect(widths[1]).toBeCloseTo(100)
  })
  it('the page: leader with the margin, the race, second and third ringed; a season has no race or margin', () => {
    render(<ContestBoardClient contestId="c1" initial={harnessSisuState('live') as never} />)
    expect(screen.getByRole('region', { name: 'Leader' }).textContent).toContain('Leading by 2')
    expect(screen.getByRole('region', { name: 'Standings' }).querySelectorAll('.sisu-metal-silver, .sisu-metal-bronze')).toHaveLength(2)
    cleanup()
    render(<ContestBoardClient contestId="c1" initial={harnessSisuState('season') as never} />)
    expect(screen.queryByRole('region', { name: 'Your race' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Leader' }).textContent).not.toContain('Leading by')
  })
})

// ─── The live line ─────────────────────────────────────────────────────────────

const ORG = 'org-1'
const NOW = new Date('2026-12-15T22:00:00.000Z')
const u = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWNER, DANA, LUIS, OUTSIDER] = [u(1), u(11), u(12), u(99)]
const C1 = 'cccccccc-0000-4000-8000-000000000001'
const none = (): PeriodMetricRows => ({ doors: [], sets: [], sits: [], sales: [], calendar: [] })
const sale = (closer: string | null, setter: string | null, at: string, n = 1) => ({ key: `d${n}`, opportunity_id: `d${n}`, soft_wash: false, closer_user_id: closer, setter_user_id: setter, at })

function world(contest: Record<string, unknown> = {}, extra: Record<string, Array<Record<string, unknown>>> = {}) {
  const person = (id: string, name: string) => ({ id, org_id: ORG, full_name: name, role: 'sales_rep', manager_user_id: null, show_in_reports: true, active: true, custom_role_id: null, ui_prefs: null })
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
      users: [person(OWNER, 'Olive Owner'), person(DANA, 'Dana Kim'), person(LUIS, 'Luis Moreno')],
      custom_roles: [],
      sisu_contests: [{ id: C1, org_id: ORG, created_by: OWNER, name: 'Spring Sign-Up', format: 'blitz', metric: 'sales', starts_at: '2026-12-10T05:00:00.000Z', ends_at: '2026-12-20T05:00:00.000Z', parent_id: null, rewards: [{ place: 1, cash: 50, points: null, prize: 'Travel mug' }], status: 'open', placed_at: null, settled_at: null, refreshed_at: null, ...contest }],
      sisu_contest_entrants: [DANA, LUIS].map((id, i) => ({ id: `e${i}`, org_id: ORG, contest_id: C1, user_id: id, team_manager_id: null, value: null, rank: null, place: null, passed_alert_at: null })),
      sisu_store_items: [],
      notifications: [],
      ...extra,
    },
    { rpc: missingRpc('set_user_ui_pref') }
  )
}
const viewer = { id: DANA, role: 'sales_rep' }

describe('the live line', () => {
  const names = new Map([[DANA, 'Dana Kim'], [LUIS, 'Luis Moreno'], [OUTSIDER, 'Otto Other']])
  const ranked = [{ user_id: DANA, lane: 'closers' }, { user_id: LUIS, lane: 'closers' }]
  const gain = (rows: Partial<PeriodMetricRows>, metric: 'sales' | 'sat' | 'doors' = 'sales') => latestGain({ ...none(), ...rows }, ranked, metric, new Set(), names, NOW)

  it('the newest gain of somebody in the contest: first name, what, when', () => {
    expect(gain({ sales: [sale(LUIS, null, '2026-12-15T20:00:00Z', 1), sale(DANA, null, '2026-12-15T21:58:00Z', 2), sale(OUTSIDER, null, '2026-12-15T21:59:00Z', 3)] })).toEqual({ id: DANA, name: 'Dana', did: 'sold a job', at: '2026-12-15T21:58:00.000Z' })
    expect(agoWords('2026-12-15T21:58:00Z', NOW.toISOString())).toBe('2 min ago')
  })
  it('a sale two people share names the closer', () => {
    expect(gain({ sales: [sale(LUIS, DANA, '2026-12-15T21:00:00Z')] })?.name).toBe('Luis')
  })
  it('nothing older than a day, nothing from the future, and no sits', () => {
    expect(gain({ sales: [sale(DANA, null, '2026-12-14T21:00:00Z')] })).toBeNull()
    expect(gain({ sales: [sale(DANA, null, '2026-12-16T21:00:00Z')] })).toBeNull()
    expect(gain({ sits: [{ opportunity_id: 'd1', closer_user_id: DANA, setter_user_id: null, at: '2026-12-15T21:00:00Z' }] }, 'sat')).toBeNull()
  })
  it('comes with the board, from this company’s rows only, and only while live', async () => {
    ;(fetchPeriodMetricRows as jest.Mock).mockReset().mockResolvedValue({ ...none(), sales: [sale(DANA, null, '2026-12-15T21:58:00.000Z')] })
    const board = await loadContestBoard(world().client, ORG, viewer, C1, NOW)
    expect(board?.latest).toEqual({ id: DANA, name: 'Dana', did: 'sold a job', at: '2026-12-15T21:58:00.000Z' })
    expect((fetchPeriodMetricRows as jest.Mock).mock.calls.length).toBe(1)
    expect((fetchPeriodMetricRows as jest.Mock).mock.calls[0][1].orgId).toBe(ORG)
    expect(JSON.stringify(board?.latest)).not.toMatch(/\$|"d1"/)
    expect((await loadContestBoard(world({ ends_at: '2026-12-15T21:59:00.000Z' }).client, ORG, viewer, C1, NOW))?.latest).toBeNull()
    expect(await loadContestBoard(world().client, 'org-2', viewer, C1, NOW)).toBeNull()
  })
})

// ─── The win screen ────────────────────────────────────────────────────────────

describe('the win screen', () => {
  const final = { status: 'settled', ends_at: '2026-12-14T05:00:00.000Z', placed_at: '2026-12-14T06:00:00.000Z', settled_at: '2026-12-14T06:00:00.000Z' }
  const scored = (values: [number, number], org = ORG) => ({
    sisu_contest_entrants: [DANA, LUIS].map((id, i) => ({ id: `e${i}`, org_id: org, contest_id: C1, user_id: id, team_manager_id: null, value: values[i], rank: values[0] === values[1] ? 1 : i + 1, place: values[i] > 0 && (i === 0 || values[0] === values[1]) ? 1 : null, points_awarded: null, cash_amount: null, prize: null })),
  })
  const load = (db: ReturnType<typeof world>, prefs: unknown = null, who = viewer, org = ORG) => loadUnseenWin(db.client, org, who, prefs, NOW)

  it('only a final contest, only for somebody who was in it, only when somebody scored', async () => {
    expect((await load(world(final, scored([14, 9]))))?.id).toBe(C1)
    expect(await load(world({ ...final, status: 'settling' }, scored([14, 9])))).toBeNull()
    expect(await load(world({ ...final, status: 'cancelled' }, scored([14, 9])))).toBeNull()
    expect(await load(world(final, scored([0, 0])))).toBeNull()
    expect(await load(world(final, scored([14, 9])), null, { id: OWNER, role: 'owner' })).toBeNull()
    expect(await load(world({ ...final, settled_at: '2026-11-01T00:00:00.000Z' }, scored([14, 9])))).toBeNull()
  })
  it('once: seen is kept on the person, on every device', async () => {
    const db = world(final, scored([14, 9]))
    expect(await markWinSeen(db.client, ORG, DANA, null, C1)).toBe(true)
    const prefs = db.tables.users.find((x) => x.id === DANA)!.ui_prefs
    expect(seenWins(prefs)).toEqual([C1])
    expect(await load(db, prefs)).toBeNull()
  })
  it("another company's contest is never shown or marked", async () => {
    const db = world(final, scored([14, 9]))
    expect(await load(db, null, viewer, 'org-2')).toBeNull()
    expect(await markWinSeen(db.client, 'org-2', DANA, null, C1)).toBe(false)
    expect(db.tables.users.find((x) => x.id === DANA)!.ui_prefs).toBeNull()
  })

  it('two devices at once: each keeps the other’s', async () => {
    const db = world(final, scored([14, 9]))
    const C2 = 'cccccccc-0000-4000-8000-000000000002'
    db.tables.sisu_contests.push({ ...db.tables.sisu_contests[0], id: C2 })
    // Both read the profile before either saved.
    await Promise.all([markWinSeen(db.client, ORG, DANA, null, C1), markWinSeen(db.client, ORG, DANA, null, C2)])
    expect(seenWins({ [winSeenKey(C1)]: true, [winSeenKey(C2)]: true, other: 1 })).toEqual([C1, C2])
  })

  const board = async (values: [number, number]) => (await load(world(final, scored(values)))) as ContestBoard
  it('says who won, with no dollars in what is shared; a tie names everyone', async () => {
    expect(shareText(await board([14, 9]))).toBe('Dana K. wins: Spring Sign-Up, 14 sales.')
    expect(shareText(await board([9, 9]))).toBe('Dana K. and Luis M. tie for first: Spring Sign-Up, 9 sales each.')
  })
  it('asks once, shows, marks it seen, and Close closes it', async () => {
    const b = await board([14, 9])
    const calls: string[] = []
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
      return { ok: true, json: async () => ({ board: b }) }
    }) as never
    render(<WinScreen />)
    await act(async () => {})
    expect(screen.getByRole('dialog').textContent).toContain('Dana K. wins')
    expect(calls).toEqual(['GET /api/sisu/wins', `POST /api/sisu/wins {"contestId":"${C1}"}`])
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('never over somebody who is typing: not shown and not marked', async () => {
    const b = await board([14, 9])
    const calls: string[] = []
    global.fetch = jest.fn(async (url: string) => {
      calls.push(url)
      return { ok: true, json: async () => ({ board: b }) }
    }) as never
    const box = document.body.appendChild(document.createElement('input'))
    box.focus()
    render(<WinScreen />)
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls).toHaveLength(1)
    box.remove()
  })
  it('Share copies when the phone has no share sheet', async () => {
    const writeText = jest.fn(async () => undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    render(<WinScreen initial={await board([14, 9])} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share' })) })
    expect(writeText).toHaveBeenCalledWith('Dana K. wins: Spring Sign-Up, 14 sales.')
  })
})

// ─── My prize ──────────────────────────────────────────────────────────────────

describe('my prize', () => {
  const store = (over: Record<string, unknown> = {}) => <StoreClient initial={{ ...HARNESS_SISU_STORE, ...over } as never} />
  const mine = () => screen.getByRole('region', { name: 'My prize' })

  it('starts on the one they can get, with the one Request button on the page', () => {
    render(store())
    expect(within(mine()).getByRole('heading', { level: 2 }).textContent).toBe('Coffee gift card')
    expect(screen.getAllByRole('button', { name: 'Request' })).toHaveLength(1)
  })
  it('tapping another chases it, shows how far, and is kept on the phone', () => {
    render(store())
    fireEvent.click(screen.getByRole('button', { name: /Cooler backpack/ }))
    expect(mine().textContent).toContain('of 600 points')
    expect(mine().textContent).toContain('160 to go')
    expect(screen.queryByRole('button', { name: 'Request' })).toBeNull()
    expect(readChase()).toBe('i3')
    cleanup()
    render(store())
    expect(within(mine()).getByRole('heading', { level: 2 }).textContent).toBe('Cooler backpack')
  })
  it('never negative points', () => {
    render(store({ points: { balance: -50, held: 0, available: -50, history: [] } }))
    expect(document.body.textContent).not.toMatch(/-50|−50 points to spend/)
  })
  it('a browser that refuses storage still works', () => {
    jest.spyOn(window.localStorage.__proto__, 'getItem').mockImplementation(() => { throw new Error('denied') })
    jest.spyOn(window.localStorage.__proto__, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(readChase()).toBeNull()
    expect(() => writeChase('x')).not.toThrow()
    expect(chasedPrize([{ id: 'a' }, { id: 'b' }], 'gone', 'b')?.id).toBe('b')
  })
})
