/** The Funding card: what it shows, what it sends, and that nothing about it exists for a company without the plan. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import FundingCard from '@/components/funding/FundingCard'
import CreateInvoiceModal from '@/components/ops/CreateInvoiceModal'
import { harnessFunding } from '@/e2e/funding-fixtures'

jest.mock('@/components/ops/SendInvoiceModal', () => ({ __esModule: true, default: (p: { invoiceId: string; defaultEmail: string }) => <div>send {p.invoiceId} to {p.defaultEmail || 'nobody'}</div> }))
jest.mock('@/components/ops/ApplyPaymentModal', () => ({ __esModule: true, default: (p: { invoiceId: string }) => <div>pay {p.invoiceId}</div> }))
jest.mock('@/components/ops/InvoiceDetailModal', () => ({ __esModule: true, default: (p: { invoiceId: string }) => <div>invoice {p.invoiceId}</div> }))

type Sent = Record<string, unknown>
let posts: Sent[]
let answer: { status: number; body: unknown }
let state: unknown
let hold: Promise<void> | null

beforeEach(() => {
  posts = []
  hold = null
  state = harnessFunding('full')
  answer = { status: 200, body: { ok: true, plan: null } }
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      if (hold) await hold
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }
    }
    return { ok: true, status: 200, json: async () => state }
  }) as never
})
afterEach(cleanup)

const open = async () => {
  render(<FundingCard jobId="j1" customerEmail="hart@example.test" />)
  await screen.findByTestId('funding-card')
}

it('shows the plan of the $512,000 house: totals, payers, and each piece where it stands', async () => {
  await open()
  expect(screen.getByTestId('funding-totals').textContent).toBe('Contract$512,000Received$281,500Asked for$95,000Billed, not paid$12,000Held back (retainage)$28,500')
  expect(screen.getByTestId('funding-payers').textContent).toContain('First Community Bankholds 10%$475,000')
  expect(screen.getByTestId('funding-payers').textContent).toContain('Adds up to the contract')
  const rows = screen.getAllByTestId('funding-line').map((r) => r.textContent)
  expect(rows[1]).toContain('Paid$9,500 held')
  expect(rows[4]).toContain('Asked Dec 20')
  expect(rows[4]).toBe('Draw 4 DrywallFirst Community Bank$95,000First Community BankAsked Dec 20Bank’s answer')
  expect(rows[5]).toContain('Waiting on Interior finishes')
  expect(rows[6]).toContain('Billed')
})

it('held money on a paid draw stops showing once any of it is given back', async () => {
  const s = harnessFunding('full')
  if (s.ready && s.view) s.view.payers = s.view.payers.map((p) => (p.id === 'bank' ? { ...p, givenBackCents: 950000 } : p))
  state = s
  await open()
  expect(screen.getAllByTestId('funding-line').map((r) => r.textContent).join(' ')).not.toMatch(/\$9,500 held/)
})

it('the bank’s answer: less than asked says what is billed, asks who pays the rest, and sends it once on a double tap', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Bank’s answer' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.change(within(sheet).getByLabelText('Approved, before held back'), { target: { value: '80,000' } })
  expect(within(sheet).getByTestId('funding-will-bill').textContent).toBe('Approved$80,000Held back$8,000Invoice amount$72,000Not approved$15,000')
  fireEvent.change(within(sheet).getByLabelText('Who pays the rest'), { target: { value: 'buyer' } })
  let release = () => {}
  hold = new Promise((r) => { release = r })
  const save = within(sheet).getByRole('button', { name: 'Make the invoice' })
  await act(async () => { fireEvent.submit(save.closest('form')!); fireEvent.submit(save.closest('form')!) })
  release()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(posts).toEqual([{ action: 'approve', line_id: 'd4', version: 1, approved_cents: 8000000, held_cents: null, on: null, rest_payer_id: 'buyer' }])
})

it('a refusal stays on the sheet with what was typed', async () => {
  answer = { status: 409, body: { error: 'Someone just changed this. Nothing was saved. Look again.' } }
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Bank’s answer' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.change(within(sheet).getByLabelText('Approved, before held back'), { target: { value: '90000' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Make the invoice' }))
  expect((await within(sheet).findByRole('alert')).textContent).toContain('Someone just changed this')
  expect((within(sheet).getByLabelText('Approved, before held back') as HTMLInputElement).value).toBe('90000')
})

it('money nobody is down for, a short payment and an invoice off the plan each show with their fix', async () => {
  state = harnessFunding('attention')
  await open()
  const alerts = screen.getByTestId('funding-alerts')
  expect(alerts.textContent).toContain('$12,000 has no payer yet. Change order CO-001: who pays?')
  expect(alerts.textContent).toContain('Invoice INV-26-0037-x, $1,500, is not on the plan.')
  // The buyer is offered first.
  expect(within(alerts).getAllByRole('button')[0].textContent).toBe('Daniel and Christine Hartwell')
  fireEvent.click(within(alerts).getAllByRole('button')[0])
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toMatchObject({ action: 'add_lines', lines: [{ payer_id: 'buyer', kind: 'change_order', amount_cents: 1200000, change_order_id: 'co1' }] })
  // Taken off and shown again: a new key, or putting it back would be answered as a repeat.
  fireEvent.click(within(screen.getByTestId('funding-alerts')).getAllByRole('button')[0])
  await waitFor(() => expect(posts).toHaveLength(2))
  expect(posts[1].key).not.toBe(posts[0].key)
  fireEvent.click(screen.getByText('Draw 3 Dry-in'))
  const sheet = await screen.findByRole('dialog')
  expect(sheet.textContent).toContain('Who owes the other $3,000?')
  fireEvent.click(within(sheet).getByRole('button', { name: 'Record payment' }))
  expect(await screen.findByText('pay i-d3')).toBeTruthy()
})

it('no plan yet: one row; setting up brings the invoices already on the job, each under who pays it', async () => {
  state = harnessFunding('none')
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
  const sheet = await screen.findByRole('dialog')
  expect((within(sheet).getByLabelText('Buyer') as HTMLInputElement).value).toBe('Daniel and Christine Hartwell')
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start the plan' }))
  expect((await within(sheet).findByRole('alert')).textContent).toContain('bank’s name')
  fireEvent.change(within(sheet).getByLabelText('Bank'), { target: { value: 'First Bank' } })
  fireEvent.change(within(sheet).getByLabelText('Percent held back'), { target: { value: '10' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start the plan' }))
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toEqual({
    action: 'start',
    payers: [{ kind: 'buyer', name: 'Daniel and Christine Hartwell' }, { kind: 'bank', name: 'First Bank', loan_number: '', held_percent: '10', pays: 'us' }],
    adopt: [{ invoice_id: 'old1', payer: 0, kind: 'deposit', label: 'Deposit (5%)', held_cents: 0 }],
  })
})

it('five draws from one amount add up to it, the last takes the odd cents', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: '+ Add line' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.change(within(sheet).getByLabelText('What'), { target: { value: 'draw' } })
  fireEvent.change(within(sheet).getByLabelText('How many draws'), { target: { value: '3' } })
  fireEvent.change(within(sheet).getByLabelText('Amount for all of them'), { target: { value: '1000' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add 3 draws' }))
  await waitFor(() => expect(posts).toHaveLength(1))
  const lines = posts[0].lines as Array<{ amount_cents: number; label: string; payer_id: string }>
  expect(lines.map((l) => [l.label, l.amount_cents, l.payer_id])).toEqual([['Draw 6', 33333, 'bank'], ['Draw 7', 33333, 'bank'], ['Draw 8', 33334, 'bank']])
})

it('part approved: the opened row keeps asked, approved, held back, billed and received apart', async () => {
  state = harnessFunding('attention')
  await open()
  expect(screen.getByText('Part approved').parentElement!.textContent).toBe('Part approved$80,000 of $95,000')
  expect(screen.getByText('Part paid').parentElement!.textContent).toBe('Part paid$3,000 owed')
  fireEvent.click(screen.getByText('Draw 4 Drywall'))
  const facts = within(await screen.findByRole('dialog')).getByTestId('funding-facts').textContent
  expect(facts).toContain('Planned$80,000Asked for$95,000, Dec 20Approved$80,000, Dec 27Held back− $8,000Billed$72,000, INV-26-0037-d4Received$0')
})

it('money already on the job is offered before the invoice is sent; saying no sends it', async () => {
  state = harnessFunding('attention')
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Send invoice' }))
  let sheet = await screen.findByRole('dialog')
  expect(sheet.textContent).toContain('$25,000 from the bank is already on this job')
  expect(sheet.textContent).toContain('The other $47,000 stays to be paid.')
  fireEvent.click(within(sheet).getByRole('button', { name: 'No, send the invoice' }))
  expect(await screen.findByText('send i-d4 to draws@bank.test')).toBeTruthy()
  expect(posts).toEqual([])
  cleanup()
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Send invoice' }))
  sheet = await screen.findByRole('dialog')
  fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
  await waitFor(() => expect(posts).toEqual([{ action: 'use_job_money', line_id: 'd4', cents: 2500000 }]))
})

it('only the line’s own payer’s money is offered: the buyer’s never pays the bank’s draw, it goes straight to Send', async () => {
  state = { ...(harnessFunding('attention') as object), jobMoney: [{ payer: 'homeowner', cents: 900000 }] }
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Send invoice' }))
  expect(await screen.findByText('send i-d4 to draws@bank.test')).toBeTruthy()
  expect(posts).toEqual([])
})

it('a draw paid short: the client’s button says they will see it and get the bill, and then the rest can be emailed to them', async () => {
  state = harnessFunding('attention')
  await open()
  fireEvent.click(screen.getByText('Draw 3 Dry-in'))
  let sheet = await screen.findByRole('dialog')
  expect(within(sheet).getByRole('button', { name: 'Daniel and Christine Hartwell (will see it and get the bill)' })).toBeTruthy()
  expect(within(sheet).getByRole('button', { name: 'First Community Bank' })).toBeTruthy()
  expect(sheet.textContent).toContain('The client is shown only “Rest of Draw 3 Dry-in, $3,000”')
  cleanup()
  const s = harnessFunding('attention')
  if (s.ready && s.view) s.view.lines = s.view.lines.map((l) => (l.id === 'd3' ? { ...l, shortPayerId: 'buyer', owesPayerId: 'buyer', paidBy: 'homeowner' as const } : l))
  state = s
  await open()
  fireEvent.click(screen.getByText('Draw 3 Dry-in'))
  sheet = await screen.findByRole('dialog')
  expect(within(sheet).getByRole('button', { name: 'Email the $3,000 to the client' })).toBeTruthy()
})

it('the client is marked but only the customer has paid: it says to check who paid, and offers no email to the client', async () => {
  const s = harnessFunding('attention')
  if (s.ready && s.view) s.view.lines = s.view.lines.map((l) => (l.id === 'd3' ? { ...l, shortPayerId: 'buyer', checkWhoPaid: true } : l))
  state = s
  await open()
  fireEvent.click(screen.getByText('Draw 3 Dry-in'))
  const sheet = await screen.findByRole('dialog')
  expect(sheet.textContent).toContain('Nobody else has paid on this draw. Check who paid.')
  expect(sheet.textContent).not.toContain('The client is shown only')
  expect(within(sheet).queryByRole('button', { name: /to the client/ })).toBeNull()
})

it('a cancelled job shows its plan and offers no change', async () => {
  state = { ...(harnessFunding('full') as object), locked: 'This job is cancelled, so its funding plan is kept as it was.' }
  await open()
  expect(screen.queryByRole('button', { name: '+ Add line' })).toBeNull()
  fireEvent.click(screen.getByText('Draw 4 Drywall'))
  const sheet = await screen.findByRole('dialog')
  expect(within(sheet).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Close'])
})

it('before the database update: nothing is shown', async () => {
  state = { ready: false }
  const { container } = render(<FundingCard jobId="j1" />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  await act(async () => {})
  expect(container.innerHTML).toBe('')
})

it('a failed read is said, with a way to try again', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Could not load the funding plan. Try again.' }) })) as never
  render(<FundingCard jobId="j1" />)
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load the funding plan')
})

describe('Create invoice', () => {
  const props = { jobId: 'j1', saleAmountCents: 100000, remainingContractCents: 60000, depositInfo: { hasDeposit: true, depositPayments: [], totalDepositCents: 40000, saleAmountCents: 100000, requiredDepositCents: 40000, hasActiveDepositInvoice: true, appliedDepositCents: 40000 }, onClose: () => {}, onCreated: () => {} }
  it('without a plan: deposit / final / full as always; with one they step aside', () => {
    render(<CreateInvoiceModal {...props} />)
    expect(screen.getByText('Final Invoice')).toBeTruthy()
    expect(screen.getByText('Full Contract Invoice')).toBeTruthy()
    expect(screen.queryByText(/funding plan/)).toBeNull()
    cleanup()
    render(<CreateInvoiceModal {...props} fundingPlan />)
    expect(screen.queryByText('Final Invoice')).toBeNull()
    expect(screen.queryByText('Full Contract Invoice')).toBeNull()
    expect(screen.getByText(/This job has a funding plan/)).toBeTruthy()
    expect(screen.getByText('Custom amount')).toBeTruthy()
  })
})
