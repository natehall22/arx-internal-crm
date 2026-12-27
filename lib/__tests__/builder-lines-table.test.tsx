/** The builder's estimating table: lines from the keyboard, price-list names as their own items, order, and the preview beside it with no extra requests. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let search = 'opportunity_id=o1'
let wide = false
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' }))
jest.mock('@/components/Nav', () => function Stub() { return null })
let simple = true
jest.mock('@/hooks/useOrgFeatures', () => {
  const { resolveOrgProfile } = jest.requireActual('@/lib/org-profile')
  const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape' } }); const roof = resolveOrgProfile({})
  const a = { squaresPricing: false, quoteApproval: true, servicePlans: false }; const b = { squaresPricing: true, quoteApproval: false, servicePlans: false }
  const brand = { name: 'Green Acres', legalName: 'Green Acres LLC', shortName: 'Green Acres' }
  return { useOrgFeatures: () => (simple ? a : b), useOrgProfile: () => (simple ? lawn : roof), useOrgBrandNames: () => brand, useOrgTimeZone: () => 'America/New_York', useRoofingWord: () => (x: string) => x }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'

const item = (id: string, name: string, unit: string, unit_price: number, more = {}) => ({ id, name, category: 'Landscaping', unit, unit_price, is_adder: false, visibility: 'all', ...more })
const base = {
  role: 'admin', roofingTypes: [], adders: [], priceLists: [], financingPrograms: [], quoteColor: '#0b5d3b', salesTax: { enabled: false, rates: [], defaultRateIds: [] },
  pricebookItems: [item('p1', 'Mulch install', 'yard', 85), item('p2', 'Sod', 'pallet', 200, { price_options: [{ key: 's', label: 'Small', price: 210 }, { key: 'l', label: 'Large', price: 260 }] })],
  opportunity: { id: 'o1', contact_name: 'Pat Lee', contact_email: 'pat@example.com', contact_phone: '704-555-0100', address_text: '1 Main St' },
}
let data: Record<string, unknown> = base
let saves: Array<{ lineItems: Array<Record<string, unknown>>; proposal: Record<string, unknown> }> = []
let uuid = 0
if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => `id-${++uuid}`, configurable: true }) // jsdom has none

beforeEach(() => {
  search = 'opportunity_id=o1'; wide = false; simple = true; data = base; saves = []
  window.matchMedia = ((q: string) => ({ matches: q.includes('1200px') ? wide : q.includes('pointer: fine'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) { saves.push(JSON.parse(String(init.body))); return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p9' } }) } }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const open = async () => { render(<Builder />); await screen.findByDisplayValue('Pat Lee') }
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const enter = () => fireEvent.submit(screen.getByTestId('typed-line'))
const names = () => screen.queryAllByTestId('item-row').map((r) => r.querySelector('p')?.textContent)
const save = async () => { tap(/^Review /); tap(/^Save /); await waitFor(() => expect(saves).toHaveLength(1)); return saves[0] }

it('three lines from the keyboard: a list name is that item at its price, another name is a typed line; the cursor goes back to the name', async () => {
  await open(); tap('Continue')
  expect(document.activeElement).toBe(screen.getByLabelText('Line name'))
  type('Line name', 'mulch INSTALL'); type('Line quantity', '8.5')
  expect((screen.getByLabelText('Line price') as HTMLInputElement).value).toBe('85')
  enter()
  expect(document.activeElement).toBe(screen.getByLabelText('Line name'))
  expect(screen.queryByRole('dialog')).toBeNull()
  type('Line name', 'Clean-up'); type('Line quantity', '3'); type('Line price', '62.5'); enter()
  type('Line name', 'Mulch install'); type('Line price', '80'); enter() // another price typed over a list name: a typed line, as before
  const { lineItems, proposal } = await save()
  expect(lineItems.map((l) => [l.name, l.pricebook_item_id, l.quantity, l.unit, l.unit_price, l.line_total])).toEqual([
    ['Mulch install', 'p1', 8.5, 'yard', 85, 722.5], ['Clean-up', null, 3, 'each', 62.5, 187.5], ['Mulch install', null, 1, 'yards', 80, 80],
  ])
  expect(proposal.total).toBe(990)
})

it('Enter on half a line adds nothing; an item with sizes asks which', async () => {
  await open(); tap('Continue')
  type('Line name', 'Clean-up'); enter()
  expect(names()).toEqual([])
  expect(screen.getByTestId('typed-line-hint').textContent).toBe('Enter a name, quantity and price')
  type('Line name', 'Sod'); type('Line quantity', '4'); enter()
  expect(names()).toEqual([])
  const box = within(screen.getByRole('dialog', { name: 'Quantity' }))
  expect(box.getByDisplayValue('4')).toBeInTheDocument()
  fireEvent.click(box.getByRole('radio', { name: /Large/ })); fireEvent.click(box.getByRole('button', { name: /^Add to/ }))
  expect(names()).toEqual(['Sod (Large)'])
})

it('moving a line changes the order saved and nothing else; the first has no Up and the last no Down', async () => {
  await open(); tap('Continue')
  for (const n of ['A', 'B', 'C']) { type('Line name', n); type('Line price', '10'); enter() }
  tap('Move C up')
  expect(names()).toEqual(['A', 'C', 'B'])
  tap('Move A down')
  expect(names()).toEqual(['C', 'A', 'B'])
  expect((screen.getByLabelText('Move C up') as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByLabelText('Move B down') as HTMLButtonElement).disabled).toBe(true)
  tap('Remove A')
  const { lineItems, proposal } = await save()
  expect(lineItems.map((l) => l.name)).toEqual(['C', 'B'])
  expect(proposal.total).toBe(20)
})

it('an option says whether it is in the total', async () => {
  await open(); tap('Continue')
  type('Line name', 'Lighting'); type('Line price', '500'); enter()
  fireEvent.click(screen.getByLabelText('Customer can choose'))
  expect(names()[0]).toBe('LightingOption · not in total')
  fireEvent.click(screen.getByLabelText('Included unless they remove it'))
  expect(names()[0]).toBe('LightingOption · in total')
})

it('roofing: a base line moves only among base lines, and an add-on is picked by name', async () => {
  simple = false
  search = 'proposal_id=p1'
  const row = (id: string, name: string, is_adder: boolean) => ({ id, category: 'Roofing', name, description: '', unit: 'each', quantity: 1, unit_price: 100, line_total: 100, is_adder })
  data = { ...base, opportunity: null, adders: [item('g1', 'Seamless gutters', 'lf', 10, { is_adder: true, adder_category: 'Gutters' })], existingProposal: { proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'p@example.com', customer_phone: '1', customer_address: '1 Main St', total: 300 }, lineItems: [row('l1', 'Shingles', false), row('l2', 'Vent', true), row('l3', 'Ridge', false)] } }
  render(<Builder />)
  await screen.findByRole('heading', { name: 'Project Items' })
  tap('Move Ridge up')
  expect(names()).toEqual(['Ridge', 'Shingles'])
  tap(/^Continue/)
  type('Line name', 'Not on the list')
  expect((screen.getByRole('button', { name: 'Add line' }) as HTMLButtonElement).disabled).toBe(true)
  type('Line name', 'Seamless gutters'); type('Line quantity', '160'); enter()
  const { lineItems } = await save()
  expect(lineItems.map((l) => [l.name, l.quantity])).toEqual([['Ridge', 1], ['Vent', 1], ['Shingles', 1], ['Seamless gutters', 160]])
})

it('from 1200px the same preview sits beside every step, follows typing, names the company, holds no line price, and asks the server nothing', async () => {
  wide = true
  await open()
  const side = () => within(screen.getByRole('complementary', { name: 'Customer preview' }))
  expect(side().getByText('Green Acres')).toBeInTheDocument()
  expect(side().getAllByText('No price yet').length).toBeGreaterThan(0)
  expect(screen.getByTestId('quote-header').style.backgroundColor).toBe('rgb(11, 93, 59)')
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  const before = (global.fetch as jest.Mock).mock.calls.length
  fireEvent.change(screen.getByDisplayValue('Pat Lee'), { target: { value: 'Pat Leeds' } })
  expect(side().getByText('Prepared for Pat Leeds')).toBeInTheDocument()
  tap('Continue')
  type('Line name', 'Mulch install'); type('Line quantity', '2'); enter()
  expect(side().getByText('2 yards')).toBeInTheDocument()
  expect(side().getAllByText('$170.00').length).toBeGreaterThan(0)
  expect(side().queryByText(/85/)).toBeNull()
  expect((global.fetch as jest.Mock).mock.calls.length).toBe(before)
  tap(/^Review /)
  expect(screen.queryByRole('complementary', { name: 'Customer preview' })).toBeNull()
  expect(screen.getAllByTestId('quote-preview')).toHaveLength(1)
})
