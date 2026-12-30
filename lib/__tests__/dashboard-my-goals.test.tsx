/** Dashboard "My goals": sales a month only, and a way to Team Coaching for people who may open it. */
import { fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams() }))
import DashboardClient from '@/app/dashboard/DashboardClient'
import { COACHING_ROLES } from '@/lib/reports-tabs'

const STATS = { totalLeads: 0, newLeads: 0, totalOpportunities: 0, openOpportunities: 0, totalProjects: 0, activeProjects: 0, closeRate: null, efficiency: null, doorsKnockedThisWeek: 0, contactsThisWeek: 0, inspectionsSetThisWeek: 0, sitsThisWeek: 0, salesThisWeek: 0 }
/** One list, as the page passes it: the component's own default is a new one each time it draws, which would never settle. */
const NOBODY: never[] = []
const zero = { current: 0, goal: 0 }
let goals: Record<string, unknown> | null
let asked: string[] = []
beforeEach(() => {
  goals = { annual_income_goal: 150000, avg_deal_value: 17000, close_rate_override: null, stick_rate_override: null }
  asked = []
  global.fetch = jest.fn(async (u: string) => { asked.push(String(u)); return { ok: true, status: 200, json: async () => (String(u).includes('/coaching/goals') ? { goals, commissionRate: 7 } : {}) } }) as never
})
const open = async (role: string) => {
  render(<DashboardClient embedded sections={['my-goals']} profile={{ id: 'me', role, full_name: 'Me' }} stats={STATS} progress={{ doors_knocked: zero, contacts: zero, inspections: zero, sales: zero }} pendingPrompts={[]} settings={{}} teamMemberStats={NOBODY} setterTeamStats={NOBODY} closerTeamStats={NOBODY} />)
  fireEvent.click(await screen.findByRole('button', { name: /My Goals/ }))
}
it('shows the sales a month Team Coaching shows, no sets or sits of its own, and asks for nothing else', async () => {
  await open('rep')
  expect(await screen.findByText('Sales/month needed')).toBeTruthy()
  expect(screen.getByText('11')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/Sets\/day|Sits\/week|sets\/day|sits\/wk/)
  expect(asked.filter((u) => u.includes('/api/coaching/'))).toEqual(['/api/coaching/goals?userId=me'])
})
it.each([...COACHING_ROLES])('%s gets the link: the page lets them in, and a rep lands on their own', async (role) => {
  await open(role)
  expect((await screen.findByRole('link', { name: /See what it takes/ })).getAttribute('href')).toBe('/reports/coaching')
})
it.each(['operations', 'office', 'inside_sales', 'field_tech'])('%s gets no link: the page would turn them away', async (role) => {
  await open(role)
  await screen.findByText('Sales/month needed')
  expect(screen.queryByRole('link')).toBeNull()
})
it('no goals yet: the same rule for "Set goals"', async () => {
  goals = null
  await open('operations')
  await screen.findByText('No goals set yet.')
  expect(screen.queryByRole('link')).toBeNull()
})
