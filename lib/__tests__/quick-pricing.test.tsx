import { fireEvent, render, screen } from '@testing-library/react'

import QuickPricing, { type CalcItem } from '@/components/proposals/QuickPricing'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'
import { dialStops } from '@/components/ui/goal-ring'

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
    expect(screen.getByTestId('set-cost-link').getAttribute('href')).toBe('/admin/proposals')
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
  it('Quote · Cost · Profit · Margin, the state and the Total dial (no goal line); tap for break-even and the goal price', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const { container } = render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pad', quantity: 0 }, { pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={12000} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-state').textContent).toBe('Below target')
    expect(screen.getByTestId('margin-cost').textContent).toBe('$101.20')
    // The green/amber goal line is gone: the bar's reading is the Total dial (gray here: a counted line has no cost).
    expect(container.querySelector('.bg-amber-500, .bg-emerald-600')).toBeNull()
    expect(screen.getByTestId('bar-dial-total').getAttribute('data-tone')).toBe('neutral')
    expect(screen.queryByTestId('margin-bar-sections')).toBeNull()
    expect(screen.queryByTestId('margin-dials')).toBeNull()
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Charge $144.58 to reach your 30% goal.')
    expect(screen.getByTestId('margin-uncosted').textContent).toContain('1 line has')
    // No line totals on the lines: no section dials in the panel either.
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
    expect(screen.getByTestId('margin-cost').textContent).toBe('$251.20')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    const detail = screen.getByTestId('quote-margin-detail')
    expect(detail.contains(screen.getByTestId('margin-dial-plants'))).toBe(true)
    expect(screen.getByTestId('margin-dial-sod')).toBeTruthy()
    expect(screen.queryByTestId('margin-dial-site-work')).toBeNull()
    expect(detail.textContent).toContain('Each dial is that section’s lines')
    // The screen reader hears the section and goal once, then the visible figure once (the drawing is hidden).
    const plants = screen.getByTestId('margin-dial-plants')
    expect(plants.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(plants.querySelector('.sr-only')?.textContent).toBe('Plants margin, goal 30%: ')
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
    expect(screen.getByTestId('margin-state').textContent).toBe('Covers cost')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    const detail = screen.getByTestId('quote-margin-detail').textContent ?? ''
    expect(detail).not.toMatch(/0% goal|\(0%\)/)
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Break-even price: $101.20.')
    expect(screen.getByTestId('margin-dial-plants').querySelector('.sr-only')?.textContent).toBe('Plants margin: ')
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

  it('one compact dial per section plus Total in the bar; a section with no cost is a gray "No cost" dial with no needle', () => {
    render(<QuoteMarginPanel lines={lines} itemsById={items} saleCents={123500} targetPercent={50} overheadCents={0} />)
    const strip = screen.getByTestId('margin-bar-dials')
    // The strip sits outside the toggle: touching or swiping it never opens Details; the Details button does.
    expect(screen.getByTestId('quote-margin-bar').contains(strip)).toBe(false)
    fireEvent.click(strip)
    fireEvent.scroll(strip)
    expect(screen.queryByTestId('quote-margin-detail')).toBeNull()
    fireEvent.click(screen.getByTestId('quote-margin-details'))
    expect(screen.getByTestId('quote-margin-detail')).toBeTruthy()
    fireEvent.click(screen.getByTestId('quote-margin-details'))
    for (const key of ['total', 'plants', 'sod', 'site-work']) expect(strip.contains(screen.getByTestId(`bar-dial-${key}`))).toBe(true)
    expect(screen.getByTestId('bar-dial-plants').getAttribute('data-size')).toBe('sm')
    expect(screen.getByTestId('bar-dial-plants').textContent).toContain('73.0%')
    expect(screen.getByTestId('bar-dial-plants').getAttribute('data-tone')).toBe('good')
    expect(screen.getByTestId('bar-dial-sod').getAttribute('data-tone')).toBe('amber')
    const site = screen.getByTestId('bar-dial-site-work')
    expect(site.textContent).toContain('No cost')
    expect(site.getAttribute('data-tone')).toBe('neutral')
    expect(site.querySelector('[data-dial-needle]')).toBeNull()
    expect(fillStops(site).kind).toBe('tone')
    // Total is gray too: Site work has no cost, so the overall margin is a guess; it says so and hides the too-high %.
    const total = screen.getByTestId('bar-dial-total')
    expect(total.getAttribute('data-tone')).toBe('neutral')
    expect(total.querySelector('[data-dial-note]')?.textContent).toContain('Some lines have no cost')
    expect(total.textContent).not.toMatch(/%$/)
    expect(total.textContent).not.toContain(screen.getByTestId('margin-percent').textContent ?? 'x')
    // Phones: section dials are hidden below sm and "3 sections" stands in for "Details".
    expect(screen.getByTestId('bar-dial-plants').parentElement?.className).toMatch(/(^|\s)hidden(\s|$)/)
    expect(screen.getByTestId('margin-bar-sections').textContent).toBe('3 sections')
    expect(screen.getByTestId('margin-bar-sections').className).toMatch(/sm:hidden/)
  })

  it('the arc is a red → amber → good gradient placed on the goal, in the bar and the Details panel alike', () => {
    const costed = lines.slice(0, 2)
    render(<QuoteMarginPanel lines={costed} itemsById={items} saleCents={58500} targetPercent={50} overheadCents={0} />)
    const total = fillStops(screen.getByTestId('bar-dial-total'))
    expect(total.kind).toBe('spectrum')
    expect(total.stops).toHaveLength(4)
    expect(total.stops[0]).toContain('rgb(180, 35, 24)') // red #B42318
    expect(total.stops[1]).toContain('rgb(209, 138, 31)') // amber #D18A1F
    // The goal end is the look's good color (Plain green, themed gold); jsdom drops var() from style, so read the stops directly.
    expect(dialStops('amber', 0.5).fill.map((st) => st.color)).toEqual(['#B42318', '#D18A1F', 'var(--theme-dial-mid, #059669)', 'var(--theme-dial-to, #34d399)'])
    expect(dialStops('neutral', 0.5).spectrum).toBe(false)
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(fillStops(screen.getByTestId('margin-dial-plants'))).toEqual(fillStops(screen.getByTestId('bar-dial-plants')))
    expect(fillStops(screen.getByTestId('margin-dial-plants')).kind).toBe('spectrum')
    // The goal stop sits where 50% lands on the half circle, amber where 25% does: (1 - cos(0.25 pi)) / 2 = 14.6%.
    const offsets = Array.from(screen.getByTestId('margin-dial-sod').querySelectorAll('linearGradient[data-dial-gradient] stop')).map((s) => s.getAttribute('offset'))
    expect(offsets).toEqual(['0.0%', '14.6%', '50.0%', '100.0%'])
  })

  it('no goal set: the tone’s own gradient (no fake goal stop); the caption is dark text', () => {
    render(<QuoteMarginPanel lines={lines.slice(0, 1)} itemsById={items} saleCents={37500} targetPercent={0} overheadCents={0} />)
    const total = screen.getByTestId('bar-dial-total')
    expect(fillStops(total).kind).toBe('tone')
    // Total caption is the same counted value as the Margin column.
    expect(total.textContent).toContain(screen.getByTestId('margin-percent').textContent ?? 'x')
    expect(total.querySelector('.text-\\[\\#2c2c2a\\]')).toBeTruthy()
  })

  it('the bar (and so every dial) renders only behind the builder\'s cost gate; nothing else mounts it', () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const page = fs.readFileSync(path.join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).toMatch(/\{quoteMargin && step !== 6 && \([\s\S]{0,200}<QuoteMarginPanel/)
    expect(page.match(/<QuoteMarginPanel/g)).toHaveLength(1)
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
