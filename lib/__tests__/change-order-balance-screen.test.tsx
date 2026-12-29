/** The balance the change order prints is on the screen where the customer signs: on the rep's device and on the emailed page. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let mockPlanOn = false
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgBrandNames: () => ({ shortName: 'Acme' }), useOrgFeatures: () => ({ fundingPlan: mockPlanOn }) }))
jest.mock('@/components/contracts/SignaturePad', () => function Pad({ onChange, value }: { onChange: (v: string | null) => void; value: string | null }) { return <button type="button" onClick={() => onChange('data:image/png;base64,xx')}>{value ? 'signed' : 'sign'}</button> })
jest.mock('@/components/signing/useSigningBeacon', () => ({ useSigningBeacon: () => undefined }))
import CustomerSigningForm from '@/app/change-orders/sign/[token]/CustomerSigningForm'
import ChangeOrderModal from '@/components/change-orders/ChangeOrderModal'

/** What the server says has been paid. */
let paidNow = 300.5
let answers: Array<{ ok: boolean; body: Record<string, unknown> }> = []
let calls: Array<{ url: string; body: Record<string, unknown> }> = []
beforeEach(() => {
  jest.useFakeTimers(); calls = []; answers = []; paidNow = 300.5
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) })
    const asked = calls.at(-1)!.body.updatedTotal as number
    if (url.includes('/choices')) return { ok: true, json: async () => ({ addedDays: true, payers: [{ id: 'buyer', name: 'The Harts' }] }) }
    if (url.includes('/remaining')) return { ok: true, json: async () => ({ updatedRemaining: asked - paidNow }) }
    const a = answers.shift() ?? { ok: true, body: { success: true } }
    return { ok: a.ok, json: async () => a.body }
  }) as never
})
afterEach(() => { mockPlanOn = false; jest.useRealTimers() })
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(600) })
const open = (amountCollected: number | null) => render(<ChangeOrderModal isOpen onClose={() => undefined} projectId="p1" projectAddress="1 Main" customerName="Pat" customerEmail={null} originalContractAmount={1000} originalContractDate={null} originalContractId={null} paymentMethod="cash" amountCollected={amountCollected} jobId="j1" repName="Rep" nextCoNumber="CO-1" onSuccess={() => undefined} />)
const figures = () => screen.getByTestId('signing-figures').textContent

it('someone who may not see payments: nothing until the customer signs here, then the server’s figure, following the total', async () => {
  const { container } = open(null)
  await settle()
  expect(calls.filter((c) => c.url.includes('/remaining'))).toEqual([])
  fireEvent.click(screen.getByText('Sign in person now'))
  expect(figures()).toContain('loading')
  await settle()
  expect(figures()).toBe('New total $1,000.00Remaining balance $699.50')
  fireEvent.change(screen.getByDisplayValue('1000'), { target: { value: '1100' } })
  expect(figures()).not.toContain('$699.50')
  await settle()
  expect(figures()).toBe('New total $1,100.00Remaining balance $799.50')
  expect(container.textContent).not.toMatch(/300\.5|collected/)
})
it('the figure shown goes with the signature; if it changed, the new one is shown and the signature is asked for again', async () => {
  open(null)
  fireEvent.click(screen.getByText('Sign in person now'))
  await settle()
  fireEvent.change(screen.getByPlaceholderText(/Describe the changes/), { target: { value: 'Extra' } })
  fireEvent.change(screen.getByPlaceholderText("Customer's full name"), { target: { value: 'Pat' } })
  for (const b of screen.getAllByText('sign')) fireEvent.click(b)
  answers = [{ ok: false, body: { error: 'The remaining balance has changed.', code: 'balance_changed', updatedRemaining: 500 } }]
  fireEvent.click(screen.getByText('Generate & Save Change Order'))
  await waitFor(() => expect(figures()).toContain('Remaining balance $500.00'))
  expect(calls.filter((c) => c.url.includes('/create')).at(-1)!.body).toMatchObject({ updatedRemaining: null, shownRemaining: 699.5 })
  expect([screen.getAllByText('sign'), screen.getAllByText('signed')].map((x) => x.length)).toEqual([1, 1]) // the customer's is cleared, the rep's stays
})
/** The two pads on the form: the customer's, then the rep's. */
const pads = () => screen.queryAllByText(/^sign(ed)?$/).map((b) => b.textContent)
const total = (from: string, to: string) => fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } })

it.each([[null], [300]])('a signature lasts only while what was signed stands (paid amount %s)', async (paid) => {
  open(paid)
  fireEvent.click(screen.getByText('Sign in person now'))
  if (paid === null) expect(pads()).toEqual(['sign']) // the rep's only: no pad for the customer before the balance is up
  await settle()
  const text = screen.getByPlaceholderText(/Describe the changes/)
  const customerSigns = () => { fireEvent.click(screen.getAllByText('sign')[0]); expect(pads()).toEqual(['signed', 'sign']); expect(screen.queryByTestId('signature-cleared')).toBeNull() }
  const cleared = () => { expect(pads()).toEqual(['sign', 'sign']); expect(screen.getByTestId('signature-cleared').textContent).toMatch(/edited after the customer signed, so their signature was cleared/) }
  customerSigns()
  total('1000', '5000'); await settle(); cleared()
  total('5000', '1000'); await settle(); cleared() // the old one never comes back
  customerSigns()
  fireEvent.change(text, { target: { value: 'More work' } }); cleared()
  customerSigns()
  fireEvent.change(screen.getByPlaceholderText("Customer's full name"), { target: { value: 'Pat' } })
  expect(pads()).toEqual(['signed', 'sign']) // their own name is not a term
})
it('someone who may see payments, and a payment came in: the server’s figure replaces the old one, also for the next total', async () => {
  paidNow = 300
  open(300)
  fireEvent.click(screen.getByText('Sign in person now'))
  await settle()
  fireEvent.change(screen.getByPlaceholderText(/Describe the changes/), { target: { value: 'Extra' } })
  fireEvent.change(screen.getByPlaceholderText("Customer's full name"), { target: { value: 'Pat' } })
  for (const b of screen.getAllByText('sign')) fireEvent.click(b)
  answers = [{ ok: false, body: { error: 'The remaining balance has changed.', code: 'balance_changed', updatedRemaining: 500 } }]
  fireEvent.click(screen.getByText('Generate & Save Change Order'))
  await waitFor(() => expect(figures()).toContain('Remaining balance $500.00'))
  expect(calls.filter((c) => c.url.includes('/create')).at(-1)!.body).toMatchObject({ updatedRemaining: 700, shownRemaining: 700 })
  expect(pads()).toEqual(['sign', 'signed'])
  total('1000', '1200')
  expect(figures()).toContain('Remaining balance $700.00')
})
it('someone who may see payments: the payments are read again when signing here starts, so a payment just taken is already in', async () => {
  paidNow = 500
  open(300)
  await settle()
  expect(calls).toEqual([])
  fireEvent.click(screen.getByText('Sign in person now'))
  expect(figures()).toContain('loading')
  expect(pads()).toEqual(['sign']) // the rep's only, until the figure is back
  await settle()
  expect(figures()).toContain('Remaining balance $500.00')
  expect(calls.filter((c) => c.url.includes('/remaining'))).toHaveLength(1)
  // Away and back with nothing new: the signature stays.
  fireEvent.click(screen.getAllByText('sign')[0])
  fireEvent.click(screen.getByText('Send to customer'))
  fireEvent.click(screen.getByText('Sign in person now'))
  await settle()
  expect(pads()).toEqual(['signed', 'sign'])
  expect(screen.queryByTestId('signature-cleared')).toBeNull()
})
it('the emailed page shows the stored balance the document prints', () => {
  render(<CustomerSigningForm token="t" changeOrder={{ co_number: 'CO-1', description: 'x', customer_print_name: 'Pat', updated_total: 1100, updated_remaining: '799.5', original_amount: 1000 }} />)
  expect(within(screen.getByTestId('remaining-balance')).getByText('Remaining balance $799.50')).toBeInTheDocument()
})

describe('added days and who pays (home builders)', () => {
  const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  it('without the funding plan: not asked, not looked up, not sent', async () => {
    open(300)
    await settle()
    expect(screen.queryByTestId('change-order-plan')).toBeNull()
    expect(calls.filter((c) => c.url.includes('/choices'))).toEqual([])
  })
  it('the days are part of what the customer signs: changing them after clears the signature; both are sent', async () => {
    mockPlanOn = true
    open(300)
    await settle()
    expect(screen.queryByLabelText('Who pays')).toBeNull() // the price has not gone up
    total('1000', '1500')
    type('Work days added', '4')
    type('Who pays', 'buyer')
    fireEvent.click(screen.getByText('Sign in person now'))
    await settle()
    fireEvent.change(screen.getByPlaceholderText(/Describe the changes/), { target: { value: 'Deck' } })
    fireEvent.change(screen.getByPlaceholderText("Customer's full name"), { target: { value: 'Pat' } })
    fireEvent.click(screen.getAllByText('sign')[0])
    fireEvent.click(screen.getByText('sign'))
    expect(pads()).toEqual(['signed', 'signed'])
    type('Work days added', '6')
    expect(pads()).toEqual(['sign', 'signed'])
    fireEvent.click(screen.getByText('sign'))
    fireEvent.click(screen.getByText('Generate & Save Change Order'))
    await settle()
    expect(calls.filter((c) => c.url.includes('/create')).at(-1)!.body).toMatchObject({ addedDays: 6, fundingPayerId: 'buyer', updatedTotal: 1500 })
  })
})
