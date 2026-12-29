/** The Bills card, the budget with the house's orders on it, and that none of it exists for a company without trade bills. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let mockOn = true
let mockTools = true
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ jobCosts: true, projectTools: mockTools, tradeBills: mockOn }), useOrgTimeZone: () => 'America/New_York' }))
import { HARNESS_BID, HARNESS_HOUSE, harnessBills } from '@/e2e/bills-fixtures'
import { HARNESS_BUDGET } from '@/e2e/fixtures'
import { toast } from '@/components/ui/toast'
import JobProjectTools from '@/components/project-tools/JobProjectTools'

if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto })

let posts: Array<{ url: string; body: Record<string, unknown> }>
let urls: string[]
let answer: { status: number; body: unknown }
let bills: unknown
beforeEach(() => {
  posts = []
  urls = []
  mockOn = true
  mockTools = true
  bills = harnessBills()
  answer = { status: 200, body: { ok: true, changed: true } }
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    urls.push(url)
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) })
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }
    }
    const body = url.endsWith('/bills') ? bills : url.endsWith('/budget/bid') ? HARNESS_BID : url.endsWith('/budget') ? { ...HARNESS_BUDGET, history: [], ...(mockOn ? { house: HARNESS_HOUSE } : {}) } : { ready: true, canEdit: true, selections: [], repName: '' }
    return { ok: true, status: 200, json: async () => body }
  }) as never
})
afterEach(cleanup)
const show = async () => {
  render(<JobProjectTools part="money" features={{ projectTools: mockTools, tradeBills: mockOn }} jobId="j1" canEdit isOwner />)
  await screen.findByTestId('budget-card')
}
const rows = () => screen.getAllByTestId('bill-row').map((r) => r.textContent)
const openBill = async (name: string, i = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[i]); return screen.findByRole('dialog') }

it('off: no bills read, no house numbers, the budget exactly as it was', async () => {
  mockOn = false
  await show()
  expect(urls.some((u) => u.includes('/bills') || u.includes('/bid'))).toBe(false)
  expect(screen.getByTestId('budget-totals').textContent).toBe('Budget$90,000.00Spent$82,450.00Left$7,550.00')
  expect(screen.queryByText('Fill from the approved bid')).toBeNull()
  expect(screen.queryByTestId('bills-card')).toBeNull()
})
it('on, before the database update: the card is not there', async () => {
  bills = { ready: false }
  await show()
  await waitFor(() => expect(urls.some((u) => u.endsWith('/bills'))).toBe(true))
  expect(screen.queryByTestId('bills-card')).toBeNull()
})
it('one line per bill with OK, draw and held said on their own; paid ones tucked away', async () => {
  await show()
  await screen.findByTestId('bills-card')
  expect(rows()).toEqual([
    'Tri-County Framing#TC-1182 · OK to pay$8,4006 days lateRecord payment',
    'Blue Ridge Plumbing and Gas Company#30-771 · OK to pay · $960 held$9,600Due Dec 30Record payment',
    'Carolina Drywall#5520 · Not OK to pay yet · Waits on Draw 4 Drywall$14,750.50Due Jan 15Record payment',
    'Tri-County Framing#CR-20− $450Credit',
  ])
  fireEvent.click(screen.getByText('Show 1 paid'))
  expect(rows()[4]).toBe('Piedmont Concrete#889$21,000Paid')
  expect(screen.getByTestId('house-totals').textContent).toBe('Budget$90,000Spent$82,450Left$2,550Ordered$69,500Billed$64,500Paid$55,000')
})
it('papers warn before OK to pay and stop nothing', async () => {
  await show()
  await screen.findByTestId('bills-card')
  const d = await openBill('Carolina Drywall')
  fireEvent.click(within(d).getByText('Mark OK to pay'))
  expect(within(d).getByRole('status').textContent).toContain('only good to Dec 12, 2026. No W-9 on file')
  expect(posts).toEqual([])
  await act(async () => { fireEvent.click(within(d).getByText('OK to pay anyway')) })
  expect(posts.map((p) => p.body)).toEqual([{ action: 'ok_to_pay', bill_id: 'b3', version: 1, ok: true }])
})
it('Record payment: filled with what can be paid now, says it sends no money, once on a double tap', async () => {
  await show()
  await screen.findByTestId('bills-card')
  fireEvent.click(within(screen.getAllByTestId('bill-row')[1]).getByText('Record payment'))
  const d = await screen.findByRole('dialog')
  expect(d.textContent).toContain('It does not send money.')
  expect((within(d).getByLabelText('Amount') as HTMLInputElement).value).toBe('8640.00')
  fireEvent.change(within(d).getByLabelText('Check number'), { target: { value: '1050' } })
  const go = within(d).getByRole('button', { name: 'Record payment' })
  await act(async () => { fireEvent.click(go); fireEvent.click(go) })
  expect(posts).toHaveLength(1)
  expect(posts[0].body).toMatchObject({ action: 'record_payment', bill_id: 'b2', amount: '8640.00', paid_on: '2026-12-28', method: 'check', check_number: '1050', key: expect.stringMatching(/.{8,}/) })
})
it('says where the bill stands after this payment, from the typed amount; nothing for too much', async () => {
  await show()
  await screen.findByTestId('bills-card')
  fireEvent.click(within(screen.getAllByTestId('bill-row')[1]).getByText('Record payment'))
  const d = await screen.findByRole('dialog')
  const after = () => within(d).queryByTestId('bill-after')?.textContent ?? null
  const type = (v: string) => fireEvent.change(within(d).getByLabelText('Amount'), { target: { value: v } })
  expect(after()).toBe('After this: $0 due now, $960 held')
  type('8,000')
  expect(after()).toBe('After this: $640 due now, $960 held')
  for (const bad of ['9000', '', '0', 'abc']) { type(bad); expect(after()).toBeNull() }
})
it('too much: says how much can be recorded and keeps what was typed; a retry keeps the same key', async () => {
  await show()
  await screen.findByTestId('bills-card')
  fireEvent.click(within(screen.getAllByTestId('bill-row')[0]).getByText('Record payment'))
  const d = await screen.findByRole('dialog')
  answer = { status: 400, body: { error: 'That is more than can be paid on this bill now.', openCents: 840000 } }
  fireEvent.change(within(d).getByLabelText('Amount'), { target: { value: '9000' } })
  await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Record payment' })) })
  expect(within(d).getByRole('alert').textContent).toBe('That is more than can be paid on this bill now. You can record up to $8,400.')
  expect((within(d).getByLabelText('Amount') as HTMLInputElement).value).toBe('9000')
  await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Record payment' })) })
  expect(posts[1].body.key).toBe(posts[0].body.key)
})
it('a vendor credit can be picked for the same vendor only, for what is left of it', async () => {
  await show()
  await screen.findByTestId('bills-card')
  fireEvent.click(within(screen.getAllByTestId('bill-row')[0]).getByText('Record payment'))
  const d = await screen.findByRole('dialog')
  fireEvent.change(within(d).getByLabelText('How'), { target: { value: 'credit:b4' } })
  expect((within(d).getByLabelText('Amount') as HTMLInputElement).value).toBe('450.00')
  await act(async () => { fireEvent.click(within(d).getByText('Use the credit')) })
  expect(posts[0].body).toMatchObject({ credit_bill_id: 'b4', amount: '450.00' })
  expect(posts[0].body.method).toBeUndefined()
})
it('people who only look get no buttons', async () => {
  bills = harnessBills(false)
  await show()
  await screen.findByTestId('bills-card')
  expect(screen.queryByText('Record payment')).toBeNull()
  const d = await openBill('Carolina Drywall')
  expect(within(d).queryByText('Mark OK to pay')).toBeNull()
  expect(within(d).queryByLabelText('Due date')).toBeNull()
})
it('the budget from the bid: known costs filled in, unknown blank, a blank line is not saved', async () => {
  await show()
  fireEvent.click(screen.getByText('Fill from the approved bid'))
  const d = await screen.findByRole('dialog')
  await within(d).findByTestId('bid-lines')
  expect((within(d).getByLabelText('Budget for Materials') as HTMLInputElement).value).toBe('42000.00')
  expect((within(d).getByLabelText('Budget for Permits and fees') as HTMLInputElement).value).toBe('')
  fireEvent.click(within(d).getByText('Save budget'))
  expect(within(d).getByRole('alert').textContent).toContain('Each checked line needs')
  expect(posts).toEqual([])
  fireEvent.click(within(d).getAllByRole('checkbox')[2])
  fireEvent.change(within(d).getByLabelText('Cost code for Framing labor'), { target: { value: 'labor' } })
  await act(async () => { fireEvent.click(within(d).getByText('Save budget')) })
  expect(posts[0].body).toEqual({ lines: [{ code: 'materials', amount: '42000.00' }, { code: 'labor', amount: '18000.00' }] })
})

describe('someone else changed the bill', () => {
  const changedBy = (over: object) => { const v = harnessBills(); v.bills = v.bills.map((b) => (b.id === 'b3' ? { ...b, version: 2, ...over } : b)); return v }
  const open3 = async () => { await show(); await screen.findByTestId('bills-card'); return openBill('Carolina Drywall') }
  const due = (d: HTMLElement) => within(d).getByLabelText('Due date') as HTMLInputElement
  const held = (d: HTMLElement) => within(d).getByLabelText('Held back') as HTMLInputElement

  it('after the refusal both boxes show what is there now, and leaving the date box saves nothing over it', async () => {
    const d = await open3()
    fireEvent.change(held(d), { target: { value: '50' } })
    bills = changedBy({ dueDate: '2027-02-01', heldCents: 12300 })
    answer = { status: 409, body: { error: 'Someone changed this bill.' } }
    fireEvent.change(due(d), { target: { value: '2027-01-20' } })
    await act(async () => { fireEvent.blur(due(d)) })
    expect(within(d).getByRole('alert').textContent).toBe('Someone changed this bill.')
    expect([due(d).value, held(d).value]).toEqual(['2027-02-01', '123.00'])
    await act(async () => { fireEvent.focus(due(d)); fireEvent.blur(due(d)) })
    expect(posts).toHaveLength(1)
  })
  it('refused on something else: a date typed but not saved gives way too', async () => {
    const d = await open3()
    fireEvent.change(due(d), { target: { value: '2027-01-20' } })
    bills = changedBy({})
    answer = { status: 409, body: { error: 'Someone changed this bill.' } }
    await act(async () => { fireEvent.change(within(d).getByLabelText('Cost code'), { target: { value: 'labor' } }) })
    expect(due(d).value).toBe('2027-01-15')
  })
  it('our own save of the date keeps the held amount being typed', async () => {
    const d = await open3()
    fireEvent.change(held(d), { target: { value: '50' } })
    bills = changedBy({ dueDate: '2027-01-20' })
    answer = { status: 200, body: { ok: true, changed: true, version: 2 } }
    fireEvent.change(due(d), { target: { value: '2027-01-20' } })
    await act(async () => { fireEvent.blur(due(d)) })
    expect([due(d).value, held(d).value]).toEqual(['2027-01-20', '50'])
  })
})
it('a tap while another save runs waits its turn, and goes in with the bill as the first save left it', async () => {
  await show()
  await screen.findByTestId('bills-card')
  const d = await openBill('Blue Ridge Plumbing and Gas Company')
  let release = () => {}
  const real = global.fetch as jest.Mock
  const gate = new Promise<void>((r) => { release = r })
  global.fetch = jest.fn(async (u: string, init?: RequestInit) => { const n = posts.length; const r = await real(u, init); if (init?.method === 'POST' && n === 0) await gate; return r }) as never
  answer = { status: 200, body: { ok: true, changed: true, version: 2 } }
  const box = within(d).getByLabelText('Due date')
  fireEvent.change(box, { target: { value: '2027-01-20' } })
  await act(async () => { fireEvent.blur(box) })
  const undo = within(d).getByText('Undo') as HTMLButtonElement
  expect(undo.disabled).toBe(false)
  await act(async () => { fireEvent.click(undo) })
  expect(posts).toHaveLength(1)
  await act(async () => { release() })
  await waitFor(() => expect(posts).toHaveLength(2))
  expect(posts.map((p) => [p.body.action, p.body.version])).toEqual([['set_due', 1], ['ok_to_pay', 2]])
})

describe('a save that fails after the sheet closed is said on the page', () => {
  const type = async () => {
    await show()
    await screen.findByTestId('bills-card')
    const d = await openBill('Carolina Drywall')
    const box = within(d).getByLabelText('Due date')
    fireEvent.change(box, { target: { value: '2027-01-20' } })
    return { d, box }
  }
  /** Every save waits for `answerNow`, then finds no connection. */
  const offline = () => {
    const real = global.fetch as jest.Mock
    let answerNow = () => {}
    const gate = new Promise<void>((r) => { answerNow = r })
    global.fetch = jest.fn(async (u: string, init?: RequestInit) => { if (init?.method !== 'POST') return real(u, init); posts.push({ url: u, body: JSON.parse(String(init.body)) }); await gate; throw new Error('offline') }) as never
    return () => act(async () => answerNow())
  }
  let said: jest.SpyInstance
  beforeEach(() => { said = jest.spyOn(toast, 'error').mockImplementation(() => undefined as never) })
  afterEach(() => said.mockRestore())

  it('typed, Close tapped while offline: a message that names the bill, once', async () => {
    const { d, box } = await type()
    const answerNow = offline()
    fireEvent.blur(box)
    fireEvent.click(within(d).getByRole('button', { name: /Close/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(said).not.toHaveBeenCalled()
    await answerNow()
    expect(posts.map((p) => p.body.due_date)).toEqual(['2027-01-20'])
    expect(said.mock.calls.map((c) => c[0])).toEqual(['Carolina Drywall: No connection. Try again.'])
  })
  it('closed with Escape: the typed date is still sent, and its failure still said', async () => {
    const { d } = await type()
    const answerNow = offline()
    fireEvent.keyDown(d, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await answerNow()
    expect(posts).toHaveLength(1)
    expect(said).toHaveBeenCalledTimes(1)
  })
  it('sheet still open: said in the sheet only, and leaving the box again tries again', async () => {
    const { d, box } = await type()
    const answerNow = offline()
    fireEvent.blur(box)
    await answerNow()
    expect(within(d).getByRole('alert').textContent).toContain('No connection')
    expect(said).not.toHaveBeenCalled()
    await act(async () => { fireEvent.blur(box) })
    expect(posts).toHaveLength(2)
  })
})

describe('draws and files on a bill', () => {
  const withBill = (id: string, over: object, view: object = {}) => { const v = harnessBills(); return { ...v, ...view, bills: v.bills.map((b) => (b.id === id ? { ...b, ...over } : b)) } }
  const draw = (over: 'paid' | 'removed') => ({ waitsOn: { id: 'dr4', label: 'Draw 4 Drywall', over } })
  it('the draw is paid: said as paid, never as waiting', async () => {
    bills = withBill('b3', draw('paid'))
    await show()
    await screen.findByTestId('bills-card')
    expect(rows()[2]).toContain('#5520 · Not OK to pay yet · Draw 4 Drywall is paid')
    fireEvent.click(within(screen.getAllByTestId('bill-row')[2]).getByText('Record payment'))
    expect((await screen.findByRole('dialog')).textContent).not.toContain('It waits on')
  })
  it('the draw is off the plan: the line says nothing, the picker says so and can be cleared', async () => {
    bills = withBill('b3', draw('removed'), { draws: [] })
    await show()
    await screen.findByTestId('bills-card')
    expect(rows()[2]).not.toContain('Draw')
    const d = await openBill('Carolina Drywall')
    const pick = within(d).getByLabelText('Waits on') as HTMLSelectElement
    expect(pick.selectedOptions[0].textContent).toBe('Draw 4 Drywall (off the plan)')
    await act(async () => { fireEvent.change(pick, { target: { value: '' } }) })
    expect(posts[0].body).toMatchObject({ action: 'waits_on', line_id: null })
  })
  it('no access to supplier files: neither the files nor their boxes; may open but not add: no boxes', async () => {
    bills = withBill('b1', {}, { files: { see: false, attach: false } })
    await show()
    await screen.findByTestId('bills-card')
    let d = await openBill('Tri-County Framing')
    expect(d.textContent).not.toMatch(/Their invoice(?! number)|waiver|TC-1182\.pdf/)
    cleanup()
    bills = withBill('b1', {}, { files: { see: true, attach: false } })
    await show()
    await screen.findByTestId('bills-card')
    d = await openBill('Tri-County Framing')
    expect(within(d).getByText('TC-1182.pdf')).toBeTruthy()
    expect(d.textContent).not.toMatch(/tap to choose|Add another file/)
  })
})

it('replacing the waiver fails because someone else replaced it first: the message, and the bill as it is now', async () => {
  const v = harnessBills()
  const b3 = (filename: string, documentId: string) => ({ ...v, bills: v.bills.map((b) => (b.id === 'b3' ? { ...b, waiver: { documentId, filename } } : b)) })
  bills = b3('old waiver.pdf', 'w1')
  await show()
  await screen.findByTestId('bills-card')
  const d = await openBill('Carolina Drywall')
  const real = global.fetch as jest.Mock
  const sent: string[] = []
  global.fetch = jest.fn(async (u: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return real(u, init)
    sent.push(u)
    bills = b3('newer waiver.pdf', 'w2')
    return { ok: false, status: 409, json: async () => ({ error: 'A newer version was just uploaded. Refresh to see it.' }) }
  }) as never
  const box = d.querySelectorAll('input[type=file]')[1]
  await act(async () => { fireEvent.change(box, { target: { files: [new File(['x'], 'w.pdf', { type: 'application/pdf' })] } }) })
  await waitFor(() => expect(within(d).getByText('newer waiver.pdf')).toBeTruthy())
  expect(sent).toEqual(['/api/ops/jobs/j1/documents/w1/replace'])
  expect(within(d).getByRole('alert').textContent).toContain('A newer version')
  expect(within(d).queryByText('old waiver.pdf')).toBeNull()
})

it('without Project tools (a roofer): the bills are there and nothing about budgets, codes, draws or houses is', async () => {
  mockTools = false
  const v = harnessBills()
  bills = { ...v, codes: [], draws: [], bills: v.bills.map((b) => ({ ...b, costCode: null, waitsOn: null })) }
  render(<JobProjectTools part="money" features={{ projectTools: mockTools, tradeBills: mockOn }} jobId="j1" canEdit isOwner />)
  await screen.findByTestId('bills-card')
  expect(urls.every((u) => u.endsWith('/bills'))).toBe(true)
  expect(screen.queryByTestId('budget-card')).toBeNull()
  const d = await openBill('Carolina Drywall')
  expect(within(d).getByLabelText('Due date')).toBeTruthy()
  expect(within(d).getByLabelText('Held back')).toBeTruthy()
  expect(within(d).queryByLabelText('Cost code')).toBeNull()
  expect(within(d).queryByLabelText('Waits on')).toBeNull()
  expect(document.body.textContent).not.toMatch(/budget|cost code|draw \d|house/i)
})
