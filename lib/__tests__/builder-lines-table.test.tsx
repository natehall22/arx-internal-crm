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
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), undo: jest.fn(), dismiss: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'
import { shownLineCents } from '@/lib/proposals/builder-total'
import { priceText } from '@/components/proposals/QuoteLines'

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
const save = async () => { if (screen.queryByRole('button', { name: /^Review / })) tap(/^Review /); tap(/^Save /); await waitFor(() => expect(saves).toHaveLength(1)); return saves[0] }

it('three lines from the keyboard: a list name is that item at its price, another name is a typed line; the cursor goes back to the name', async () => {
  await open(); tap('Continue')
  expect(document.activeElement).toBe(screen.getByLabelText('Line name'))
  type('Line name', 'mulch INSTALL'); type('Line quantity', '8.5')
  expect((screen.getByLabelText('Line price') as HTMLInputElement).value).toBe('85.00')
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
  tap('Reorder')
  tap('Move C up')
  expect(names()).toEqual(['A', 'C', 'B'])
  tap('Move A down')
  expect(names()).toEqual(['C', 'A', 'B'])
  expect((screen.getByLabelText('Move C up') as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByLabelText('Move B down') as HTMLButtonElement).disabled).toBe(true)
  tap('Done reordering')
  tap('Remove A')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove B')
  const { lineItems, proposal } = await save()
  expect(lineItems.map((l) => l.name)).toEqual(['C', 'B'])
  expect(proposal.total).toBe(20)
})

it('an option says whether it is in the total', async () => {
  await open(); tap('Continue')
  type('Line name', 'Lighting'); type('Line price', '500'); enter()
  fireEvent.click(screen.getByLabelText('Optional'))
  expect(names()[0]).toBe('LightingOption · not in total')
  fireEvent.click(screen.getByLabelText('Starts checked'))
  expect(names()[0]).toBe('LightingOption · in total')
})

it('roofing: a base line moves only among base lines, and an add-on is picked by name', async () => {
  simple = false
  search = 'proposal_id=p1'
  const row = (id: string, name: string, is_adder: boolean) => ({ id, category: 'Roofing', name, description: '', unit: 'each', quantity: 1, unit_price: 100, line_total: 100, is_adder })
  data = { ...base, opportunity: null, adders: [item('g1', 'Seamless gutters', 'lf', 10, { is_adder: true, adder_category: 'Gutters' })], existingProposal: { proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'p@example.com', customer_phone: '1', customer_address: '1 Main St', total: 300 }, lineItems: [row('l1', 'Shingles', false), row('l2', 'Vent', true), row('l3', 'Ridge', false)] } }
  render(<Builder />)
  await screen.findByRole('heading', { name: 'Project Items' })
  tap('Reorder')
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

const row = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, category: 'General', name, description: '', unit: 'each', quantity: 1, unit_price: 100, line_total: 100, is_adder: false, show_to_customer: true, ...more })
const existing = (lineItems: unknown[], proposal: Record<string, unknown> = {}) => ({ ...base, opportunity: null, existingProposal: { proposal: { id: 'p1', status: 'draft', title: 'Quote', customer_name: 'Pat Lee', customer_email: 'p@example.com', customer_phone: '7045550101', customer_address: '1 Main St', total: 1, ...proposal }, lineItems } })

describe('a percent line beside an option', () => {
  const lines = [row('a', 'Roof', { unit_price: 15000, line_total: 15000 }), row('o', 'Skylight', { unit_price: 2000, line_total: 2000, is_optional: true, optional_default_on: false }), row('p', 'Steep pitch', { unit: 'percent', unit_price: 8, line_total: 0, is_adder: true, price_type: 'percentage' })]
  it('is a share of what the total counts, never of an unticked option', () => {
    expect(shownLineCents(lines[2] as never, lines as never)).toBe(120000)
    const ticked = [lines[0], { ...lines[1], optional_default_on: true }, lines[2]]
    expect(shownLineCents(ticked[2] as never, ticked as never)).toBe(136000)
    const optionalPercent = [lines[0], { ...lines[2], is_optional: true }]
    expect(shownLineCents(optionalPercent[1] as never, optionalPercent as never)).toBe(120000)
  })
  it('the row and both breakdown figures say the same, and the total is what it always was', async () => {
    simple = false; search = 'proposal_id=p1'
    data = existing(lines, { tax_rate: 0 })
    render(<Builder />)
    await screen.findByRole('heading', { name: 'Project Items' })
    tap(/^Step \d, Add-Ons/)
    expect(screen.getByTestId('item-row').textContent).toContain('$1,200.00')
    tap(/^Step \d, Review/)
    expect(within(screen.getByTestId('staff-breakdown')).getAllByText('$1,200.00')).toHaveLength(2)
    expect(screen.getByTestId('builder-total').textContent).toBe('Total$16,200.00')
    const { proposal } = await save()
    expect(proposal.total).toBe(16200)
  })
})

describe('two items with one name', () => {
  beforeEach(() => { data = { ...base, pricebookItems: [item('m1', 'Mulch', 'yard', 85), item('m2', 'mulch ', 'yard', 140), item('p1', 'Pine straw', 'each', 7)] } })
  it('are never guessed between: Enter opens the two, and the one picked is the one added', async () => {
    await open(); tap('Continue')
    type('Line name', 'Mulch'); enter()
    expect(names()).toEqual([])
    expect(screen.getByTestId('which-item').textContent).toBe('2 items have this name. Pick one from the list.')
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['Mulch$85.00 per yard', 'mulch $140.00 per yard'])
    fireEvent.click(options[1])
    type('Line quantity', '2'); enter()
    const { lineItems } = await save()
    expect(lineItems.map((l) => [l.pricebook_item_id, l.unit_price, l.line_total])).toEqual([['m2', 140, 280]])
  })
  it('one match left: Enter fills it without adding, Tab fills it too, Escape keeps the typed words', async () => {
    await open(); tap('Continue')
    const box = screen.getByLabelText('Line name') as HTMLInputElement
    type('Line name', 'pine'); fireEvent.keyDown(box, { key: 'Enter' })
    expect([box.value, names().length]).toEqual(['Pine straw', 0])
    enter()
    expect(names()).toEqual(['Pine straw'])
    type('Line name', 'pin'); fireEvent.keyDown(box, { key: 'Tab' })
    expect(box.value).toBe('Pine straw')
    type('Line name', 'pin'); fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('pin')
  })
})

describe('a rate or unit typed over a matched item keeps the amount on screen', () => {
  const qty = () => (screen.getByLabelText('Line quantity') as HTMLInputElement).value
  const saved = async () => (await save()).lineItems.map((l) => [l.name, l.pricebook_item_id, l.quantity, l.unit_price, l.line_total])
  it.each(['per_sqft', 'sqft', 'sq ft'])('%s starts at 100 and stays 100 at another rate', async (unit) => {
    data = { ...base, pricebookItems: [item('w1', 'House wash', unit, 0.5), item('p1', 'Pine straw', 'each', 7)] }
    await open(); tap('Continue')
    type('Line name', 'House wash')
    expect(qty()).toBe('100')
    enter()
    type('Line name', 'House wash'); type('Line price', '0.6')
    expect(qty()).toBe('100')
    enter()
    type('Line name', 'House wash'); type('Line unit', 'panels'); enter()
    type('Line name', 'House wash'); type('Line quantity', '250'); type('Line price', '0.6'); enter()
    expect(await saved()).toEqual([['House wash', 'w1', 100, 0.5, 50], ['House wash', null, 100, 0.6, 60], ['House wash', null, 100, 0.5, 50], ['House wash', null, 250, 0.6, 150]])
  })
  it('a tap in the price list starts square feet at 100 too', async () => {
    data = { ...base, pricebookItems: [item('w1', 'House wash', 'sqft', 0.5)] }
    await open(); tap('Continue'); tap(/House wash/)
    expect(await saved()).toEqual([['House wash', 'w1', 100, 0.5, 50]])
  })
  it('an amount only kept goes away when another item is picked; a typed one stays', async () => {
    data = { ...base, pricebookItems: [item('w1', 'House wash', 'per_sqft', 0.5), item('p1', 'Pine straw', 'each', 7)] }
    await open(); tap('Continue')
    const pine = () => { type('Line name', 'pine'); fireEvent.keyDown(screen.getByLabelText('Line name'), { key: 'Enter' }) }
    type('Line name', 'House wash'); type('Line price', '0.6'); pine()
    expect(qty()).toBe('1')
    type('Line quantity', '4'); type('Line price', '8'); pine()
    expect(qty()).toBe('4')
  })
  it('Auto becomes the number the roof gives, the same one the item itself would have had', async () => {
    search = 'opportunity_id=o1&squares=20'
    data = { ...base, pricebookItems: [item('w1', 'House wash', 'sqft', 0.5)] }
    await open(); tap('Continue')
    type('Line name', 'House wash')
    expect([qty(), (screen.getByLabelText('Line quantity') as HTMLInputElement).placeholder]).toEqual(['', 'Auto'])
    enter()
    type('Line name', 'House wash'); type('Line price', '0.6')
    expect(qty()).toBe('2000')
    enter()
    expect(await saved()).toEqual([['House wash', 'w1', 2000, 0.5, 1000], ['House wash', null, 2000, 0.6, 1200]])
  })
})

describe('leaving with unsaved lines', () => {
  const leaving = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }
  it('any quote: asks once a line changed, on reload and on a link; not when it is put back, and never after a save', async () => {
    search = 'proposal_id=p1'
    data = existing([row('a', 'Mulch')])
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(false)
    render(<Builder />)
    await screen.findByTestId('builder-total')
    tap(/^Step 2, Items/)
    expect(leaving()).toBe(false)
    fireEvent.click(screen.getByLabelText('Optional'))
    expect(leaving()).toBe(true)
    fireEvent.click(screen.getByTestId('back-link'))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(router.back).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Optional'))
    expect(leaving()).toBe(false)
    fireEvent.change(screen.getAllByLabelText('Rate of Mulch')[0], { target: { value: '120' } })
    expect(leaving()).toBe(true)
    await save()
    await waitFor(() => expect(router.replace).toHaveBeenCalled())
    expect(leaving()).toBe(false)
  })
  it('a page that only filled itself in has nothing unsaved', async () => {
    simple = false
    data = { ...base, measurement: { id: 'm1', total_squares: 20, ridges_lf: 40, hips_lf: 20, status: 'completed' }, roofingTypes: [{ id: 't1', name: 'Architectural', price_per_square: 400, is_default: true, color: '#111' }] }
    await open()
    expect(leaving()).toBe(false)
  })
})

it('a typed line keeps its rate box; a price-list line has none, and the saved phone is the typed one', async () => {
  data = { ...base, opportunity: { ...base.opportunity, contact_phone: '7045550101' } }
  await open()
  expect(screen.getByDisplayValue('(704) 555-0101')).toBeInTheDocument()
  fireEvent.submit(screen.getByDisplayValue('Pat Lee').closest('form')!) // Enter
  type('Line name', 'Clean-up'); type('Line price', '50'); enter()
  type('Line name', 'Mulch install'); enter()
  fireEvent.change(screen.getAllByLabelText('Rate of Clean-up')[0], { target: { value: '62.5' } })
  expect(screen.queryByLabelText('Rate of Mulch install')).toBeNull()
  const { lineItems, proposal } = await save()
  expect(lineItems.map((l) => l.line_total)).toEqual([62.5, 85])
  expect(proposal.customer_phone).toBe('7045550101')
})

describe('the preview follows the company’s own rules', () => {
  const lines = [row('a', 'Mulch'), row('o', 'Lighting', { unit_price: 500, line_total: 500, is_optional: true, optional_default_on: false })]
  const side = () => within(screen.getByRole('complementary', { name: 'Customer preview' }))
  it.each([[false, 'Optional extrasLighting', false], [true, '$500.00', true]])('line prices shown to customers: %s', async (showLinePrices, text, subtotal) => {
    wide = true; search = 'proposal_id=p1'
    data = { ...existing(lines), showLinePrices }
    render(<Builder />)
    await screen.findByTestId('builder-total')
    const extras = side().getByRole('region', { name: 'Optional extras' })
    expect(extras.textContent!.replace('Staff: not in total', '')).toContain(text)
    expect(extras.textContent).toContain('Staff: not in total')
    expect(!!side().queryByText('Subtotal')).toBe(subtotal)
    expect(!!side().queryByText('$100.00', { selector: 'li span' })).toBe(showLinePrices)
  })
  it('a description sits under its line, and a quantity only when it is not one, as on their online page', async () => {
    wide = true; search = 'proposal_id=p1'
    data = existing([row('a', 'Mulch', { description: 'Double-ground' }), row('b', 'Sod', { unit: 'pallet', quantity: 3 })])
    render(<Builder />)
    await screen.findByTestId('builder-total')
    expect(within(side().getByRole('region', { name: 'Included' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['MulchDouble-ground', 'Sod3 pallets'])
  })
  it('roofing without online approval: one total, no list, and the note is the staff’s, outside the card', async () => {
    wide = true; simple = false; search = 'proposal_id=p1'
    data = existing([row('a', 'Shingles', { show_to_customer: false })], { tax_rate: 7 })
    render(<Builder />)
    await screen.findByRole('heading', { name: 'Project Items' })
    expect(side().getByText(/They see one total/)).toBeInTheDocument()
    const card = screen.getByTestId('quote-preview').textContent!
    expect(card).not.toMatch(/Shingles|Subtotal|will only see/)
    expect(card).toContain('Total')
  })
})

describe('a price in a box', () => {
  it('reads as money, a real zero included, and a finer rate is never rounded away', () => {
    expect([priceText(0), priceText(85), priceText(0.125)]).toEqual(['0.00', '85.00', '0.125'])
  })
})
