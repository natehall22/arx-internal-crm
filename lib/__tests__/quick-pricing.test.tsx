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
  it('shows cost, profit and the break-even line to people who may see costs', () => {
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} margin={{ targetPercent: 30, overheadCents: 0 }} problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getByTestId('calc-cost').textContent).toBe('$101.20')
    expect(screen.getByTestId('calc-profit').textContent).toBe('$273.80')
    expect(screen.getByTestId('calc-margin').textContent).toBe('73.0% margin')
    expect(screen.getByTestId('calc-break-even').textContent).toContain('Break-even · $101.20')
  })

  it('without cost access: the Quote tile only, no cost column, no break-even (field roles and sales reps)', () => {
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} margin={null} problems={[]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
    expect(screen.getByTestId('calc-quote').textContent).toBe('$375.00')
    expect(screen.queryByTestId('calc-tile-cost')).toBeNull()
    expect(screen.queryByTestId('calc-break-even')).toBeNull()
    expect(screen.queryByText(/Our cost/)).toBeNull()
    expect(screen.queryByText('$101.20')).toBeNull()
  })

  it('service chips: a service with lines stays on; adding one opens its rows; a package is one tap', () => {
    const set = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} margin={null} problems={[]} onSetQty={set} onChooseSize={() => undefined} />)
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
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} margin={null} problems={[]} onSetQty={set} onChooseSize={choose} />)
    fireEvent.change(screen.getByLabelText('3-gallon plants quantity'), { target: { value: '4' } })
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: 'p3' }), 4)
    fireEvent.click(screen.getByRole('button', { name: /\+ Sod/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sq ft or qty' }))
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ id: 'sod' }))
  })

  it('Fix jumps to what is missing; Collapse / Expand all', () => {
    const fix = jest.fn()
    render(<QuickPricing items={ITEMS} lines={LINES} categoryLabel={id} saleCents={37500} margin={null} problems={[{ key: 'phone', label: 'Phone number is missing', onFix: fix }]} onSetQty={() => undefined} onChooseSize={() => undefined} />)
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
    render(<QuoteMarginPanel lines={[{ pricebook_item_id: 'pad', quantity: 0 }, { pricebook_item_id: 'pkg', quantity: 1 }]} itemsById={items} saleCents={12000} targetPercent={30} overheadCents={0} />)
    expect(screen.getByTestId('margin-state').textContent).toBe('Below target')
    expect(screen.getByTestId('margin-cost').textContent).toBe('$101.20')
    fireEvent.click(screen.getByTestId('quote-margin-bar'))
    expect(screen.getByTestId('margin-target-price').textContent).toBe('Charge $144.58 to reach your 30% goal.')
    expect(screen.getByTestId('margin-uncosted').textContent).toContain('1 line has')
  })
})
