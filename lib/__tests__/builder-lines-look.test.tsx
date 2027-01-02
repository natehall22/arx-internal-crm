/** The line cards' words and Undo: what a $0 line says, the one price-book button, and that taking a line out and putting it back saves the same quote. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

let search = 'proposal_id=p1'
jest.mock('next/navigation', () => { const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }; return { useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' } })
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const features = { squaresPricing: true, quoteApproval: false, servicePlans: false }
  const profile = jest.requireActual('@/lib/org-profile').resolveOrgProfile({})
  return { useOrgFeatures: () => features, useOrgProfile: () => profile, useOrgBrandNames: () => ({ original: false }), useOrgTimeZone: () => 'America/New_York', useRoofingWord: () => (a: string) => a }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), undo: jest.fn(() => 7), dismiss: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'
import { toast } from '@/components/ui/toast'

type Row = Record<string, unknown>
const row = (id: string, name: string, unit: string, quantity: number, unit_price: number, more: Row = {}): Row => ({ id, category: 'Roofing', name, description: '', unit, quantity, unit_price, line_total: Math.round(quantity * unit_price * 100) / 100, is_adder: false, ...more })
const LINES = [row('a', 'Architectural Installation', 'square', 28.63, 451.2), row('b', 'Ridge Cap Shingles', 'square', 0.96, 0), row('c', 'Hip Cap Shingles', 'square', 0.07, 0)]
let lines: Row[] = LINES
let types: Row[] = []
let saves: Row[] = []
let extra: Row = {}
let items: Row[] = []

let ids = 0
if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => `auto-${++ids}`, configurable: true }) // jsdom has none

beforeEach(() => {
  search = 'proposal_id=p1'
  lines = LINES; types = []; saves = []; extra = {}; items = []
  ;(toast.undo as jest.Mock).mockClear()
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) { saves.push(JSON.parse(String(init.body))); return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p1' } }) } }
    const data = { role: 'admin', roofingTypes: types, pricebookItems: items, adders: [], priceLists: [], financingPrograms: [], salesTax: { enabled: false, rates: [], defaultRateIds: [] },
      existingProposal: { proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'p@example.com', customer_phone: '7045550101', customer_address: '1 Main St', tax_rate: 0, total: 12917.86 }, lineItems: lines }, ...extra }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const open = async () => { render(<Builder />); await screen.findByRole('heading', { name: 'Project Items' }) }
const cards = () => screen.getAllByTestId('item-row')
const totals = () => cards().map((c) => c.querySelector('[data-testid=line-total]')?.textContent)
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const save = async () => { tap(/^Step \d, Review/); tap(/^Save /); await waitFor(() => expect(saves).toHaveLength(1)); const s = saves[0]; saves = []; return s }

it('caps beside a priced roof say Included; the units sit with the quantities and the list has its own total', async () => {
  await open()
  expect(totals()).toEqual(['$12,917.86', 'Included', 'Included'])
  expect(screen.getAllByTestId('qty-unit').map((u) => u.textContent)).toEqual(['sq', 'sq', 'sq'])
  expect(screen.getByTestId('lines-total').textContent).toContain('Items subtotal$12,917.86')
  tap(/^Step \d, Review/)
  expect(screen.queryByText(/have no price/)).toBeNull()
})

it('a $0 line that is not a cap, and caps with no priced roof, say No price', async () => {
  lines = [row('a', 'Architectural Installation', 'square', 28.63, 0), LINES[1], row('d', 'Vent', 'each', 1, 0)]
  await open()
  expect(totals()).toEqual(['No price', 'No price', 'No price'])
})

it('the price book is mentioned only when nothing else can price the job, as one button to it', async () => {
  await open()
  expect(screen.getByRole('link', { name: 'Add price book items' }).getAttribute('href')).toBe('/admin/pricing?tab=price-book')
})

it('a company with roofing types is never told its price book is empty', async () => {
  types = [{ id: 't1', name: 'Architectural', price_per_square: 451.2, is_default: true }]
  await open()
  expect(screen.queryByTestId('no-price-items')).toBeNull()
})

it('remove then Undo saves exactly what an untouched quote saves; a second Undo adds nothing', async () => {
  await open()
  const before = await save()
  cleanup()
  ;(toast.undo as jest.Mock).mockClear()
  await open()
  tap('Remove Ridge Cap Shingles')
  expect(cards()).toHaveLength(2)
  const [message, undo] = (toast.undo as jest.Mock).mock.calls[0]
  expect(message).toBe('Removed: Ridge Cap Shingles')
  act(() => { undo(); undo() })
  expect(cards()).toHaveLength(3)
  const after = await save()
  expect(after.lineItems).toEqual(before.lineItems)
  expect((after.proposal as Row).total).toBe((before.proposal as Row).total)
  expect((toast.dismiss as jest.Mock).mock.calls).toContainEqual([7])
})

it('an unticked optional roof line or one at 0 squares does not include the caps; a 0% line says No price like the count does', async () => {
  for (const more of [{ is_optional: true, optional_default_on: false }, { quantity: 0 }]) {
    lines = [{ ...LINES[0], ...more }, LINES[1], row('f', 'Fee', 'percent', 1, 0, { price_type: 'percentage' })]
    await open()
    expect(totals().slice(1)).toEqual(['No price', 'No price'])
    cleanup()
  }
})

it('after "Use it" on a newer measurement the old Undo is gone and cannot add a second cap', async () => {
  extra = { newerMeasurement: { id: 'm2', total_squares: 30, ridges_lf: 120, hips_lf: 10 } }
  await open()
  tap('Remove Ridge Cap Shingles')
  const undo = (toast.undo as jest.Mock).mock.calls[0][1]
  ;(toast.dismiss as jest.Mock).mockClear()
  tap('Use it')
  expect((toast.dismiss as jest.Mock).mock.calls).toContainEqual([7])
  await waitFor(() => expect(screen.getAllByText('Ridge Cap Shingles')).toHaveLength(1))
  act(() => { undo() })
  expect(screen.getAllByText('Ridge Cap Shingles')).toHaveLength(1)
})

it('the automatic small-order charge is a line, so the lists add up to the total', async () => {
  items = [{ id: 'sod', name: 'Sod pallet', category: 'Sod', unit: 'pallet', unit_price: 200, is_adder: false, visibility: 'all', small_order: { belowQty: 5, price: 75, label: 'Small order charge' } }]
  lines = [LINES[0], row('s', 'Sod pallet', 'pallet', 3, 200, { pricebook_item_id: 'sod', category: 'Sod' })]
  await open()
  await waitFor(() => expect(cards()).toHaveLength(3))
  expect(cards()[2].textContent).toContain('Small order charge')
  expect(screen.getByTestId('lines-total').textContent).toContain('Items subtotal$13,592.86')
  expect(screen.getByTestId('builder-total').textContent).toContain('$13,592.86')
})

it('"No roof" with an empty price book still shows the way forward', async () => {
  types = [{ id: 't1', name: 'Architectural', price_per_square: 451.2, is_default: true }]
  search = 'opportunity_id=o1'
  extra = { existingProposal: null, measurement: { id: 'm1', total_squares: 20, status: 'completed' }, opportunity: { id: 'o1', contact_name: 'Pat Lee', contact_email: 'p@example.com', contact_phone: '7045550101', address_text: '1 Main St' } }
  render(<Builder />)
  await screen.findByDisplayValue('Pat Lee')
  tap(/^Step \d, Roofing Type/)
  tap(/No roof on this quote/)
  tap(/^Step \d, Items/)
  expect(screen.getByTestId('no-price-items').textContent).toContain('No roof on this quote')
  expect(screen.getByRole('button', { name: 'Go to Add-ons' })).toBeTruthy()
})

it('one of two ridge caps comes back with Undo', async () => {
  lines = [LINES[0], LINES[1], row('b2', 'Ridge Cap Shingles', 'square', 0.5, 0)]
  await open()
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove Ridge Cap Shingles' })[0])
  act(() => { (toast.undo as jest.Mock).mock.calls[0][1]() })
  expect(cards()).toHaveLength(3)
})

it('the small-order charge on an add-on item is in the add-ons group of the Internal Breakdown, not lost', async () => {
  items = []
  extra = { adders: [{ id: 'sod', name: 'Sod pallet', category: 'Sod', unit: 'pallet', unit_price: 200, is_adder: true, visibility: 'all', small_order: { belowQty: 5, price: 75, label: 'Small order charge' } }] }
  lines = [LINES[0], row('s', 'Sod pallet', 'pallet', 3, 200, { pricebook_item_id: 'sod', category: 'Sod', is_adder: true })]
  await open()
  tap(/^Step \d, Review/)
  const box = screen.getByTestId('staff-breakdown').textContent
  expect(box).toContain('Small order charge')
  expect(box).toContain('Base Project Price$12,917.86')
  expect(box).toContain('Total Add-Ons$675.00')
})
