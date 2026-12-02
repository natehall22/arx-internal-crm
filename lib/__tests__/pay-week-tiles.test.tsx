import { render, screen } from '@testing-library/react'

import PayWeekClient from '@/components/payroll/PayWeekClient'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/payroll/PayWeekExtras', () => ({ AdvancesSection: () => null, PayWeekExports: () => null, PaySheetButton: () => null }))
jest.mock('@/components/payroll/JobSplitSheet', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/payroll/PayWeekScheduleSheet', () => ({ __esModule: true, default: () => null }))

const base = {
  period: { id: 'p1', weekStart: '2026-11-30', weekEnding: '2026-12-06', payDate: '2026-12-11' },
  schedule: { words: 'Monday to Sunday, paid Friday' },
  state: 'draft', canApprove: true, blockedBy: null,
  totals: { amount: 4200.5, people: 3 },
  needs: [{ kind: 'hours', id: 'n1', userId: 'u1', name: 'Pat' }],
  warnings: [], people: [], jobs: [], waiting: [{ jobId: 'j1', jobNumber: '26-1', address: 'x', reason: 'r', who: [] }],
  nextWeek: null, earlier: [], advances: [], directory: [], backlog: { jobs: 0, amount: 0, since: '2026-11-01' },
}
const serve = (viewer: object, over: object = {}) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ...base, ...over, viewer }) })) as never }

describe('Pay this week: numbers on top, Approve in the one bottom bar', () => {
  it('shows the server totals as tiles and the owner Approve in the bottom bar', async () => {
    serve({ canApprove: true, canEditSchedule: true })
    render(<PayWeekClient />)
    await screen.findByText('Total to pay')
    expect(screen.getAllByText('$4,200.50').length).toBeGreaterThan(0)
    expect(screen.getByText('rolls to next week')).toBeTruthy()
    const bar = screen.getByTestId('page-bottom-bar')
    expect(bar.textContent).toContain('Approve $4,200.50')
    // Fixed at every width: never turns static, sits right of the sidebar from md, hidden in print.
    expect(bar.className).toMatch(/fixed/)
    expect(bar.className).not.toMatch(/(sm|lg):static/)
    expect(bar.className).toMatch(/md:left-60/)
    expect(bar.className).toMatch(/print:hidden/)
  })
  it('a non-owner gets no Approve button, only "an owner approves"', async () => {
    serve({ canApprove: false, canEditSchedule: false })
    render(<PayWeekClient />)
    await screen.findByText('Total to pay')
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
    expect(screen.getByTestId('page-bottom-bar').textContent).toContain('an owner approves')
  })
  it('a blocked week shows Approve disabled with its reason', async () => {
    serve({ canApprove: true }, { canApprove: false, blockedBy: { code: 'minimum_unanswered', text: 'Answer the weekly minimum for 1 person first.', count: 1 } })
    render(<PayWeekClient />)
    await screen.findByText('Answer the weekly minimum for 1 person first.')
    expect((screen.getByRole('button', { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('an approved week has no bottom bar and no waiting / needs tiles', async () => {
    serve({ canApprove: true }, { state: 'approved' })
    render(<PayWeekClient />)
    await screen.findByText('Total paid')
    expect(screen.queryByTestId('page-bottom-bar')).toBeNull()
    expect(screen.queryByText('Needs you')).toBeNull()
  })
})
