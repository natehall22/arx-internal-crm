// What the classic dashboard drew OUTSIDE its sections reaches EVERY role-dashboard viewer (review round 3): an owner or an ops
// person with a due inspection-outcome prompt still gets the pop-up and the reminder, with no classic section kept.
import { render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/components/InspectionStatusCard', () => ({ __esModule: true, default: () => <div>OUTCOME PROMPT</div> }))
jest.mock('@/components/UnpaidReferralsAlert', () => ({ __esModule: true, default: () => <div>UNPAID REFERRALS</div> }))
jest.mock('@/components/referral-partners/MyPartnersCard', () => ({ __esModule: true, default: () => <div>MY PARTNERS</div> }))
jest.mock('@/components/CommissionWidget', () => ({ __esModule: true, default: () => <div>COMMISSION</div> }))
jest.mock('@/components/dashboard/OpsDashboard', () => ({ __esModule: true, default: () => <div>OPS DASHBOARD</div> }))
jest.mock('@/components/dashboard/TeamScoreboardCard', () => ({ __esModule: true, default: () => <div>SCOREBOARD</div> }))

import RoleDashboard from '@/components/dashboard/RoleDashboard'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

const roofing = clientOrgProfile(resolveOrgProfile({ profile: { id: 'roofing' } }))
const prompt = { id: 'p1', prompt_at: '2026-12-16T15:00:00Z', snooze_count: 0, scheduled_appointments: { id: 'a1', leads: { homeowner_name: 'R. Hayes', address_text: '112 Maple St' } } }
const tile = { kind: 'tile' as const, key: 'win-rate', label: 'Win rate', display: 'percent' as const, value: 38, goal: null }

function draw(role: 'owner' | 'ops', userRole: string, pendingPrompts: unknown[]) {
  return render(
    <RoleDashboard firstName="Pat" role={role} cards={[tile]} layout={['win-rate']} offered={[]} custom={false} userId="u1"
      scoreboard={{ role: userRole, orgProfile: roofing, canvassing: true }}
      frame={{ pendingPrompts, badgeCount: 2, role: userRole, incentives: true }} />
  )
}

describe('role dashboards keep what the classic dashboard drew outside its sections', () => {
  beforeEach(() => { window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never })

  it('owner preset (no classic section kept): outcome prompt + reminder, Unpaid referrals, My Partners, commission widget', () => {
    draw('owner', 'admin', [prompt])
    expect(screen.getByText('OUTCOME PROMPT')).toBeTruthy()
    expect(screen.getByText('Status Updates Needed')).toBeTruthy()
    expect(screen.getByText('UNPAID REFERRALS')).toBeTruthy()
    expect(screen.getByText('MY PARTNERS')).toBeTruthy()
    expect(screen.getByText('COMMISSION')).toBeTruthy()
    expect(screen.queryByText(/badges earned/)).toBeNull() // owners never had the badges line (org-wide view)
  })
  it('ops viewer: the outcome prompt too', () => {
    draw('ops', 'operations', [prompt])
    expect(screen.getByText('OUTCOME PROMPT')).toBeTruthy()
    expect(screen.getByText('Status Updates Needed')).toBeTruthy()
  })
  it('no due prompt = no pop-up and no reminder; a rep sees their badges line', () => {
    render(
      <RoleDashboard firstName="Pat" role="sales" cards={[tile]} layout={['win-rate']} offered={[]} custom={false} userId="u1"
        scoreboard={{ role: 'sales_rep', orgProfile: roofing, canvassing: true }}
        frame={{ pendingPrompts: [], badgeCount: 2, role: 'sales_rep', incentives: true }} />
    )
    expect(screen.queryByText('OUTCOME PROMPT')).toBeNull()
    expect(screen.queryByText('Status Updates Needed')).toBeNull()
    expect(screen.getByText('2 badges earned')).toBeTruthy()
  })
})
