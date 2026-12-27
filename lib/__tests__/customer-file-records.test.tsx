import { render } from '@testing-library/react'

import RecordsCard from '@/components/customer-file/RecordsCard'
import { MoneyCard, PeopleCard, PropertyCard, FilesCard } from '@/components/customer-file/SideCards'
import { loadFileMoney, seesFileJobs, seesFileMoney } from '@/lib/customer-file/overview'
import { buildRecords, moneyOf, type FileRecordsInput, type JobRow } from '@/lib/customer-file/records'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

const job = (id: string, o: Partial<JobRow> = {}): JobRow => ({ id, opportunity_id: 'd1', job_number: id, status: 'in_progress', sale_amount: 1000, scheduled_date: '2026-10-01', ...o })
const input: FileRecordsInput = {
  customerId: 'c1',
  quotes: [{ id: 'q1', opportunity_id: 'd1', proposal_number: 'P-1', status: 'sent', total: 1000, created_at: '2026-09-01T12:00:00Z', sent_at: '2026-09-02T12:00:00Z' }],
  agreements: [{ id: 'a1', opportunity_id: 'd1', status: 'completed', customer_signed_at: '2026-09-03T12:00:00Z', quote_approval_id: 'qa' }],
  jobs: [job('j1')],
  invoices: [{ id: 'i1', job_id: 'j1', invoice_number: 'INV-1', status: 'sent', total_cents: 50000, created_at: '2026-10-05T12:00:00Z' }],
  words: { quote: 'Quote', job: 'Job' },
  see: { quotes: true, quoteAmounts: true, agreements: true, jobs: true, money: true },
  agreementHref: () => ({ href: '/x', action: 'PDF' }),
}

describe('one list of records', () => {
  it('lists all four kinds, newest first, an approval as Approved', () => {
    const rows = buildRecords(input)
    expect(rows.map((r) => r.type)).toEqual(['Invoice', 'Job', 'Approval', 'Quote'])
    expect(rows.find((r) => r.type === 'Approval')?.status.label).toBe('Approved')
    expect(rows.find((r) => r.type === 'Job')?.href).toBe('/c/c1/d/d1/job')
  })

  it('without money access: no invoices and no job amount; no amount anywhere when pricing is barred', () => {
    const rows = buildRecords({ ...input, see: { ...input.see, money: false } })
    expect(rows.map((r) => r.type)).toEqual(['Job', 'Approval', 'Quote'])
    expect(rows.find((r) => r.type === 'Job')?.amount).toBeNull()
    expect(buildRecords({ ...input, see: { quotes: false, quoteAmounts: false, agreements: false, jobs: false, money: false } })).toEqual([])
    const { container } = render(<RecordsCard rows={buildRecords({ ...input, see: { quotes: true, quoteAmounts: false, agreements: false, jobs: true, money: false } })} zone="America/New_York" empty="Nothing on file yet." />)
    expect(container.textContent).not.toContain('$')
  })

  it('an issued invoice of a paid-up job reads Paid; a draft never does', () => {
    const paid = new Set(['j1'])
    expect(buildRecords({ ...input, paidJobs: paid })[0].status.value).toBe('paid')
    expect(buildRecords({ ...input, paidJobs: paid, invoices: [{ ...input.invoices[0], status: 'draft' }] }).find((r) => r.type === 'Invoice')?.status.value).toBe('draft')
  })

  it('a brand new file says so, with no table', () => {
    const { container, queryAllByTestId } = render(<RecordsCard rows={[]} zone="America/New_York" empty="Nothing on file yet." />)
    expect(container.textContent).toContain('Nothing on file yet.')
    expect(queryAllByTestId('record-row')).toHaveLength(0)
  })

  it('shows eight rows and keeps the rest one tap away', () => {
    const rows = buildRecords({ ...input, jobs: Array.from({ length: 10 }, (_, i) => job(`j${i}`)) })
    const { getByText } = render(<RecordsCard rows={rows} zone="America/New_York" empty="" />)
    expect(getByText(`Show ${rows.length - 8} more`)).toBeTruthy()
  })
})

describe('jobs on the list', () => {
  const v = (o: Record<string, unknown>) => ({ ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, insideSales: false, pricingBarred: false, ...o }) as never
  it('follows the Job tab rule even on a deal with no job of its own; never for a field role', () => {
    expect(seesFileJobs(v({ ownerLike: true, jobBoard: true }))).toBe(true)
    expect(seesFileJobs(v({ setterLike: true, jobBoard: true }))).toBe(false)
    expect(seesFileJobs(v({ insideSales: true, jobBoard: true }))).toBe(false)
  })
})

describe('money summary', () => {
  it('adds jobs by the paid-in-full rule; cancelled jobs owe nothing; pending money is not paid; no sale amount is counted apart', () => {
    const m = moneyOf(
      [job('a'), job('b', { status: 'cancelled' }), job('c', { sale_amount: null }), job('d', { allow_close_with_balance: true, close_balance_by: 'u' })],
      [{ job_id: 'a', amount_cents: 40000, funding_status: null }, { job_id: 'a', amount_cents: 60000, funding_status: 'pending' }],
      new Map()
    )
    expect(m).toMatchObject({ totalCents: 200000, paidCents: 40000, owedCents: 60000, jobs: 2, unpriced: 1 })
  })

  const viewer = (o = {}) => ({ setterLike: false, insideSales: false, fieldRole: false, ...o }) as never
  it('is read for nobody without job billing, and never for a field role: no query at all', async () => {
    const from = jest.fn()
    for (const ctx of [{ canViewJobBilling: false, viewer: viewer() }, { canViewJobBilling: true, viewer: viewer({ setterLike: true }) }]) {
      expect(seesFileMoney(ctx)).toBe(false)
      expect(await loadFileMoney({ from } as never, { ...ctx, records: { quotes: [], agreements: [], jobs: [job('a')] } })).toEqual({ money: null, invoices: [], failed: false })
    }
    expect(from).not.toHaveBeenCalled()
  })

  it('a failed read says so instead of showing zero', async () => {
    const q: Record<string, unknown> = {}
    q.select = () => q
    q.in = () => q
    q.order = () => q
    q.limit = () => q
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(ok)
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const r = await loadFileMoney({ from: () => q } as never, { canViewJobBilling: true, viewer: viewer(), records: { quotes: [], agreements: [], jobs: [job('a')] } })
    expect(r.failed).toBe(true)
    const { container } = render(<MoneyCard money={r.money} failed={r.failed} />)
    expect(container.textContent).toContain('Couldn’t load the money')
    expect(container.textContent).not.toContain('$')
  })

  it('no access = no card, not an empty box; nothing to show = no side cards', () => {
    const { container } = render(<><MoneyCard money={null} failed={false} /><PeopleCard closerWord="Closer" closer={null} setter={null} /><PropertyCard properties={[]} add={null} /><FilesCard customerId="c1" docs={[]} allHref="/x" /></>)
    expect(container.innerHTML).toBe('')
  })
})
