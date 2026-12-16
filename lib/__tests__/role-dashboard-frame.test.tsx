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
import { roleFrameShowsCommission } from '@/lib/dashboard-roles'

const roofing = clientOrgProfile(resolveOrgProfile({ profile: { id: 'roofing' } }))
const prompt = { id: 'p1', prompt_at: '2026-12-16T15:00:00Z', snooze_count: 0, scheduled_appointments: { id: 'a1', leads: { homeowner_name: 'R. Hayes', address_text: '112 Maple St' } } }
const tile = { kind: 'tile' as const, key: 'win-rate', label: 'Win rate', display: 'percent' as const, value: 38, goal: null }

function draw(role: 'owner' | 'ops', userRole: string, pendingPrompts: unknown[]) {
  return render(
    <RoleDashboard firstName="Pat" role={role} cards={[tile]} layout={['win-rate']} offered={[]} custom={false} userId="u1"
      scoreboard={{ role: userRole, orgProfile: roofing, canvassing: true }}
      frame={{ pendingPrompts, badgeCount: 2, role: userRole, incentives: true, commission: roleFrameShowsCommission({ role: userRole }) }} />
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
  it('ops viewer: the outcome prompt too, and NO commission widget (the ops preset shows no money; operations never had it)', () => {
    draw('ops', 'operations', [prompt])
    expect(screen.getByText('OUTCOME PROMPT')).toBeTruthy()
    expect(screen.getByText('Status Updates Needed')).toBeTruthy()
    expect(screen.queryByText('COMMISSION')).toBeNull()
  })
  it('commission widget: kept for everyone who had it on the classic dashboard, never for operations or the Ops view', () => {
    expect(roleFrameShowsCommission({ role: 'sales_rep' })).toBe(true)
    expect(roleFrameShowsCommission({ role: 'admin' })).toBe(true)
    expect(roleFrameShowsCommission({ role: 'sales_manager' })).toBe(true)
    expect(roleFrameShowsCommission({ role: 'operations' })).toBe(false)
    expect(roleFrameShowsCommission({ role: 'operations', is_super_admin: true })).toBe(true) // the owner in the ops role saw the classic dashboard
    expect(roleFrameShowsCommission({ role: 'sales_rep', dashboard_view: 'ops' })).toBe(false)
    expect(roleFrameShowsCommission({ role: 'field_tech' })).toBe(false)
  })
  it('no due prompt = no pop-up and no reminder; a rep sees their badges line', () => {
    render(
      <RoleDashboard firstName="Pat" role="sales" cards={[tile]} layout={['win-rate']} offered={[]} custom={false} userId="u1"
        scoreboard={{ role: 'sales_rep', orgProfile: roofing, canvassing: true }}
        frame={{ pendingPrompts: [], badgeCount: 2, role: 'sales_rep', incentives: true, commission: roleFrameShowsCommission({ role: 'sales_rep' }) }} />
    )
    expect(screen.queryByText('OUTCOME PROMPT')).toBeNull()
    expect(screen.queryByText('Status Updates Needed')).toBeNull()
    expect(screen.getByText('2 badges earned')).toBeTruthy()
  })
})
