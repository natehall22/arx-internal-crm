/** The builder: a $0 quote asks once, recurring-only never does, the Items step is honest, and a quote starts in the company's color. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let search = ''
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const profile = jest.requireActual('@/lib/org-profile').resolveOrgProfile({ profile: { id: 'lawn_landscape' } })
  const features = { squaresPricing: false, quoteApproval: true, servicePlans: true }
  return { useOrgFeatures: () => features, useOrgProfile: () => profile, useOrgBrandNames: () => ({ original: false }), useOrgTimeZone: () => 'America/New_York', useRoofingWord: () => (_a: string, b: string) => b }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), undo: jest.fn(), dismiss: jest.fn() }) }))
jest.mock('@/components/proposals/FastStartSheet', () => function Stub() { return <div>fast start</div> })

import Builder from '@/app/proposals/builder/page'
import { ConfirmHost } from '@/components/ui/confirm-dialog'

const base = {
  role: 'admin', roofingTypes: [], pricebookItems: [], adders: [], priceLists: [], financingPrograms: [], quoteColor: '#0b5d3b',
  salesTax: { enabled: false, rates: [], defaultRateIds: [] },
  servicePlanTemplates: [{ id: 't1', name: 'Mowing', basisLabel: 'per visit', schedule: 'Weekly', defaultPrice: 45 }], planStartDefault: '2027-03-01',
  opportunity: { id: 'o1', contact_name: 'Pat Lee', contact_email: 'pat@example.com', contact_phone: '704-555-0100', address_text: '1 Main St' },
}
let data: Record<string, unknown> = base
let failNext = false
let saves: Array<{ proposal: Record<string, unknown>; lineItems: unknown[] }> = []
let uuid = 0
if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => `id-${++uuid}`, configurable: true }) // jsdom has none

beforeEach(() => {
  search = 'opportunity_id=o1'; data = base; saves = []; failNext = false
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PUT') {
      saves.push(JSON.parse(String(init.body)))
      if (failNext) { failNext = false; return { ok: false, status: 503, json: async () => ({ error: 'down' }) } }
      return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p9' } }) }
    }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const open = async () => { render(<><Builder /><ConfirmHost /></>); await screen.findByTestId('builder-total'); if (search.startsWith('opp')) await screen.findByDisplayValue('Pat Lee') }
const dialog = async () => within(await screen.findByRole('alertdialog'))

it('an empty quote: Items is not done, the bar has no price, and saving asks once', async () => {
  await open()
  expect(screen.getByTestId('builder-total').textContent).toContain('No price yet')
  tap('Continue'); tap('Review Quote')
  expect(screen.getByRole('button', { name: 'Step 1, Customer Info, done' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Step 2, Items, not done' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Step 3, Review, current' }).getAttribute('aria-current')).toBe('step')
  tap('Save draft')
  let d = await dialog()
  expect(d.getByText('This quote is $0. Save it anyway?')).toBeTruthy()
  fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(saves).toHaveLength(0)
  // A yes holds: the save that failed is tried again without asking.
  failNext = true
  tap('Save draft')
  d = await dialog()
  fireEvent.click(d.getByRole('button', { name: 'Save draft' }))
  await waitFor(() => expect(saves).toHaveLength(1))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save draft' }) as HTMLButtonElement).disabled).toBe(false))
  tap('Save draft')
  await waitFor(() => expect(saves).toHaveLength(2))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(saves[1].proposal).toMatchObject({ total: 0, accent_color: '#0b5d3b' })
})

it('recurring only ($0 one-time) saves with no question, shows its price on the bar, and Items is done', async () => {
  await open()
  tap('Continue')
  fireEvent.change(screen.getByLabelText('Plan template'), { target: { value: 't1' } })
  expect(screen.getByTestId('builder-total').textContent).toBe('Recurring$45 per visit')
  tap('Review Quote')
  expect(screen.getByRole('button', { name: 'Step 2, Items, done' })).toBeTruthy()
  tap('Save quote')
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0].proposal.total).toBe(0)
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it.each(['recurring', 'one-time'])('only an unticked %s option: asks, and says to tick one; ticked, it never asks', async (kind) => {
  await open()
  tap('Continue')
  if (kind === 'recurring') fireEvent.change(screen.getByLabelText('Plan template'), { target: { value: 't1' } })
  else {
    fireEvent.change(screen.getByLabelText('Line name'), { target: { value: 'Mulch' } })
    fireEvent.change(screen.getByLabelText('Line price'), { target: { value: '120' } })
    tap('Add line')
  }
  fireEvent.click(screen.getByLabelText('Optional'))
  tap('Review Quote'); tap('Save draft')
  const d = await dialog()
  expect(d.getByText('This quote is $0. Save it anyway?')).toBeTruthy()
  expect(d.getByText('Check at least one option to start with.')).toBeTruthy()
  fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(saves).toHaveLength(0)
  tap(/^Step 2, Items/)
  fireEvent.click(screen.getByLabelText('Starts checked'))
  tap('Review Quote'); tap('Save quote')
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('a priced quote never asks', async () => {
  await open()
  tap('Continue')
  fireEvent.change(screen.getByLabelText('Line name'), { target: { value: 'Mulch' } })
  fireEvent.change(screen.getByLabelText('Line price'), { target: { value: '120' } })
  tap('Add line'); tap('Review Quote'); tap('Save quote')
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0].proposal.total).toBe(120)
})

it('scratch pad: the question comes before the customer sheet, and only there', async () => {
  search = 'scratch=1'
  data = { ...base, opportunity: null, quoteExtras: { quickPricing: true } }
  await open()
  fireEvent.click(await screen.findByTestId('scratch-save'))
  const d = await dialog()
  expect(screen.queryByText('fast start')).toBeNull()
  fireEvent.click(d.getByRole('button', { name: 'Save draft' }))
  await screen.findByText('fast start')
  expect(saves).toHaveLength(0)
})

it('an existing quote keeps its stored color on screen and when saved again', async () => {
  search = 'proposal_id=p1'
  data = { ...base, opportunity: null, existingProposal: {
    proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_phone: '704', customer_address: '1 Main St', total: 100, accent_color: '#4f46e5' },
    lineItems: [{ id: 'l1', category: 'Other', name: 'Work', unit: 'each', quantity: 1, unit_price: 100, line_total: 100, is_adder: false }],
  } }
  await open()
  tap(/^Step 3, Review/)
  expect(screen.getByTestId('quote-header').style.backgroundColor).toBe('rgb(79, 70, 229)')
  expect(screen.getByRole('button', { name: 'Accent color #4f46e5' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: 'Company color' }).getAttribute('aria-pressed')).toBe('false')
  tap('Save quote')
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0].proposal.accent_color).toBe('#4f46e5')
})

it('"Not complete" goes to the items with the cursor in the add row, and a price turns "Save draft" into "Save quote"', async () => {
  await open()
  tap('Continue'); tap('Review Quote')
  tap('Price missing: add an item')
  expect(screen.getByRole('button', { name: 'Step 2, Items, current' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Line name'))
  fireEvent.change(screen.getByLabelText('Line name'), { target: { value: 'Mulch' } })
  fireEvent.change(screen.getByLabelText('Line price'), { target: { value: '0' } })
  tap('Add line'); tap('Review Quote')
  tap('Price missing: enter a price')
  expect(document.activeElement).toBe(screen.getByLabelText('Rate of Mulch'))
  fireEvent.change(screen.getByLabelText('Rate of Mulch'), { target: { value: '120' } })
  tap('Review Quote')
  expect(screen.getByRole('button', { name: 'Save quote' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Price missing/ })).toBeNull()
})

it('a $0 "draft" whose customer holds a live link is never called a draft', async () => {
  search = 'proposal_id=p1'
  data = { ...base, opportunity: null, existingProposal: { liveLink: true,
    proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_phone: '704', customer_address: '1 Main St', total: 0 },
    lineItems: [{ id: 'l1', category: 'Other', name: 'Work', unit: 'each', quantity: 1, unit_price: 0, line_total: 0, is_adder: false }],
  } }
  await open()
  tap(/^Step 3, Review/)
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  tap('Save quote')
  expect((await dialog()).getByRole('button', { name: 'Save quote' })).toBeTruthy()
})

it('some lines priced and others not: a quiet note beside Save that does not block', async () => {
  search = 'proposal_id=p1'
  const line = (id: string, unit_price: number) => ({ id, category: 'Other', name: `Work ${id}`, unit: 'each', quantity: 1, unit_price, line_total: unit_price, is_adder: false })
  data = { ...base, opportunity: null, existingProposal: {
    proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_phone: '704', customer_address: '1 Main St', total: 100 },
    lineItems: [line('a', 100), line('b', 0), line('c', 0)],
  } }
  await open()
  tap(/^Step 3, Review/)
  expect(screen.getByText('2 lines have no price')).toBeTruthy()
  tap('Save quote')
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
