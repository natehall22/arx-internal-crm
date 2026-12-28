/**
 * The 2026-12-28 walkthrough: the New Lead form asks for what Leads needs, the job profit list names the whole customer, Ready to bill
 * sits above the phone menu, a finished job's words match its button, quoting a lead with no visit, and the small tap targets.
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))
const toastError = jest.fn()
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: (m: string) => toastError(m), success: jest.fn() }), Toaster: () => null }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgProfile: () => null, useOrgFeatures: () => ({}) }))
jest.mock('@/hooks/useOrgCategories', () => ({ useOrgCategories: () => [] }))
jest.mock('@/lib/org-profile', () => ({ t: (_p: unknown, k: string) => (k === 'leadName' ? 'Homeowner Name' : 'Inspection') }))

import LeadFormWithReferral from '@/components/LeadFormWithReferral'
import JobProfitTable from '@/components/admin/JobProfitTable'
import ReadyToBill from '@/components/billing/ReadyToBill'
import { NewQuoteButton } from '@/components/leads/LeadMore'
import { jobNextStep, pickDefaultJobTab, type NextStepInput } from '@/lib/job-tabs'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import { visibleNav } from '@/lib/nav-config'
import { navContextFor } from '@/lib/nav-context'
import { visibleSettingsGroups } from '@/lib/settings-registry'

const calls: Array<{ url: string; method: string }> = []
let answer: (url: string) => unknown = () => ({})
beforeEach(() => {
  calls.length = 0
  push.mockClear()
  toastError.mockClear()
  answer = () => ({})
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' })
    return { ok: true, status: 200, json: async () => answer(String(url)) }
  }) as never
})
const posts = (url: string) => calls.filter((c) => c.method === 'POST' && c.url === url).length

describe('1. New Lead: a name, and a phone or an email', () => {
  const create = () => fireEvent.click(screen.getByRole('button', { name: 'Create lead' }))
  it('blank: nothing is sent, both asks show beside their fields and the name has the focus', () => {
    render(<LeadFormWithReferral userId="u1" />)
    create()
    expect(posts('/api/leads')).toBe(0)
    expect(screen.getByText('Enter the homeowner name.')).toBeTruthy()
    expect(screen.getByText('Add a phone number or an email.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Homeowner Name'))
    expect(screen.queryByText('Lead saved successfully.')).toBeNull()
  })
  it('a name alone: the focus goes to the phone; spaces do not count', () => {
    render(<LeadFormWithReferral userId="u1" />)
    fireEvent.change(screen.getByLabelText('Homeowner Name'), { target: { value: 'Pat Lee' } })
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '   ' } })
    create()
    expect(posts('/api/leads')).toBe(0)
    expect(document.activeElement).toBe(screen.getByLabelText('Phone'))
  })
  it('a name and an email only saves', async () => {
    answer = () => ({ lead_id: 'l1' })
    render(<LeadFormWithReferral userId="u1" />)
    fireEvent.change(screen.getByLabelText('Homeowner Name'), { target: { value: 'Pat Lee' } })
    fireEvent.change(screen.getByPlaceholderText('name@email.com'), { target: { value: 'pat@example.com' } })
    create()
    await waitFor(() => expect(screen.getByText('Lead saved successfully.')).toBeTruthy())
    expect(posts('/api/leads')).toBe(1)
  })
})

describe('2. Job profit is offered to exactly who the page lets in', () => {
  const pages = (jobProfit?: boolean) => visibleNav(navContextFor({ role: 'operations', superAdmin: false, fullAccess: true, permissionNames: new Set(), permsReady: true, jobProfit })).sections.flatMap((s) => s.pages)
  it('the page rule: payroll role, reports:financials, no category limit', () => {
    expect(mayOpenJobProfit({ role: 'admin' }, true)).toBe(true)
    expect(mayOpenJobProfit({ role: 'operations' }, false)).toBe(false)
    expect(mayOpenJobProfit({ role: 'operations', category_limit: ['residential'] } as never, true)).toBe(false)
    expect(mayOpenJobProfit({ role: 'sales_manager' }, true)).toBe(false)
  })
  it('the menu follows the server answer, never the role alone', () => {
    expect(pages()).not.toContain('/admin/job-profit-tracker')
    expect(pages(false)).not.toContain('/admin/job-profit-tracker')
    expect(pages(true)).toContain('/admin/job-profit-tracker')
    expect(pages(false)).toContain('/admin/payroll')
  })
  it('so does the Settings entry', () => {
    const hrefs = (canJobProfit: boolean) => visibleSettingsGroups({ canCost: true, canPayroll: true, canSuperuser: false, canWorkAreas: false, canJobProfit }).flatMap((g) => g.items.map((i) => i.href))
    expect(hrefs(false)).not.toContain('/admin/job-profit-tracker')
    expect(hrefs(true)).toContain('/admin/job-profit-tracker')
  })
})

describe('3 and 4. Job profit list', () => {
  const row = { id: 'j1', jobNumber: '26-0041', customerName: 'Cedar Homes', address: null, saleDate: '2026-10-05', saleAmount: 100, financeCost: 0, commissionBase: 100, materials: 0, labor: 0, misc: 0, totalExpenses: 0, commission: null, commissionNote: null, grossProfit: null, grossPercent: null, notes: null, status: 'Deposit Received', stage: 'Done', payment: 'Partially paid', unreviewed: false, jobStatus: 'complete', callCenter: false }
  it('names the whole customer and says the stage and the payment separately', () => {
    render(<JobProfitTable rows={[row]} month={{ monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }} />)
    const link = document.querySelector('a[href="/ops/jobs/j1"]') as HTMLElement
    expect(link.textContent).toContain('Cedar Homes')
    expect(screen.getAllByText('Partially paid').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Done').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('Deposit Received').filter((e) => e.tagName !== 'OPTION')).toHaveLength(0)
  })
})

describe('5. Ready to bill on a phone', () => {
  it('uses the shared bar above the phone menu, and each tick box has a 44px target', async () => {
    answer = () => ({
      today: '2026-12-28', currentMonth: '2026-12', lookbackDays: 90, notBillable: [], addresses: {}, salesTax: null,
      customers: { c1: { name: 'Pat Lee', email: null, exempt: false } },
      units: [{ key: 'u1', customerId: 'c1', propertyId: null, planId: 'p1', planName: 'Mowing', month: '2026-11', basis: 'per_visit', visits: [{ id: 'v1', date: '2026-11-03' }], lines: [{ description: 'Mow', qty: 1, unit_price_cents: 5000, service_date: '2026-11-03' }] }],
    })
    render(<ReadyToBill />)
    const bar = await screen.findByTestId('page-bottom-bar')
    expect(bar.className).toContain('bottom-[calc(57px+env(safe-area-inset-bottom))]')
    const box = screen.getByLabelText('Bill Pat Lee')
    expect(box.closest('label')?.className).toMatch(/min-h-tap.*min-w-tap/)
  })
})

describe('6. A finished job says what its button does', () => {
  const late: NextStepInput = { jobStatus: 'complete', materialsKey: 'received', trades: [{ status: 'scheduled', scheduled_date: '2026-10-01', install_days: 1 }], todayYmd: '2026-10-25', balanceOwedCents: 5000, allowed: ['crews', 'materials', 'money', 'notes', 'files'] }
  it('a crew row nobody ticked off does not talk over "Collect payment"', () => {
    expect(jobNextStep(late)).toMatchObject({ text: 'Collect the balance', tab: 'money' })
    expect(pickDefaultJobTab({ ...late })).toBe('money')
  })
  it('an unfinished job still says the crew day passed', () => {
    expect(jobNextStep({ ...late, jobStatus: 'in_progress' })).toMatchObject({ tab: 'crews' })
  })
})

describe('7. New quote on a lead', () => {
  it('two taps make one deal and open the existing builder on it', async () => {
    answer = () => ({ opportunity_id: 'opp-1' })
    render(<NewQuoteButton leadId="l1" word="Quote" customerName="Pat Lee" customerAddress="9 Oak St" hasPlace />)
    const b = screen.getByRole('button', { name: 'New quote' })
    await act(async () => {
      fireEvent.click(b)
      fireEvent.click(b)
    })
    expect(posts('/api/leads/l1/opportunity')).toBe(1)
    expect(push).toHaveBeenCalledWith('/proposals/builder?opportunity_id=opp-1&customer_name=Pat%20Lee&customer_address=9%20Oak%20St')
  })
  it('with no address it says so and makes nothing', () => {
    render(<NewQuoteButton leadId="l1" word="Quote" customerName="Pat Lee" customerAddress={null} hasPlace={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'New quote' }))
    expect(calls).toHaveLength(0)
    expect(toastError).toHaveBeenCalledWith('Add the address first, then start the quote.')
  })
})

describe('8. Small tap targets', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('Directions, Unpin and the Job board date are 44px wide', () => {
    expect(src('components/customer-file/FileHeader.tsx')).toMatch(/size="sm" className="min-w-tap">\s*<a href=\{`https:\/\/maps/)
    expect(src('components/customer-file/ThreadPanel.tsx')).toMatch(/min-h-tap min-w-tap [^"]*underline">Unpin</)
    expect(src('components/ops/WorkList.tsx').match(/inline-flex min-h-tap min-w-tap items-center[^"]*">\{date\}/g)).toHaveLength(2)
  })
})
