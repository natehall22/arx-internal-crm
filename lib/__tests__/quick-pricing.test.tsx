import { fireEvent, render, screen } from '@testing-library/react'

import QuickPricing, { type CalcItem } from '@/components/proposals/QuickPricing'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'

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

  it('Fix jumps to what is missing; Collapse / Expand all', () => {
    const fix = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} showCosts={false} problems={[{ key: 'phone', label: 'Phone number is missing', onFix: fix }]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }))
    expect(fix).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sections' }))
    expect(screen.queryAllByTestId('calc-row')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Expand sections' }))
    expect(screen.queryAllByTestId('calc-row').length).toBeGreaterThan(0)
  })
})

describe('margin bar', () => {
  it('Quote · Cost · Profit · Margin and the state; tap for break-even and the goal price', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const { container } = render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pad', quantity: 0 }, { pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={12000} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-state').textContent).toBe('Below target')
    expect(screen.getByTestId('margin-cost').textContent).toBe('$101.20')
    // No line totals: one quote dial stands in for the old goal line. The green line is gone.
    expect(screen.getByTestId('margin-dial-margin')).toBeTruthy()
    expect(container.querySelector('.bg-emerald-600')).toBeNull()
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Charge $144.58 to reach your 30% goal.')
    expect(screen.getByTestId('margin-uncosted').textContent).toContain('1 line has')
  })

  it('each section with a line total gets its own dial; overhead moves the totals only', () => {
    const items = new Map(ITEMS.map((i) => [i.id, i]))
    const lines = [
      { pricebook_item_id: 'pkg', quantity: 1, line_total: 375 },
      { pricebook_item_id: 'sod', quantity: 1, line_total: 210 },
      { pricebook_item_id: 'pad', quantity: 0, line_total: 650 },
    ]
    render(<QuoteMarginPanel lines={lines} itemsById={items} saleCents={58500} targetPercent={30} overheadCents={2500} />)
    expect(screen.getByTestId('margin-dial-plants')).toBeTruthy()
    expect(screen.getByTestId('margin-dial-sod')).toBeTruthy()
    expect(screen.queryByTestId('margin-dial-site-work')).toBeNull()
    expect(screen.getByTestId('margin-cost').textContent).toBe('$251.20')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(screen.getByTestId('quote-margin-detail').textContent).toContain('Each dial is that section’s lines')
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
