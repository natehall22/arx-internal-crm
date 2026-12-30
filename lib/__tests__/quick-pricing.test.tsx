import { act, fireEvent, render, screen } from '@testing-library/react'

import QuickPricing, { type CalcItem } from '@/components/proposals/QuickPricing'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'
import { dialStops } from '@/components/ui/goal-ring'
import { linesBelowBook } from '@/lib/quote-margin'

const ITEMS: CalcItem[] = [
  { id: 'pkg', name: 'D.R. Horton · Express plant package', unit: 'package', unit_price: 375, category: 'addons', adder_category: 'Plants', cost_price: 101.2 },
  { id: 'p3', name: '3-gallon plants', unit: 'each', unit_price: 33.5, category: 'addons', adder_category: 'Plants', cost_price: 9.1 },
  { id: 'sod', name: 'Sod', unit: 'pallet', unit_price: 210, category: 'addons', adder_category: 'Sod', cost_price: 125, coverage_sqft: 475 },
  { id: 'pad', name: 'Pad (includes lot scrape)', unit: 'lot', unit_price: 650, category: 'addons', adder_category: 'Site work' },
]
const LINES = [{ id: 'l1', pricebook_item_id: 'pkg', quantity: 1 }]
const id = (s: string) => s

describe('quick pricing (staff Items step)', () => {
  it('with cost access: the "Our cost each" column, and NO margin reading of its own (the margin bar is the one reading)', () => {
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getAllByText('Our cost each').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('calc-cost')).toBeNull()
    expect(screen.queryByTestId('calc-profit')).toBeNull()
    expect(screen.queryByTestId('calc-margin')).toBeNull()
    expect(screen.queryByTestId('calc-break-even')).toBeNull()
  })

  it('an item with no cost is read-only text "No cost set" (never an input); the price-book link shows only for people who may edit the price book', () => {
    const noCost = [{ id: 'x', name: 'Mulch', unit: 'yard', unit_price: 50, category: 'addons', adder_category: 'Mulch' }]
    const { rerender } = render(<QuickPricing items={noCost} lines={[]} categoryLabel={id} saleCents={0} showCosts problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.queryByText(/Enter cost/)).toBeNull()
    expect(screen.getAllByText(/No cost set/).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('set-cost-link')).toBeNull()
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1) // the quantity box only
    rerender(<QuickPricing items={noCost} lines={[]} categoryLabel={id} saleCents={0} showCosts canEditPricebook problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getByTestId('set-cost-link').getAttribute('href')).toBe('/admin/pricing?tab=price-book')
  })

  it('without cost access: the Quote tile only, no cost column, no break-even (field roles and sales reps)', () => {
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts={false} problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getByTestId('calc-quote').textContent).toBe('$375.00')
    expect(screen.queryByText(/Our cost/)).toBeNull()
    expect(screen.queryByText(/No cost set/)).toBeNull()
    expect(screen.queryByTestId('set-cost-link')).toBeNull()
    expect(screen.queryByText('$101.20')).toBeNull()
  })

  it('service chips: a service with lines stays on; adding one opens its rows; a package is one tap', () => {
    const set = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts={false} problems={[]} onSetQty={set} onChooseSize={() => undefined} />)
    const plants = screen.getByRole('button', { name: /✓ Plants/ })
    expect(plants).toHaveAttribute('aria-pressed', 'true')
    expect(plants).toBeDisabled()
    expect(screen.queryByTestId('calc-section-Site work')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /\+ Site work/ }))
    expect(screen.getByTestId('calc-section-Site work')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Express plant package/ }))
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: 'pkg' }), 2)
  })

  it('typing a quantity updates the line at once; sod opens the sq ft box', () => {
    const set = jest.fn()
    const choose = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts={false} problems={[]} onSetQty={set} onChooseSize={choose} />)
    fireEvent.change(screen.getByLabelText('3-gallon plants quantity'), { target: { value: '4' } })
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: 'p3' }), 4)
    fireEvent.click(screen.getByRole('button', { name: /\+ Sod/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sq ft or qty' }))
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ id: 'sod' }))
  })

  it('12.4 lf and 2.5 of a counted item are kept as typed', () => {
    const set = jest.fn()
    const items: CalcItem[] = [{ id: 'edge', name: 'Steel edging', unit: 'lf', unit_price: 6, category: 'addons', adder_category: 'Plants' }, ITEMS[1]]
    render(<QuickPricing items={items} lines={[]} categoryLabel={id} saleCents={0} showCosts={false} problems={[]} onSetQty={set} onChooseSize={() => undefined} />)
    fireEvent.change(screen.getByLabelText('Steel edging quantity'), { target: { value: '12.4' } })
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'edge' }), 12.4)
    fireEvent.change(screen.getByLabelText('3-gallon plants quantity'), { target: { value: '2.5' } })
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p3' }), 2.5)
  })

  it('Fix jumps to what is missing; no loose Collapse / Expand links', () => {
    const fix = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts={false} problems={[{ key: 'phone', label: 'Phone number is missing', onFix: fix }]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }))
    expect(fix).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Collapse sections' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand sections' })).toBeNull()
    const toggle = screen.getAllByRole('button', { expanded: true })[0]
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('margin bar', () => {
  it('Quote · Cost · Profit as numbers, Margin as a dial; no state pill, no goal line; tap for break-even and the goal price', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const { container } = render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={12000} targetPercent={30} overheadCents={0} />)
    expect(screen.queryByTestId('margin-state')).toBeNull()
    expect(screen.queryByText(/Target met|Below target/)).toBeNull()
    expect(screen.getByTestId('margin-cost').textContent).toBe('$101.20')
    expect(container.querySelector('.bg-amber-500, .bg-emerald-600, .bg-theme-stripe')).toBeNull()
    const total = screen.getByTestId('bar-dial-total')
    expect(screen.getByTestId('margin-bar-dials').contains(total)).toBe(true)
    expect(total.textContent).toContain('Margin')
    expect(total.querySelector('[data-dial-value]')?.textContent).toBe('16%') // whole % inside the arc
    expect(total.querySelector('.sr-only')?.textContent).toBe('Margin, goal 30%: 15.7%') // exact figure read out
    // 15.7% is far below the 30% goal (under 80% of it): red, not amber.
    expect(total.getAttribute('data-tone')).toBe('danger')
    expect(total.querySelector('[data-dial-needle]')).toBeNull()
    expect(total.querySelector('[data-dial-goal]')).toBeTruthy()
    // Below the goal: the bar names it. No line totals = no section dials.
    expect(screen.getByTestId('margin-warnings').textContent).toBe('Margin 15.7% below 30% goal')
    expect(screen.queryByTestId('bar-dial-plants')).toBeNull()
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Charge $144.58 to reach your 30% goal.')
    expect(screen.queryByTestId('margin-dials')).toBeNull()
  })

  it('each section with a line total gets its own dial, in the Details panel only; overhead moves the totals only', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const lines = [
      { pricebook_item_id: 'pkg', quantity: 1, line_total: 375 },
      { pricebook_item_id: 'sod', quantity: 1, line_total: 210 },
      { pricebook_item_id: 'pad', quantity: 0, line_total: 650 },
    ]
    render(<QuoteMarginPanel lines={lines} itemsById={items} saleCents={58500} targetPercent={30} overheadCents={2500} />)
    expect(screen.queryByTestId('margin-dial-plants')).toBeNull()
    // One line has no cost, so the bar shows no cost or profit; the details say what the known lines and overhead add up to.
    expect(screen.getByTestId('margin-cost').textContent).toBe('—')
    expect(screen.getByTestId('margin-profit').textContent).toBe('—')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    const detail = screen.getByTestId('quote-margin-detail')
    expect(detail.textContent).toContain('price book $226.20 + overhead $25.00')
    expect(detail.contains(screen.getByTestId('margin-dial-plants'))).toBe(true)
    expect(screen.getByTestId('margin-dial-sod')).toBeTruthy()
    expect(screen.queryByTestId('margin-dial-site-work')).toBeNull()
    expect(detail.textContent).toContain('Each dial is that section’s lines')
    // The screen reader hears the section and goal once, then the visible figure once (the drawing is hidden).
    const plants = screen.getByTestId('margin-dial-plants')
    expect(plants.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(plants.querySelector('.sr-only')?.textContent).toBe('Plants margin, goal 30%: 73.0%')
  })

  it('blank cost is not zero: a section with no cost reads "No cost" on a gray dial with no needle; a mixed one says so in gray', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const lines = [
      { pricebook_item_id: 'pad', quantity: 1, line_total: 650 },
      { pricebook_item_id: 'pkg', quantity: 1, line_total: 375 },
      { quantity: 1, line_total: 40, category: 'Plants' },
    ]
    render(<QuoteMarginPanel lines={lines} itemsById={items} saleCents={106500} targetPercent={30} overheadCents={0} />)
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    const site = screen.getByTestId('margin-dial-site-work')
    expect(site.textContent).toContain('No cost')
    expect(site.textContent).not.toMatch(/100\.0%/)
    expect(site.getAttribute('data-tone')).toBe('neutral')
    expect(site.querySelector('[data-dial-needle]')).toBeNull()
    expect(site.querySelector('[data-dial-fill]')).toBeNull()
    const plants = screen.getByTestId('margin-dial-plants')
    expect(plants.getAttribute('data-tone')).toBe('neutral')
    expect(plants.textContent).toContain('Some lines have no cost')
    expect(plants.textContent).toMatch(/%/)
  })

  it('a 0% goal never says "your 0% goal"', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pkg', quantity: 1, line_total: 375 }]} itemsById={items} saleCents={37500} targetPercent={0} overheadCents={0} />)
    expect(screen.queryByTestId('margin-warnings')).toBeNull()
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    const detail = screen.getByTestId('quote-margin-detail').textContent ?? ''
    expect(detail).not.toMatch(/0% goal|\(0%\)/)
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Break-even price: $101.20.')
    expect(screen.getByTestId('margin-dial-plants').querySelector('.sr-only')?.textContent).toBe('Plants margin: 73.0%')
  })

  it('the company look: Plain by default (the bar as before), the theme classes only when a look is picked', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const { rerender } = render(<QuoteMarginPanel lines={LINES} itemsById={items} saleCents={37500} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('page-bottom-bar').className).not.toMatch(/theme/)
    rerender(<QuoteMarginPanel lines={LINES} itemsById={items} saleCents={37500} targetPercent={30} overheadCents={0} tone="themed" />)
    expect(screen.getByTestId('page-bottom-bar').className).toMatch(/bg-theme-bar/)
  })
})

describe('margin bar dials', () => {
  const items = new Map(ITEMS.map((i) => [i.id, i]))
  const lines = [
    { pricebook_item_id: 'pkg', quantity: 1, line_total: 375 },
    { pricebook_item_id: 'sod', quantity: 1, line_total: 210 },
    { pricebook_item_id: 'pad', quantity: 1, line_total: 650 },
  ]
  const fillStops = (el: HTMLElement) => {
    const grad = el.querySelector('linearGradient[data-dial-gradient]')
    return { kind: grad?.getAttribute('data-dial-gradient'), stops: Array.from(grad?.querySelectorAll('stop') ?? []).map((s) => s.getAttribute('style') ?? '') }
  }

  it('2+ sections: one dial each (name, %, $) in a swipe strip outside the toggle; no-cost section gray; below-goal sections named', () => {
    render(<QuoteMarginPanel lines={lines} itemsById={items} saleCents={123500} targetPercent={50} overheadCents={0} />)
    const strip = screen.getByTestId('margin-bar-dials')
    expect(strip.className).toMatch(/overflow-x-auto/)
    expect(strip.className).toMatch(/snap-x/)
    expect(screen.getByTestId('quote-margin-bar').contains(strip)).toBe(false)
    fireEvent.click(strip)
    fireEvent.scroll(strip)
    expect(screen.queryByTestId('quote-margin-detail')).toBeNull()
    for (const key of ['plants', 'sod', 'site-work']) expect(strip.contains(screen.getByTestId(`bar-dial-${key}`))).toBe(true)
    // The Margin dial leads the same strip.
    expect(strip.firstElementChild?.contains(screen.getByTestId('bar-dial-total'))).toBe(true)
    const plants = screen.getByTestId('bar-dial-plants')
    expect(plants.textContent).toContain('Plants')
    expect(plants.textContent).toContain('73.0%')
    expect(plants.textContent).toContain('$375.00')
    expect(plants.getAttribute('data-tone')).toBe('good')
    expect(screen.getByTestId('bar-dial-sod').getAttribute('data-tone')).toBe('amber')
    const site = screen.getByTestId('bar-dial-site-work')
    expect(site.textContent).toContain('No cost')
    expect(site.getAttribute('data-tone')).toBe('neutral')
    expect(site.querySelector('[data-dial-needle]')).toBeNull()
    expect(fillStops(site).kind).toBe('neutral')
    // One line: why Margin shows "—", and only the below-goal section (the no-cost one is not a "below goal" claim).
    expect(screen.getByTestId('margin-warnings').textContent).toBe('Some lines have no cost · Sod 40.5% below 50% goal')
    // Total (the Margin dial) is gray with "—": Site work has no cost, so the % would be too high.
    const total = screen.getByTestId('bar-dial-total')
    expect(total.getAttribute('data-tone')).toBe('neutral')
    expect(total.querySelector('[data-dial-value]')?.textContent).toBe('—')
    expect(total.textContent).toContain('Overall margin')
  })

  it('one section: no section dial (the Margin dial is the reading); every section at goal: no warning at all', () => {
    render(<QuoteMarginPanel lines={lines.slice(0, 1)} itemsById={items} saleCents={37500} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-bar-dials').children).toHaveLength(1)
    expect(screen.queryByTestId('bar-dial-plants')).toBeNull()
    expect(screen.getByTestId('bar-dial-total').textContent).toContain('73.0%')
    expect(screen.queryByTestId('margin-warnings')).toBeNull()
  })

  it('price-book prices unchanged: no warning; a line priced below its book price: "N lines priced below book"', () => {
    const priced = [
      { pricebook_item_id: 'pkg', quantity: 1, unit_price: 375, line_total: 375 },
      { pricebook_item_id: 'sod', quantity: 1, unit_price: 210, line_total: 210 },
    ]
    const { rerender } = render(<QuoteMarginPanel lines={priced} itemsById={items} saleCents={58500} targetPercent={30} overheadCents={0} />)
    expect(screen.queryByTestId('margin-warnings')).toBeNull()
    expect(linesBelowBook(priced, items)).toBe(0)
    const cut = [{ ...priced[0], unit_price: 300, line_total: 300 }, { ...priced[1], unit_price: 200, line_total: 200 }, { quantity: 1, unit_price: 1, category: 'Plants' }]
    expect(linesBelowBook(cut, items)).toBe(2)
    rerender(<QuoteMarginPanel lines={cut} itemsById={items} saleCents={50100} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-warnings').textContent).toContain('2 lines below book')
    // One summary line in the bar, however many problems: the bar's height stays steady.
    expect(screen.getByTestId('margin-warnings').tagName).toBe('P')
    expect(screen.getByTestId('margin-warnings').className).toMatch(/truncate/)
  })

  it('the arc is a vivid status color on a light track: red below goal, amber near it, the look\'s good color at it; bar and Details match', () => {
    expect(dialStops('danger')).toEqual({ from: '#DC2626', to: '#F97316' })
    expect(dialStops('amber')).toEqual({ from: '#F59E0B', to: '#FBBF24' })
    // jsdom drops var() from inline styles, so read the good stops directly: Plain green, a themed look its gold.
    expect(dialStops('good')).toEqual({ from: 'var(--theme-dial-from, #16a34a)', to: 'var(--theme-dial-to, #22c55e)' })
    render(<QuoteMarginPanel lines={lines.slice(0, 2)} itemsById={items} saleCents={58500} targetPercent={50} overheadCents={0} />)
    expect(fillStops(screen.getByTestId('bar-dial-sod')).stops[0]).toContain('rgb(245, 158, 11)') // amber: 40.5% of a 50% goal
    expect(screen.getByTestId('bar-dial-total').querySelector('[data-dial-track]')?.getAttribute('style')).toMatch(/track-from/)
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(fillStops(screen.getByTestId('margin-dial-plants'))).toEqual(fillStops(screen.getByTestId('bar-dial-plants')))
    expect(fillStops(screen.getByTestId('margin-dial-sod'))).toEqual(fillStops(screen.getByTestId('bar-dial-sod')))
  })

  it('no goal set: no goal tick; the figure is dark text', () => {
    render(<QuoteMarginPanel lines={lines.slice(0, 1)} itemsById={items} saleCents={37500} targetPercent={0} overheadCents={0} />)
    const total = screen.getByTestId('bar-dial-total')
    expect(fillStops(total).kind).toBe('good')
    expect(total.querySelector('[data-dial-goal]')).toBeNull()
    expect(total.querySelector('[data-dial-value]')?.getAttribute('fill')).toBe('#1f1f1d')
    expect(total.className).toContain('text-[#2c2c2a]')
  })

  it('the bar (and so every dial) renders only behind the builder\'s cost gate; nothing else mounts it', () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const page = fs.readFileSync(path.join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).toMatch(/\{quoteMargin && step !== 6 && \([\s\S]{0,200}<QuoteMarginPanel/)
    expect(page.match(/<QuoteMarginPanel/g)).toHaveLength(1)
  })
})

describe('margin bar fit', () => {
  const items = new Map(ITEMS.map((i) => [i.id, i]))
  it('figures are a compact 3-column group (own row on phones, then the dial strip; one row from sm up); the dial keeps its space', () => {
    render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={12345678} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-sale').textContent).toBe('$123,456.78')
    expect(screen.getByTestId('margin-figures').className).toMatch(/grid-cols-3/)
    expect(screen.getByTestId('quote-margin-bar').className).toMatch(/basis-full/)
    expect(screen.getByTestId('quote-margin-bar').className).toMatch(/sm:basis-auto/)
    expect(screen.getByTestId('quote-margin-bar').parentElement?.className).toMatch(/sm:flex-nowrap/)
    expect(screen.getByTestId('bar-dial-total').className).toMatch(/shrink-0/)
    // The chevron is its own 44px tap target that also opens Details.
    fireEvent.click(screen.getByTestId('quote-margin-details'))
    expect(screen.getByTestId('quote-margin-detail')).toBeTruthy()
  })
  it('the page spacer follows the bar\'s measured height (no fixed spacer in the builder)', () => {
    let cb: ResizeObserverCallback | null = null
    const RO = global.ResizeObserver
    global.ResizeObserver = class { constructor(c: ResizeObserverCallback) { cb = c } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    try {
      render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={37500} targetPercent={30} overheadCents={0} />)
      const bar = screen.getByTestId('quote-margin-bar').parentElement?.parentElement as HTMLElement
      bar.getBoundingClientRect = () => ({ height: 200 } as DOMRect)
      act(() => { cb?.([], {} as ResizeObserver) })
      expect(screen.getByTestId('margin-bar-spacer').style.height).toBe('224px')
    } finally {
      global.ResizeObserver = RO
    }
    const page = require('fs').readFileSync(require('path').join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8') as string
    expect(page).not.toMatch(/className="h-(36|56)"/)
  })
})

describe('quick pricing tone', () => {
  it('plain chips and section cards unless the company picked a look', () => {
    const { rerender } = render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getByTestId('calc-section-Plants').className).not.toMatch(/theme/)
    rerender(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} tone="themed" />)
    expect(screen.getByTestId('calc-section-Plants').className).toMatch(/bg-theme-card/)
  })
})

describe('one margin reading per screen', () => {
  const read = (p: string) => require('fs').readFileSync(require('path').join(process.cwd(), p), 'utf8') as string
  it('the builder feeds the bar the same counted lines as its totals; quick pricing gets no margin inputs', () => {
    const page = read('app/proposals/builder/page.tsx')
    expect(page).toMatch(/const counted = countedLineItems/)
    expect(page).toMatch(/lines=\{countedLineItems\}/)
    expect(page).not.toMatch(/margin=\{quoteMargin\}/)
    expect(read('components/proposals/QuickPricing.tsx')).not.toMatch(/computeQuoteMargin|linesCostCents/)
  })
  it('an unticked optional $500-cost line and an overhead what-if move the bar only, and the bar counts only counted lines', () => {
    const items = new Map([['opt', { id: 'opt', cost_price: 500 }], ['pkg', { id: 'pkg', cost_price: 101.2 }]])
    const all = [{ pricebook_item_id: 'pkg', quantity: 1 }, { pricebook_item_id: 'opt', quantity: 1, is_optional: true, optional_default_on: false }]
    const counted = all.filter((l) => !l.is_optional || l.optional_default_on)
    render(<QuoteMarginPanel lines={counted} itemsById={items} saleCents={37500} targetPercent={30} overheadCents={2500} />)
    expect(screen.getByTestId('margin-cost').textContent).toBe('$126.20')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    fireEvent.change(screen.getByLabelText('Overhead for this quote'), { target: { value: '50' } })
    expect(screen.getByTestId('margin-cost').textContent).toBe('$151.20')
  })
})
