import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import CommissionWidget from '@/components/CommissionWidget'
import { payRows, type MyCompPlan } from '@/components/payroll/MyCompPlanDialog'

jest.mock('@/components/PayCalculator', () => ({ __esModule: true, default: () => null }))

const PLAN = { name: 'Closer', plan_type: 'percentage', base_percentage: 7, hourly_rate: null, hybrid_components: null, volume_bonuses: [] } as unknown as MyCompPlan
const week = { periodId: null, amount: 0, state: 'estimate', weekStart: '2026-12-21', weekEnd: '2026-12-27', payDate: '2027-01-01', paydayPassed: false }

let clock = 1_800_000_000_000
let answers: Record<string, { ok: boolean; body: unknown }>
let asked: string[]
beforeEach(() => {
  clock += 60_000 // past the few seconds an answer is shared for
  jest.spyOn(Date, 'now').mockImplementation(() => clock)
  asked = []
  answers = { '/api/user/comp-plan': { ok: true, body: { hasCompPlan: false, compPlan: null } }, '/api/commissions/weekly': { ok: true, body: { pay: { current: week, coming: null, last: null } } } }
  global.fetch = jest.fn(async (url: string) => {
    asked.push(url)
    return { ok: answers[url].ok, status: answers[url].ok ? 200 : 500, json: async () => answers[url].body }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const settle = () => waitFor(() => expect(asked).toHaveLength(2))

test('a card drawn twice asks for the pay and the plan once each', async () => {
  answers['/api/user/comp-plan'].body = { hasCompPlan: true, compPlan: PLAN }
  const first = render(<CommissionWidget role="sales_rep" />)
  first.unmount()
  render(<CommissionWidget role="sales_rep" />)
  expect(await screen.findByText('Nothing yet')).toBeInTheDocument()
  expect([...asked].sort()).toEqual(['/api/commissions/weekly', '/api/user/comp-plan'])
})

test('nothing yet names the payday, not an expected check', async () => {
  render(<CommissionWidget role="sales_rep" />)
  expect(await screen.findByText('Payday Fri, Jan 1')).toBeInTheDocument()
  expect(screen.queryByText(/Expected/)).toBeNull()
})

test('no sales role and no plan: the card shows money owed, stays away with none', async () => {
  answers['/api/commissions/weekly'].body = { pay: { current: week, coming: { amount: 400, jobs: 1 }, last: null } }
  const { unmount } = render(<CommissionWidget role="admin" />)
  expect(await screen.findByText('Still to come')).toBeInTheDocument()
  expect(screen.queryByText('My Comp Plan')).toBeNull()
  unmount()
  clock += 60_000
  answers['/api/commissions/weekly'].body = { pay: { current: week, coming: null, last: null } }
  asked = []
  render(<CommissionWidget role="admin" />)
  await settle()
  expect(screen.queryByTestId('my-pay-card')).toBeNull()
})

test('no sales role and no plan: pay that did not load shows the error, and the card stays through the retry', async () => {
  answers['/api/commissions/weekly'].ok = false
  render(<CommissionWidget role="admin" />)
  expect(await screen.findByText('Could not load your pay.')).toBeInTheDocument()
  answers['/api/commissions/weekly'] = { ok: true, body: { pay: { current: { ...week, amount: 250 }, coming: null, last: null } } }
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(screen.getByTestId('my-pay-card')).toBeInTheDocument()
  expect(await screen.findByText('About $250')).toBeInTheDocument()
})

test('My Comp Plan shows the person’s own hourly rate, by payroll’s rule', () => {
  const hour = (p: Partial<MyCompPlan>) => payRows({ ...PLAN, ...p }).filter((r) => r.label === 'Each hour').map((r) => r.value)
  expect(hour({ plan_type: 'hourly', hourly_rate: 20 })).toEqual(['$20'])
  expect(hour({ plan_type: 'hourly', hourly_rate: 20, hourly_rate_override: 24.5 })).toEqual(['$24.50'])
  expect(hour({ plan_type: 'hybrid', hybrid_components: [{ type: 'percentage', rate: 3 }, { type: 'hourly', rate: 18 }], hourly_rate_override: 21 })).toEqual(['$21'])
  expect(hour({ hourly_rate_override: 21 })).toEqual(['$21'])
  expect(hour({})).toEqual([])
})
