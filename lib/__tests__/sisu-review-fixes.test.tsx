/** Ties past the stage, a doors-only week, the board a contest's person page asks for, and the words on every Sisu page. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { LeaderboardSection } from '@/app/sisu/IncentivesClient'
import SisuLayout from '@/app/sisu/layout'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import { useSisuWords } from '@/components/sisu/words'
import { harnessSisuState } from '@/e2e/fixtures'
import { badgeCriteriaHint } from '@/lib/sisu-badges'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), usePathname: () => '/sisu', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/sisu/WinScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/company-look-server', () => ({ loadRequestSisuCss: async () => ':root{--theme-sisu-dark:#24357a}' }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { org_id: 'org-lawn' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/org-profile', () => {
  const real = jest.requireActual('@/lib/org-profile')
  return { ...real, loadOrgProfile: async () => real.resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 7 } }) }
})

afterEach(cleanup)

const rep = (n: number, value: number, rank: number, doors = 0) => ({ user_id: `u${n}`, full_name: `Rep${n} Person`, photo_url: null, role: 'sales_rep', rank, previous_rank: rank, rank_change: 0, primary_metric: value, doors_knocked: doors })
const section = (rows: ReturnType<typeof rep>[]) => (
  <LeaderboardSection leaderboard={{ closers: rows, setters: [], all: [], scope: 'team' } as never} loading={false} error={false} activeRoleTab="closers" setActiveRoleTab={() => undefined} currentUserId="u1" leaderboardAsOf={null} />
)

it('six tied for first: four on the stage, the other two in the list', () => {
  render(section([1, 2, 3, 4, 5, 6].map((n) => rep(n, 3, 1))))
  expect(within(screen.getByRole('region', { name: 'Leader' })).getAllByRole('listitem')).toHaveLength(4)
  const list = screen.getByRole('list', { name: 'Standings' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(2)
  expect(list.textContent).toMatch(/Rep5.*Rep6/)
  expect(document.querySelector('.sisu-zero-one')).toBeNull()
})

it('a doors-only week: no place, the doors', () => {
  render(section([rep(1, 0, 1, 12), rep(2, 0, 1, 1)]))
  const [a, b] = within(screen.getByRole('list', { name: 'Standings' })).getAllByRole('listitem')
  expect(a.textContent).toMatch(/Rep1 P\. \(you\)12doors$/)
  expect(b.textContent).toMatch(/Rep2 P\.1door$/)
})

it('a person opened from a contest is read on the company-wide board', async () => {
  const asked: string[] = []
  global.fetch = jest.fn(async (url: string) => { asked.push(url); return { ok: false, json: async () => null } }) as never
  render(<ContestBoardClient contestId="c1" initial={harnessSisuState('live') as never} />)
  fireEvent.click(within(screen.getByRole('region', { name: 'Standings' })).getAllByRole('button')[0])
  await act(async () => {})
  expect(asked.filter((u) => u.startsWith('/api/sisu/people/'))).toEqual([expect.stringContaining('?scope=national')])
})

it('every Sisu page has the company’s words', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => null })) as never
  function Hint() {
    return <p>{badgeCriteriaHint({ criteria_type: 'first_inspection_set', criteria_value: null } as never, useSisuWords())}</p>
  }
  render(await SisuLayout({ children: <Hint /> }))
  await act(async () => {})
  expect(Array.from(document.querySelectorAll('style'), (s) => s.textContent)).toContain(':root{--theme-sisu-dark:#24357a}')
  expect(screen.getByText(/Set your first/).textContent).toBe('Set your first estimate visit')
})
