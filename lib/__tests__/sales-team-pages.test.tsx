/** Sales team screens (UI batch 7): the partner tiles filter the list, and nothing admin is open until asked for. */
import { GoalRing } from '@/components/ui/goal-ring'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/referral-partners' }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/components/reminders/RemindButton', () => function Stub() { return null })
jest.mock('@/components/referral-partners/TouchButtons', () => function Stub() { return null })

import PartnerDetailClient from '@/app/referral-partners/[id]/PartnerDetailClient'
import ReferralPartnersClient from '@/app/referral-partners/ReferralPartnersClient'

const partner = { id: 'rp1', name: 'Concord Realty', status: 'assigned', is_mine: true, days_until_open: 3, last_touched_at: '2026-10-10T12:00:00Z', type: { id: 't1', name: 'Realtor' }, assignee: { id: 'u1', full_name: 'Sam' }, type_id: 't1' }
const asked: string[] = []

beforeEach(() => {
  asked.length = 0
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  global.fetch = jest.fn(async (url: string) => {
    asked.push(String(url))
    const u = String(url)
    const body = u.includes('/summary') ? { assigned_count: 9, opening_soon_count: 1, open_count: 4, jobs_this_month: 2, jobs_prev_month_to_date: 1 }
      : u.includes('/referral-partners/rp1') ? { partner, can_work: true, can_manage: true, touches: [], assignment_log: [], referred_count: 3, jobs_sold: 1, revenue_sold: 100 }
      : { partners: [partner] }
    return { ok: true, status: 200, json: async () => body }
  }) as never
})

describe('referral partners', () => {
  it('a tile filters the list; tapping it again shows everyone', async () => {
    render(<ReferralPartnersClient types={[]} canManage />)
    const tile = await screen.findByRole('link', { name: /Open partners/ })
    fireEvent.click(tile)
    await waitFor(() => expect(asked.some((u) => u.includes('scope=open'))).toBe(true))
    expect(screen.getByRole('button', { name: 'Show all partners' })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /Open partners/ }))
    expect(screen.queryByRole('button', { name: 'Show all partners' })).toBeNull()
  })

  it('reassign and open-up stay closed until asked for', async () => {
    render(<PartnerDetailClient partnerId="rp1" types={[]} reps={[]} />)
    const open = await screen.findByRole('button', { name: 'Reassign or open up' })
    expect(screen.queryByRole('button', { name: 'Make open' })).toBeNull()
    fireEvent.click(open)
    expect(screen.getByRole('button', { name: 'Make open' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark Company Relationship' })).toBeTruthy()
  })
})

describe('goal ring past the goal', () => {
  it('shows more than 100% when asked to, with a full ring', () => {
    const { container } = render(<GoalRing over instant share={1.5} label="150 percent" />)
    expect(container.textContent).toBe('150%')
    const [drawn, whole] = container.querySelector('[data-ring-fill]')!.getAttribute('stroke-dasharray')!.split(' ')
    expect(drawn).toBe(whole)
  })
})
