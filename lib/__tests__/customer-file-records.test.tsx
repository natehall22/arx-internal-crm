import { invoiceStatusLabel } from '@/lib/types/invoices'
import { render } from '@testing-library/react'

import RecordsCard from '@/components/customer-file/RecordsCard'
import { MoneyCard, PeopleCard, PropertyCard, FilesCard } from '@/components/customer-file/SideCards'
import { loadDealPeople, loadFileMoney, seesFileJobs, seesFileMoney } from '@/lib/customer-file/overview'
import { buildRecords, dueWords, headerMoney, moneyOf, type FileRecordsInput, type JobRow } from '@/lib/customer-file/records'
import { dealCreditIds } from '@/lib/sale-credit-words'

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

  it('with several deals, marks only the OTHER deals’ rows (a job invoice follows its job)', () => {
    const rows = buildRecords({ ...input, markDeal: 'd1', jobs: [job('j1'), job('j2', { opportunity_id: 'd2' })] })
    expect(rows.filter((r) => r.otherDeal).map((r) => r.key)).toEqual(['j:j2'])
    expect(buildRecords(input).some((r) => r.otherDeal)).toBe(false)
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

describe('an invoice row says where it stands', () => {
  const at = (o: Record<string, unknown>) => buildRecords({ ...input, today: '2026-12-05', zone: 'America/New_York', invoices: [{ ...input.invoices[0], due_at: '2026-11-03', sent_at: '2026-11-03T15:00:00Z', sent_to_email: 'a@example.com', ...o }] }).find((r) => r.type === 'Invoice')!
  it('late: how late is the pill, when it went out is the small text', () => {
    const r = at({})
    expect(r).toMatchObject({ late: '32 days late', dateWord: 'Sent', date: '2026-11-03T15:00:00Z' })
    const { container } = render(<RecordsCard rows={[r]} zone="America/New_York" empty="" />)
    expect(container.textContent).toContain('Sent Nov 3')
    expect(container.textContent).toContain('32 days late')
    expect(at({ status: 'partially_paid' }).note).toBe('Partly paid')
    expect(at({ sent_at: null, issued_at: '2026-10-04' })).toMatchObject({ dateWord: 'Issued', date: '2026-10-04' })
    // Issuing stamps sent_at even when nothing was emailed.
    for (const sent_to_email of [null, '', '  ']) expect(at({ sent_to_email, issued_at: '2026-10-04' })).toMatchObject({ dateWord: 'Issued', date: '2026-10-04' })
  })
  it('not yet late says when it is due; paid, void and draft are never late', () => {
    expect(at({ due_at: '2026-12-20' })).toMatchObject({ due: 'Due Dec 20', dateWord: 'Made' })
    expect(at({ due_at: '2026-12-20' }).late).toBeUndefined()
    for (const status of ['paid', 'void', 'draft']) {
      const r = at({ status })
      expect([r.late, r.due, r.dateWord, r.status.value]).toEqual([undefined, undefined, 'Made', status])
    }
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
    const cust = { id: 'c1' } as never
    const from = jest.fn()
    for (const ctx of [{ canViewJobBilling: false, viewer: viewer() }, { canViewJobBilling: true, viewer: viewer({ setterLike: true }) }]) {
      expect(seesFileMoney(ctx)).toBe(false)
      expect(await loadFileMoney({ from } as never, { ...ctx, customer: cust, records: { quotes: [], agreements: [], jobs: [job('a')] } })).toEqual({ money: null, invoices: [], failed: false })
    }
    expect(from).not.toHaveBeenCalled()
  })

  it('a failed read says so instead of showing zero', async () => {
    const q: Record<string, unknown> = {}
    q.select = () => q
    q.in = () => q
    q.eq = () => q
    q.order = () => q
    q.limit = () => q
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(ok)
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const r = await loadFileMoney({ from: () => q } as never, { canViewJobBilling: true, viewer: viewer({ orgId: 'o1' }), customer: { id: 'c1' } as never, records: { quotes: [], agreements: [], jobs: [job('a')] } })
    expect(r.failed).toBe(true)
    const { container } = render(<MoneyCard money={r.money} failed={r.failed} />)
    expect(container.textContent).toContain('Couldn’t load the money')
    expect(container.textContent).not.toContain('$')
  })

  /** A fake client: each table answers its rows; every read is counted. */
  const db = (tables: Record<string, unknown[]>) => {
    const reads: string[] = []
    const from = (t: string) => {
      reads.push(t)
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'in', 'eq', 'is', 'or', 'order', 'limit', 'range']) q[m] = () => q
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: tables[t] ?? [], error: null }).then(ok)
      return q
    }
    return { client: { from } as never, reads }
  }
  const inv = (id: string, o: Record<string, unknown>) => ({ id, job_id: null, invoice_number: id, status: 'sent', total_cents: 10000, created_at: '2026-10-01T12:00:00Z', ...o })
  const tables = {
    job_invoices: [inv('s1', {}), inv('s2', { status: 'partially_paid', paid_outside_cents: 2500 }), inv('s3', { status: 'paid', total_cents: 5000 }), inv('s4', { status: 'draft' }), inv('s5', { status: 'void' }), inv('j', { job_id: 'a', total_cents: 100000 })],
    invoice_payments: [{ invoice_id: 's1', applied_cents: 1000 }],
    job_payments: [{ job_id: 'a', amount_cents: 40000, funding_status: null }],
    production_jobs: [],
  }
  const ctx = (jobs: JobRow[]) => ({ canViewJobBilling: true, viewer: viewer({ orgId: 'o1' }), customer: { id: 'c1' } as never, records: { quotes: [], agreements: [], jobs } })

  it('adds invoices with no job by the invoice balance rule; drafts and void ones count nothing; job invoices are not added twice', async () => {
    const { client, reads } = db(tables)
    const r = await loadFileMoney(client, ctx([job('a')]), { service: true })
    // job a: 1000 total, 400 paid. s1: 100, 10 paid. s2: 100, 25 paid. s3: 50 paid.
    expect(r.money).toMatchObject({ totalCents: 100000 + 25000, paidCents: 40000 + 1000 + 2500 + 5000, owedCents: 60000 + 9000 + 7500, jobs: 1, invoices: 3 })
    // The void one stays listed (reachable from Records); it counts nothing.
    expect(r.invoices.map((i) => i.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 'j'])
    expect(reads.filter((t) => t === 'job_invoices')).toHaveLength(1)
  })

  it('an invoice with $0 left after the job’s payments is not late, as in Billing', async () => {
    const due = { job_id: 'a', created_at: '2026-10-01T12:00:00Z' }
    const { client } = db({ ...tables, job_invoices: [inv('first', { ...due, total_cents: 60000, due_at: '2026-10-05' }), inv('second', { ...due, total_cents: 40000, due_at: '2026-10-06' })] })
    const r = await loadFileMoney(client, ctx([job('a')]))
    // 1000 sold, 400 paid on the job: the older invoice takes the 600 still owed, the newer owes nothing.
    expect(r.invoices.map((i) => i.owed_cents)).toEqual([60000, 0])
    const rows = buildRecords({ ...input, today: '2026-11-09', invoices: r.invoices, paidJobs: r.money!.paidJobs })
    const row = (id: string) => rows.find((x) => x.key === `i:${id}`)!
    expect(row('first').late).toBe('35 days late')
    expect([row('second').late, row('second').due]).toEqual([undefined, undefined])
    expect(headerMoney(r.money, r.invoices, '2026-11-09')).toMatchObject({ invoiceId: 'first' })
  })

  it('a no-job invoice with nothing left to pay is not late either', async () => {
    const { client } = db({ ...tables, job_invoices: [inv('s0', { due_at: '2026-10-05', paid_outside_cents: 10000 })], invoice_payments: [] })
    const r = await loadFileMoney(client, ctx([]), { service: true })
    expect(r.invoices[0].owed_cents).toBe(0)
    const row = buildRecords({ ...input, today: '2026-11-09', invoices: r.invoices }).find((x) => x.key === 'i:s0')!
    expect([row.late, row.due]).toEqual([undefined, undefined])
  })

  it('a service customer with no jobs still sees what is owed', async () => {
    const { client } = db({ ...tables, job_invoices: tables.job_invoices.filter((i) => !(i as { job_id: string | null }).job_id) })
    const r = await loadFileMoney(client, ctx([]), { service: true })
    expect(r.money).toMatchObject({ owedCents: 16500, jobs: 0, invoices: 3 })
    const { container } = render(<MoneyCard money={r.money} failed={false} />)
    expect(container.textContent).toContain('$165')
  })

  it('without the invoice card, a customer with no jobs is not read at all', async () => {
    const { client, reads } = db(tables)
    expect((await loadFileMoney(client, ctx([]))).money).toBeNull()
    expect(reads).toEqual([])
  })

  it('no access = no card, not an empty box; nothing to show = no side cards', () => {
    const { container } = render(<><MoneyCard money={null} failed={false} /><PeopleCard closerWord="Closer" closer={null} setter={null} /><PropertyCard properties={[]} add={null} /><FilesCard customerId="c1" docs={[]} allHref="/x" /></>)
    expect(container.innerHTML).toBe('')
  })
})

describe('one deal job and one lot job', () => {
  const jobs = [job('j1'), job('j9', { opportunity_id: null, sale_amount: 9800 })]

  it('lists both; the lot job opens the job page and is never marked as another deal', () => {
    const rows = buildRecords({ ...input, markDeal: 'd1', jobs })
    expect(rows.filter((r) => r.type === 'Job').map((r) => r.href).sort()).toEqual(['/c/c1/d/d1/job', '/ops/jobs/j9'])
    expect(rows.some((r) => r.otherDeal)).toBe(false)
  })

  it('counts both in what is owed, and the header opens the oldest unpaid invoice', () => {
    const money = moneyOf(jobs, [{ job_id: 'j1', amount_cents: 40000, funding_status: null }], new Map())
    expect(money).toMatchObject({ totalCents: 1080000, owedCents: 1040000, jobs: 2 })
    const invoices = [
      { id: 'late', job_id: 'j9', invoice_number: 'B', status: 'sent', total_cents: 1, created_at: '2026-10-02T00:00:00Z', due_at: '2026-10-09' },
      { id: 'later', job_id: 'j1', invoice_number: 'A', status: 'sent', total_cents: 1, created_at: '2026-10-01T00:00:00Z', due_at: '2026-11-08' },
      { id: 'draft', job_id: 'j1', invoice_number: 'C', status: 'draft', total_cents: 1, created_at: '2026-10-01T00:00:00Z', due_at: '2026-01-01' },
    ]
    expect(headerMoney(money, invoices, '2026-11-27')).toMatchObject({ owedCents: 1040000, invoiceId: 'late', due: '$0.02 49 days late' })
    expect(headerMoney(null, invoices, '2026-11-27')).toBeNull()
  })

  it('never puts a date beside money it is not about: the amount due that day is said with it', () => {
    const money = moneyOf([job('j1')], [], new Map())!
    const total = money.owedCents
    const inv = (id: string, owed: number, due: string, invoice_kind: string | null = null) => ({ id, job_id: 'j1', invoice_number: id, status: 'sent', total_cents: owed, owed_cents: owed, invoice_kind, created_at: '2026-10-01T00:00:00Z', due_at: due })
    const due = (rows: ReturnType<typeof inv>[], today = '2026-11-01') => headerMoney(money, rows, today)!.due
    expect(due([inv('a', 12178, '2026-11-08', 'deposit')])).toBe('Deposit $121.78 due Nov 8')
    // Part paid: what it still owes. Two on the same day: together. A later one is left out.
    expect(due([{ ...inv('a', 12178, '2026-11-08', 'deposit'), owed_cents: 2178 }])).toBe('Deposit $21.78 due Nov 8')
    expect(due([inv('a', 100, '2026-11-08', 'deposit'), inv('b', 200, '2026-11-08'), inv('c', 500, '2026-12-08')])).toBe('$3.00 due Nov 8')
    // Late: everything that is late, with the oldest one's days.
    expect(due([inv('a', 100, '2026-10-30'), inv('b', 200, '2026-10-31'), inv('c', 500, '2026-12-08')])).toBe('$3.00 2 days late')
    // The invoice asks for everything owed: just the date. No invoice: nothing.
    expect(due([inv('a', total, '2026-11-08')])).toBe('Due Nov 8')
    expect(due([])).toBe('')
  })

  it('says Due or days late on an unpaid invoice only', () => {
    expect(dueWords('2026-11-08', '2026-11-01')).toBe('Due Nov 8')
    expect(dueWords('2026-11-08', '2026-11-09')).toBe('1 day late')
    const rows = buildRecords({ ...input, today: '2026-11-09', invoices: [{ ...input.invoices[0], due_at: '2026-11-08' }, { ...input.invoices[0], id: 'p', status: 'paid', due_at: '2026-11-08' }] })
    expect(rows.filter((r) => r.type === 'Invoice').map((r) => [r.late, r.due])).toEqual([['1 day late', undefined], [undefined, undefined]])
  })

  it('a job a super admin closed short says what was not collected', () => {
    const money = moneyOf([job('a', { allow_close_with_balance: true, close_balance_by: 'u1' })], [{ job_id: 'a', amount_cents: 48200, funding_status: null }], new Map())
    expect(money).toMatchObject({ totalCents: 100000, paidCents: 48200, owedCents: 0, closedShortCents: 51800 })
    const { container } = render(<MoneyCard money={money} failed={false} />)
    expect(container.textContent).toContain('Closed with $518.00 not collected')
  })

  it('a resent quote says its latest send', () => {
    const rows = buildRecords({ ...input, zone: 'America/New_York', lastSends: new Map([['q1', '2026-10-20T12:00:00Z']]) })
    expect(rows.find((r) => r.type === 'Quote')).toMatchObject({ dateWord: 'Resent', date: '2026-10-20T12:00:00Z' })
  })

  it('who is on the deal, by company type: the Sales tab’s rule', () => {
    const deal = { owner_user_id: 'own', setter_user_id: null }
    const lead = { closer_user_id: 'c', owner_user_id: 'o' }
    expect(dealCreditIds('roofing', deal, lead)).toEqual({ closerId: 'c', setterId: 'o' })
    expect(dealCreditIds('roofing', { setter_user_id: 's' }, null)).toEqual({ closerId: null, setterId: 's' })
    expect(dealCreditIds('lawn_landscape', deal, lead)).toEqual({ closerId: 'own', setterId: null })
  })

  it('the People card reads the lead only for a roofing company, and nothing for a field role', async () => {
    const tables = { leads: [{ closer_user_id: 'c', owner_user_id: 'o' }], users: [{ id: 'c', full_name: 'Lee' }, { id: 'o', full_name: 'Lou' }, { id: 'own', full_name: 'Olive' }] }
    const run = async (type: string, v: Record<string, unknown> = {}) => {
      const reads: string[] = []
      const from = (t: keyof typeof tables) => {
        reads.push(t)
        let one = false
        const q: Record<string, unknown> = {}
        for (const m of ['select', 'in', 'eq']) q[m] = () => q
        q.maybeSingle = () => { one = true; return q }
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: one ? tables[t][0] : tables[t], error: null }).then(ok)
        return q
      }
      const people = await loadDealPeople({ from } as never, { orgId: 'o1', ...v } as never, type, { lead_id: 'l', owner_user_id: 'own', setter_user_id: null })
      return { people, reads }
    }
    expect(await run('roofing')).toEqual({ people: { closer: 'Lee', setter: 'Lou' }, reads: ['leads', 'users'] })
    expect(await run('lawn_landscape')).toEqual({ people: { closer: 'Olive', setter: null }, reads: ['users'] })
    expect(await run('roofing', { setterLike: true })).toEqual({ people: { closer: null, setter: null }, reads: [] })
  })

  it('reads job ids in groups of 200, the no-job invoices once', async () => {
    const calls: Array<{ table: string; ids: number; or: boolean }> = []
    const from = (table: string) => {
      const call = { table, ids: 0, or: false }
      calls.push(call)
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'is', 'order', 'limit', 'range']) q[m] = () => q
      q.in = (_: string, list: string[]) => { call.ids = list.length; return q }
      q.or = (f: string) => { call.or = true; call.ids = f.split('job_id.in.(')[1].split(',').length; return q }
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok)
      return q
    }
    const jobs = Array.from({ length: 450 }, (_, i) => job(`j${i}`))
    await loadFileMoney({ from } as never, { canViewJobBilling: true, viewer: { orgId: 'o1' } as never, customer: { id: 'c1' } as never, records: { quotes: [], agreements: [], jobs } }, { service: true })
    expect(calls.filter((c) => c.table === 'job_payments').map((c) => c.ids)).toEqual([200, 200, 50])
    const inv = calls.filter((c) => c.table === 'job_invoices' && c.or)
    expect(inv.map((c) => c.ids)).toEqual([200])
    expect(calls.every((c) => c.ids <= 200)).toBe(true)
  })
})

describe('an invoice that went to no address is not called Sent', () => {
  it('says so on the row; an emailed, a paid and a part-paid one are unchanged', () => {
    const row = (over: Record<string, unknown>) => buildRecords({ ...input, today: '2026-11-01', invoices: [{ ...input.invoices[0], status: 'sent', sent_to_email: null, ...over }] }).find((r) => r.type === 'Invoice')!.status.label
    expect(row({})).toBe('Ready, not emailed')
    expect(row({ sent_to_email: 'pat@example.test' })).toBeUndefined()
    expect(row({ status: 'paid' })).toBeUndefined()
    expect(invoiceStatusLabel('sent', 100, null)).toBe('Ready, not emailed')
    expect(invoiceStatusLabel('sent', 100)).toBe('Sent')
    expect(invoiceStatusLabel('partially_paid', 100, null)).toBe('Partially Paid')
    expect(invoiceStatusLabel('sent', 0, null)).toBe('Paid (job collected)')
  })
})
