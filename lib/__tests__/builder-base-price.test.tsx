/** The quote builder's base price and typed quantities, run on the real screen: what each kind of company ends up saving. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let search = ''
let features: Record<string, unknown> = {}
let profileId = 'roofing'
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const { resolveOrgProfile } = jest.requireActual('@/lib/org-profile')
  const seen: Record<string, unknown> = {}
  return {
    useOrgFeatures: () => features,
    useOrgProfile: () => (seen[profileId] ??= resolveOrgProfile(profileId === 'roofing' ? {} : { profile: { id: profileId } })),
    useOrgBrandNames: () => ({ original: false }),
    useOrgTimeZone: () => 'America/New_York',
    useRoofingWord: () => (a: string) => a,
  }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'
import { ConfirmHost } from '@/components/ui/confirm-dialog'
import { resolveContractTotalSquares } from '@/lib/sold-roof-squares'

type Line = { name: string; quantity: number; unit: string; unit_price: number; line_total: number }
const ARCH = { id: 't1', name: 'Architectural', price_per_square: 400, is_default: true, color: '#111111' }
const METAL = { id: 't2', name: 'Metal', price_per_square: 900, is_default: false, color: '#222222' }
const item = (id: string, name: string, category: string, unit: string, unit_price: number, more = {}) => ({ id, name, category, unit, unit_price, is_adder: false, visibility: 'all', ...more })
const SHINGLES = item('i1', 'Architectural Shingles', 'Shingles', 'square', 350)
const LABOR = item('i2', 'Shingle Labor', 'Labor', 'square', 90)
const BOTH = item('i3', 'Roofing Installation', 'Roofing', 'square', 500)
const GUTTER = item('g1', 'Seamless Gutters', 'Gutters', 'lf', 10, { is_adder: true, adder_category: 'Gutters' })
const VENT = item('v1', 'Box Vent', 'Ventilation', 'each', 50, { is_adder: true, adder_category: 'Ventilation' })
const MEASURED = { id: 'm1', total_squares: 20, suggested_waste_percent: 10, status: 'completed' }
const base = {
  role: 'admin', roofingTypes: [] as unknown[], pricebookItems: [] as unknown[], adders: [] as unknown[], priceLists: [], templates: [], financingPrograms: [],
  salesTax: { enabled: false, rates: [], defaultRateIds: [] },
  opportunity: { id: 'o1', contact_name: 'Pat Lee', contact_email: 'pat@example.com', contact_phone: '704-555-0100', address_text: '1 Main St' },
}
let data: Record<string, unknown> = base
let uuid = 0
if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => `id-${++uuid}`, configurable: true }) // jsdom has none
let saves: Array<{ method: string; lineItems: Line[]; proposal: Record<string, unknown> }> = []

beforeEach(() => {
  search = 'opportunity_id=o1'
  features = { squaresPricing: true, quoteApproval: true, servicePlans: false }
  profileId = 'roofing'
  saves = []
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PUT') {
      if (String(url).endsWith('/api/proposals/builder')) saves.push({ method: init.method, ...JSON.parse(String(init.body)) })
      return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p9' } }) }
    }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const open = async (d: Record<string, unknown>) => {
  data = { ...base, ...d }
  render(<Builder />)
  if (d.existingProposal) await screen.findByRole('heading', { name: 'Project Items' })
  else await screen.findByDisplayValue('Pat Lee')
}
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
/** The step's own Back (a quote with no deal also has a page Back above it). */
const back = () => fireEvent.click(screen.getAllByRole('button', { name: /^←?Back$/ }).pop()!)
const go = () => tap(/^Continue/)
const chipNamed = (label: string) => fireEvent.click(screen.getByText(label, { selector: 'button span' }))
const saveDraft = async (): Promise<Line[]> => {
  tap(/^Save (proposal|quote|bid)$/)
  await waitFor(() => expect(saves).toHaveLength(1))
  return saves[0].lineItems
}
/** Step 1 → Review by the Continue buttons only. */
const walk = async () => {
  go()
  while (!screen.queryByRole('button', { name: /^Review / })) go()
  tap(/^Review /)
  return saveDraft()
}
const names = (l: Line[]) => l.map((x) => x.name)

describe('roofing company with roofing types: the chosen type is the one base price', () => {
  it.each([
    ['separate material and labor items', [SHINGLES, LABOR]],
    ['one item that matches both searches', [BOTH]],
    ['an empty price book', []],
  ])('preselected type + Continue, %s: exactly one line, waste included', async (_n, pricebookItems) => {
    await open({ roofingTypes: [ARCH, METAL], pricebookItems, measurement: MEASURED })
    const lines = await walk()
    expect(names(lines)).toEqual(['Architectural Installation'])
    expect(lines[0].quantity).toBeCloseTo(22)
    expect(lines[0].line_total).toBeCloseTo(8800)
  })

  it('squares only in the link: the same one line', async () => {
    search = 'opportunity_id=o1&squares=20'
    await open({ roofingTypes: [ARCH], pricebookItems: [SHINGLES, LABOR] })
    const lines = await walk()
    expect(names(lines)).toEqual(['Architectural Installation'])
    expect(lines[0].quantity).toBeCloseTo(22)
  })

  it('double taps, changing the type, Back and a new waste never duplicate it', async () => {
    await open({ roofingTypes: [ARCH, METAL], pricebookItems: [SHINGLES, LABOR], measurement: MEASURED })
    go(); go()
    const cont = screen.getByRole('button', { name: /^Continue/ })
    act(() => { cont.click(); cont.click() }) // both taps land before the screen changes
    back()
    const metal = screen.getByRole('button', { name: /Metal/ })
    fireEvent.click(metal); fireEvent.click(metal)
    back()
    fireEvent.change(screen.getByDisplayValue('10'), { target: { value: '15' } })
    go(); go(); go()
    tap(/^Review /)
    const lines = await saveDraft()
    expect(names(lines)).toEqual(['Metal Installation'])
    expect(lines[0].quantity).toBeCloseTo(23)
    expect(lines[0].line_total).toBeCloseTo(20700)
  })

  it('the step bar cannot skip the base price', async () => {
    await open({ roofingTypes: [ARCH], measurement: MEASURED })
    chipNamed('Review')
    expect(screen.getByRole('heading', { name: 'Select Roofing Type' })).toBeInTheDocument()
    chipNamed('Review')
    expect(names(await saveDraft())).toEqual(['Architectural Installation'])
  })
})

describe('a base price deleted by hand', () => {
  it('stays deleted through Back, Continue and the step bar; the item put in its place is the only price', async () => {
    await open({ roofingTypes: [ARCH, METAL], pricebookItems: [item('c1', 'Custom roof', 'General', 'package', 12000)], measurement: MEASURED })
    go(); go(); go()
    tap('Remove Architectural Installation')
    tap('+ Add Item')
    fireEvent.click(screen.getByText('Custom roof'))
    fireEvent.change(within(screen.getByRole('dialog', { name: 'Quantity' })).getByDisplayValue('1'), { target: { value: '1' } })
    fireEvent.click(screen.getAllByRole('button', { name: /^Add / }).pop()!)
    back(); go(); back()
    chipNamed('Customer Info')
    chipNamed('Review')
    const lines = await saveDraft()
    expect(lines.map((l) => [l.name, l.line_total])).toEqual([['Custom roof', 12000]])
  })
  it('tapping a type puts it back, once', async () => {
    await open({ roofingTypes: [ARCH, METAL], measurement: MEASURED })
    go(); go(); go()
    tap('Remove Architectural Installation')
    back()
    tap(/^Metal/)
    go(); go()
    tap(/^Review /)
    expect(names(await saveDraft())).toEqual(['Metal Installation'])
  })
})

describe('gutter-only and no-squares quotes', () => {
  const addGutters = (qty: string) => {
    fireEvent.click(screen.getByText('Seamless Gutters'))
    fireEvent.change(within(screen.getByRole('dialog', { name: 'Quantity' })).getByDisplayValue('1'), { target: { value: qty } })
    fireEvent.blur(screen.getByDisplayValue(qty))
    tap(/^Add to/)
  }
  it('no squares: only the gutter line, 12.4 lf kept', async () => {
    await open({ roofingTypes: [ARCH], adders: [GUTTER] })
    go(); go(); go(); go()
    addGutters('12.4')
    tap(/^Review /)
    const lines = await saveDraft()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ name: 'Seamless Gutters', quantity: 12.4, line_total: 124 })
  })
  it('a measured deal: "No roof on this quote" saves only the gutter line, and a type brings the base back', async () => {
    await open({ roofingTypes: [ARCH], adders: [GUTTER], measurement: { ...MEASURED, ridges_lf: 40, hips_lf: 20 } })
    go(); go(); go()
    back()
    tap(/^No roof on this quote/)
    go(); go()
    addGutters('170')
    tap(/^Review /)
    chipNamed('Roofing Type')
    tap(/^Architectural/)
    tap(/^No roof on this quote/)
    chipNamed('Review')
    expect(names(await saveDraft())).toEqual(['Seamless Gutters'])
  })
  it('tapping a type after "No roof" restores the base and the cap lines once', async () => {
    await open({ roofingTypes: [ARCH], measurement: { ...MEASURED, ridges_lf: 40 } })
    go(); go()
    tap(/^No roof on this quote/)
    tap(/^Architectural/)
    go(); go()
    tap(/^Review /)
    expect(names(await saveDraft()).sort()).toEqual(['Architectural Installation', 'Ridge Cap Shingles'])
  })
})

describe('"No roof on this quote" is remembered', () => {
  const ROOF = { ...MEASURED, ridges_lf: 40, hips_lf: 20 }
  const noSquares = { measured_squares: null, sold_squares: null, sold_waste_percent: null, recommended_order_squares: null }
  const GUTTER_LINE = { id: 'l1', category: 'Gutters', name: 'Seamless Gutters', unit: 'lf', quantity: 170, unit_price: 10, line_total: 1700, is_adder: true }
  const reopen = (proposal: Record<string, unknown>, lineItems: unknown[] = [GUTTER_LINE]) => {
    search = 'proposal_id=p1'
    return open({
      opportunity: null, roofingTypes: [ARCH, METAL], adders: [GUTTER], measurement: ROOF,
      existingProposal: { proposal: { id: 'p1', status: 'draft', title: 'Proposal', customer_name: 'Pat Lee', customer_email: 'pat@example.com', customer_phone: '704-555-0100', customer_address: '1 Main St', total: 1700, ...proposal }, lineItems },
    })
  }
  it('saves no squares (so the contract prefills none) and no roofing title', async () => {
    await open({ roofingTypes: [ARCH], adders: [GUTTER], measurement: ROOF })
    go(); go()
    tap(/^No roof on this quote/)
    go(); go()
    tap(/^Review /)
    render(<ConfirmHost />)
    void saveDraft().catch(() => undefined)
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save proposal' })) // nothing on it yet: $0 asks
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].proposal).toMatchObject({ ...noSquares, title: 'Proposal' })
    expect(resolveContractTotalSquares(saves[0].proposal, saves[0].lineItems)).toBeNull()
  })
  it('a type tapped afterwards saves the squares and the roofing title again', async () => {
    await open({ roofingTypes: [ARCH], measurement: ROOF })
    go(); go()
    tap(/^No roof on this quote/)
    tap(/^Architectural/)
    go(); go()
    tap(/^Review /)
    await saveDraft()
    expect(saves[0].proposal).toMatchObject({ measured_squares: 20, sold_squares: 22, title: 'Roofing Proposal' })
  })
  it('reopened: still chosen, and saving again adds no cap lines and no squares', async () => {
    await reopen(noSquares)
    back()
    expect(screen.getByRole('button', { name: /^No roof on this quote/ })).toHaveAttribute('aria-pressed', 'true')
    go(); go()
    tap(/^Review /)
    expect(names(await saveDraft())).toEqual(['Seamless Gutters'])
    expect(saves[0].proposal).toMatchObject({ ...noSquares, title: 'Proposal' })
  })
  it('reopened and changed to a roof: the type is priced with the normal waste', async () => {
    await reopen(noSquares)
    back()
    tap(/^Architectural/)
    go(); go()
    tap(/^Review /)
    const lines = await saveDraft()
    expect(lines.find((l) => l.name === 'Architectural Installation')?.quantity).toBeCloseTo(22)
    expect(saves[0].proposal).toMatchObject({ measured_squares: 20, sold_squares: 22 })
  })
  it.each([
    ['an older gutter quote that saved squares', { measured_squares: 18.7, sold_squares: 20.57, sold_waste_percent: 10, recommended_order_squares: 21, title: 'Roofing Proposal' }, [GUTTER_LINE]],
  ])('%s keeps its squares and title when reopened and saved', async (_n, saved, lines) => {
    await reopen(saved, lines)
    tap(/^Continue/)
    tap(/^Review /)
    await saveDraft()
    expect(saves[0].proposal).toMatchObject({ measured_squares: 18.7, sold_squares: 20.57, title: 'Roofing Proposal' })
  })
  it('a roof quote saved without squares (sold per square) is not taken for "No roof"', async () => {
    await reopen(noSquares, [{ id: 'l1', category: 'Roofing', name: 'Shingles', unit: 'square', quantity: 22, unit_price: 400, line_total: 8800, is_adder: false }])
    back()
    expect(screen.queryByRole('button', { name: /^No roof/ })).toBeNull()
  })
})

describe('an existing quote keeps its lines', () => {
  const existing = (lineItems: unknown[]) => ({
    opportunity: null, roofingTypes: [ARCH, METAL], pricebookItems: [SHINGLES, LABOR], adders: [GUTTER], measurement: MEASURED,
    existingProposal: { proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'pat@example.com', customer_phone: '704-555-0100', customer_address: '1 Main St', measured_squares: 18.7, sold_squares: 20.57, sold_waste_percent: 10, total: 1700 }, lineItems },
  })
  it.each([
    ['gutters only', [{ id: 'l1', category: 'Gutters', name: 'Seamless Gutters', unit: 'lf', quantity: 170, unit_price: 10, line_total: 1700, is_adder: true }]],
    ['old double lines and a 2.6 each', [
      { id: 'l1', category: 'Shingles', name: 'Architectural Shingles', unit: 'square', quantity: 20, unit_price: 350, line_total: 7000, is_adder: false },
      { id: 'l2', category: 'Other', name: 'Vent', unit: 'each', quantity: 2.6, unit_price: 10, line_total: 26, is_adder: false },
    ]],
  ])('%s: opened, walked back through the roofing type, saved: the same lines', async (_n, lines) => {
    search = 'proposal_id=p1'
    await open(existing(lines))
    back()
    expect(screen.queryByRole('button', { name: /^No roof/ })).toBeNull()
    go(); go()
    tap(/^Review /)
    const saved = await saveDraft()
    expect(saves[0].method).toBe('PUT')
    expect(saved.map((l) => [l.name, l.quantity, l.line_total])).toEqual((lines as Line[]).map((l) => [l.name, l.quantity, l.line_total]))
  })
})

describe('companies without the roofing-type step keep their price-book base, once', () => {
  it('roofing, no types: material + labor stay; an item matching both searches is one line', async () => {
    await open({ pricebookItems: [SHINGLES, LABOR], measurement: MEASURED })
    expect(names(await walk())).toEqual(['Architectural Shingles', 'Shingle Labor'])
  })
  it.each([
    ['the price-book item', BOTH],
    ['the default item made from the company price', item('default-roofing-install', 'Roofing Installation', 'Roofing', 'square', 500, { is_virtual: true })],
  ])('roofing, no types, %s: one line', async (_n, only) => {
    await open({ pricebookItems: [only, item('default-solar-install', 'Solar Installation', 'Solar', 'watt', 3)], measurement: MEASURED })
    const lines = await walk()
    expect(names(lines)).toEqual(['Roofing Installation'])
    expect(lines[0].quantity).toBeCloseTo(22)
  })
  it.each(['lawn_landscape', 'exterior_cleaning', 'home_builder'])('%s with squares and leftover types: its price-book item, once, never a roofing type', async (id) => {
    profileId = id
    features = { ...features, squaresPricing: false }
    await open({ roofingTypes: [ARCH], pricebookItems: [item('s1', 'Sod installation', 'General', 'square', 60)], measurement: MEASURED })
    const lines = await walk()
    expect(names(lines)).toEqual(['Sod installation'])
  })
  it('the company switches arriving after the quote still give a lawn company its base line', async () => {
    const page = { ...base, roofingTypes: [ARCH], pricebookItems: [item('s1', 'Sod installation', 'General', 'square', 60)], measurement: MEASURED }
    data = page
    const view = render(<Builder />)
    await screen.findByDisplayValue('Pat Lee')
    profileId = 'lawn_landscape'
    features = { ...features, squaresPricing: false }
    view.rerender(<Builder />)
    expect(names(await walk())).toEqual(['Sod installation'])
  })
})

describe('saving never sends', () => {
  it('one save button that says what it does, and no status in what it saves', async () => {
    await open({ roofingTypes: [ARCH], measurement: MEASURED })
    go(); go(); go(); go()
    tap(/^Review /)
    expect(screen.queryByRole('button', { name: /Save Draft|^Create / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save proposal' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].proposal).not.toHaveProperty('status')
    expect(saves[0].proposal).not.toHaveProperty('sent_at')
  })
})

describe('typed quantities: adding and editing agree', () => {
  it('12.4 lf and 2.6 each are kept as typed, on add and on edit; two decimals', async () => {
    await open({ roofingTypes: [ARCH], adders: [GUTTER, VENT] })
    go(); go(); go(); go()
    for (const [name, typed] of [['Seamless Gutters', '12.4'], ['Box Vent', '2.6']]) {
      fireEvent.click(screen.getByText(name))
      const box = within(screen.getByRole('dialog', { name: 'Quantity' })).getByDisplayValue('1')
      fireEvent.change(box, { target: { value: typed } })
      fireEvent.blur(box)
      tap(/^Add to/)
    }
    expect(screen.getByDisplayValue('12.4')).toBeInTheDocument()
    const each = screen.getByDisplayValue('2.6')
    fireEvent.change(each, { target: { value: '0.5' } })
    fireEvent.blur(each)
    const lf = screen.getByDisplayValue('12.4')
    fireEvent.change(lf, { target: { value: '15.756' } })
    fireEvent.blur(lf)
    tap(/^Review /)
    expect((await saveDraft()).map((l) => [l.name, l.quantity, l.line_total])).toEqual([['Seamless Gutters', 15.76, 157.6], ['Box Vent', 0.5, 25]])
  })
  it('a pallet count the system works out from sq ft still rounds up', async () => {
    profileId = 'lawn_landscape'
    features = { ...features, squaresPricing: false }
    await open({ pricebookItems: [item('sod', 'Sod', 'General', 'pallet', 200, { coverage_sqft: 475 })] })
    go()
    fireEvent.click(screen.getByText('Sod'))
    tap('Type sq ft')
    fireEvent.change(screen.getByLabelText('Area in sq ft'), { target: { value: '1000' } })
    fireEvent.click(screen.getAllByRole('button', { name: /^Add / }).pop()!)
    tap(/^Review /)
    expect((await saveDraft()).map((l) => l.quantity)).toEqual([3])
  })
})

describe('opened by Measure gutters ("Put on quote")', () => {
  const answer = () => {
    const usual = global.fetch as jest.Mock
    global.fetch = jest.fn(async (url: string, init?: RequestInit) =>
      String(url).includes('/api/gutter-measure/quote') ? { ok: true, status: 200, json: async () => ({ measurement: { feet: 159 }, item: { id: 'g1', name: 'Seamless Gutters' } }) } : usual(url, init)
    ) as never
  }
  const roofing = { roofingTypes: [ARCH], pricebookItems: [SHINGLES, LABOR, GUTTER], adders: [GUTTER], measurement: MEASURED }

  it('gutters only: one gutter line at the measured feet, no roof line and no squares saved', async () => {
    search = 'opportunity_id=o1&gutters=only'
    answer()
    data = { ...base, ...roofing }
    render(<Builder />)
    fireEvent.click(await screen.findByRole('button', { name: /^Review / }))
    const lines = await saveDraft()
    expect(names(lines)).toEqual(['Seamless Gutters'])
    expect(lines[0]).toMatchObject({ quantity: 159, line_total: 1590 })
    expect(saves[0].proposal).toMatchObject({ measured_squares: null, sold_squares: null, title: 'Gutters' })
  })

  it('with the roof: the roof line as usual and the gutter line beside it', async () => {
    search = 'opportunity_id=o1&gutters=roof'
    answer()
    await open(roofing)
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/api/gutter-measure/quote'), expect.anything()))
    await act(async () => {})
    const lines = await walk()
    expect(names(lines).sort()).toEqual(['Architectural Installation', 'Seamless Gutters'])
    expect(lines.find((l) => l.name === 'Seamless Gutters')!.quantity).toBe(159)
  })
})
