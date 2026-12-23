import { render, screen } from '@testing-library/react'

import PayWeekClient from '@/components/payroll/PayWeekClient'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/payroll/PayWeekExtras', () => ({ AdvancesSection: () => null, PayWeekExports: () => null, PaySheetButton: () => null }))
jest.mock('@/components/payroll/JobSplitSheet', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/payroll/PayWeekScheduleSheet', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/payroll/PayPreviewCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/payroll/AccountingPayCard', () => ({ __esModule: true, default: () => <p>Approved pay email</p> }))

const person = { userId: 'u1', name: 'Jordan Vale', roleLabel: 'Closer', total: 4200.5, raw: 4200.5, hoursMissing: false, lines: [] }
/** ONE week; each state below changes only what the server would. */
const base = {
  period: { id: 'p1', weekStart: '2099-11-30', weekEnding: '2099-12-06', payDate: '2099-12-11', clock: { timeZone: 'America/New_York', prevCutoffAt: null } },
  schedule: { words: 'Monday to Sunday, paid Friday' },
  state: 'draft', canApprove: true, blockedBy: null,
  totals: { amount: 4200.5, people: 1 },
  needs: [], warnings: [], people: [person], jobs: [], waiting: [],
  nextWeek: null, earlier: [], advances: [], directory: [], backlog: { jobs: 0, amount: 0, since: '2099-11-01' },
}
const serve = (viewer: object, over: object = {}) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ...base, ...over, viewer }) })) as never }
const owner = { canApprove: true, canEditSchedule: true }
const noPlan = { kind: 'plans', text: '1 person has no pay plan, so they are paid nothing', names: ['Evan Waltz'], href: '/admin/comp-plans' }

describe('Payroll: one top line, one state, one Approve', () => {
  it('top line: the week and payday in plain words, no stat tiles', async () => {
    serve(owner)
    render(<PayWeekClient />)
    await screen.findByText('Pay week Nov 30 – Dec 6')
    expect(screen.getByTestId('pay-week-headline').textContent).toContain('Payday Fri Dec 11')
    expect(screen.queryByText('Total to pay')).toBeNull()
    expect(screen.queryByText('rolls to next week')).toBeNull()
  })
  it('ready: the people list and one "Approve $X for N people" in the bottom bar', async () => {
    serve(owner)
    render(<PayWeekClient />)
    await screen.findByText('Jordan Vale')
    const bar = screen.getByTestId('page-bottom-bar')
    expect(bar.textContent).toContain('Approve $4,200.50 for 1 person')
    expect(bar.className).toMatch(/fixed/)
    expect(bar.className).toMatch(/md:left-60/)
    expect(bar.className).toMatch(/print:hidden/)
    expect(screen.queryByTestId('pay-week-fix')).toBeNull()
  })
  it('nothing to pay: calm line, no Approve button, no $0 anywhere', async () => {
    serve(owner, { canApprove: false, totals: { amount: 0, people: 0 }, people: [] })
    render(<PayWeekClient />)
    await screen.findByText('Nothing to pay this week')
    expect(screen.queryByTestId('page-bottom-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
    expect(document.body.textContent).not.toContain('$0.00')
  })
  it('needs a fix (Precision, Dec 23): the person by name with the one button that fixes it; nothing to pay = no Approve', async () => {
    serve(owner, { canApprove: false, totals: { amount: 0, people: 0 }, people: [], needs: [noPlan] })
    render(<PayWeekClient />)
    await screen.findByText('Needs a fix')
    expect(screen.queryByText('Fix before approving')).toBeNull()
    expect(screen.getByText('Evan Waltz has no pay plan, so they are paid nothing')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Choose a plan' }).getAttribute('href')).toBe('/admin/comp-plans')
    expect(screen.getByText('Nothing to pay this week')).toBeTruthy()
    expect(screen.queryByTestId('page-bottom-bar')).toBeNull()
  })
  it('fix + money to pay: the list AND the Approve (an item left undone waits for next week, as before)', async () => {
    serve(owner, { needs: [noPlan] })
    render(<PayWeekClient />)
    await screen.findByText('Fix before approving')
    expect(screen.getByTestId('page-bottom-bar').textContent).toContain('1 item above not done — it waits for next week.')
  })
  it('a payday that has gone by on an open week says so', async () => {
    serve(owner, { period: { ...base.period, weekStart: '2020-11-30', weekEnding: '2020-12-06', payDate: '2020-12-11' } })
    render(<PayWeekClient />)
    await screen.findByText('Pay week Nov 30 – Dec 6')
    expect(screen.getByTestId('pay-week-headline').textContent).toContain('Payday was Fri Dec 11')
    expect(screen.getByText('Not approved yet')).toBeTruthy()
  })
  it('the approved pay email is a setting, folded away on an open week', async () => {
    serve(owner)
    render(<PayWeekClient />)
    await screen.findByText('Jordan Vale')
    const settings = screen.getByTestId('payroll-settings') as HTMLDetailsElement
    expect(settings.open).toBe(false)
    expect(settings.textContent).toContain('Approved pay email')
  })
  it('office (not an owner) sees the amount and "an owner approves", never an Approve button', async () => {
    serve({ canApprove: false, canEditSchedule: false })
    render(<PayWeekClient />)
    await screen.findByText('Jordan Vale')
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
    expect(screen.getByTestId('page-bottom-bar').textContent).toContain('$4,200.50 for 1 person · an owner approves')
  })
  it('a blocked week shows Approve disabled with its reason', async () => {
    serve(owner, { canApprove: false, blockedBy: { code: 'minimum_unanswered', text: 'Answer the weekly minimum for 1 person first.', count: 1 } })
    render(<PayWeekClient />)
    await screen.findByText('Answer the weekly minimum for 1 person first.')
    expect((screen.getByRole('button', { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('an approved week: no bottom bar, the total at the bottom of the list', async () => {
    serve(owner, { state: 'approved' })
    render(<PayWeekClient />)
    await screen.findByText('Total paid')
    expect(screen.queryByTestId('page-bottom-bar')).toBeNull()
    expect(screen.queryByText('Fix before approving')).toBeNull()
    expect(screen.queryByText('Not approved yet')).toBeNull()
  })
})
