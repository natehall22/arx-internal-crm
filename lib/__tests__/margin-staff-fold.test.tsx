/** On a phone, cost, profit and margin start folded behind "Staff only" every time the builder opens. */
import { fireEvent, render, screen } from '@testing-library/react'
import QuickPricing from '@/components/proposals/QuickPricing'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'

const panel = () => <QuoteMarginPanel lines={[]} itemsById={new Map()} saleCents={0} targetPercent={30} overheadCents={0} />

it('is closed on open and opens on tap; a new mount is closed again', () => {
  const first = render(panel())
  expect(screen.getByTestId('margin-staff-figures').className).toContain('max-sm:hidden')
  fireEvent.click(screen.getByRole('button', { name: 'Staff only' }))
  expect(screen.getByTestId('margin-staff-figures').className).not.toContain('max-sm:hidden')
  first.unmount()
  render(panel())
  expect(screen.getByTestId('margin-staff-figures').className).toContain('max-sm:hidden')
})

it('an empty quote shows no profit and no warning, even with overhead', () => {
  render(<QuoteMarginPanel lines={[]} itemsById={new Map()} saleCents={0} targetPercent={30} overheadCents={85000} />)
  expect(screen.getByTestId('margin-profit').textContent).toBe('—')
  expect(screen.queryByTestId('margin-warnings')).toBeNull()
  expect(document.body.textContent).not.toMatch(/below cost/i)
})

it('a line with no cost shows a dash for cost and profit, never a made-up profit', () => {
  const lines = [{ id: 'l1', category: 'base', name: 'Mulch', unit: 'yard', quantity: 2, unit_price: 50, line_total: 100 }]
  render(<QuoteMarginPanel lines={lines} itemsById={new Map()} saleCents={10000} targetPercent={30} overheadCents={0} />)
  expect(screen.getByTestId('margin-cost').textContent).toBe('—')
  expect(screen.getByTestId('margin-profit').textContent).toBe('—')
  fireEvent.click(screen.getByTestId('quote-margin-details'))
  expect(screen.getByTestId('quote-margin-headline').textContent).toBe('No line has a cost yet.')
  expect(screen.queryByTestId('margin-target-price')).toBeNull()
})

it('quick pricing keeps our cost off a phone until Staff only is open', () => {
  const items = [{ id: 'x', name: 'Mulch', unit: 'each', unit_price: 50, category: 'addons', cost_price: 20 }]
  const props = { items, lines: [], categoryLabel: (s: string) => s, saleCents: 0, showCosts: true, problems: [], onSetQty: () => undefined, onChooseSize: () => undefined }
  const { rerender } = render(<QuickPricing {...props} />)
  expect(screen.getByTestId('calc-row-cost').className).toContain('max-sm:hidden')
  rerender(<QuickPricing {...props} staffOpen />)
  expect(screen.getByTestId('calc-row-cost').className).not.toContain('max-sm:hidden')
  expect(screen.getByText(/· each/)).toBeTruthy()
})

it('known costs past the sale say Below cost on the bar, even with a line that has no cost', () => {
  const lines = [
    { id: 'l1', pricebook_item_id: 'i1', category: 'base', name: 'Mulch', unit: 'yard', quantity: 2, unit_price: 50, line_total: 100 },
    { id: 'l2', category: 'base', name: 'Haul', unit: 'each', quantity: 1, unit_price: 0, line_total: 0 },
  ]
  render(<QuoteMarginPanel lines={lines} itemsById={new Map([['i1', { id: 'i1', cost_price: 80 }]])} saleCents={10000} targetPercent={30} overheadCents={0} />)
  expect(screen.getByTestId('margin-warnings').textContent).toContain('Below cost')
  expect(screen.getByTestId('margin-cost').textContent).toBe('—')
  fireEvent.click(screen.getByTestId('quote-margin-details'))
  expect(screen.getByTestId('quote-margin-headline').textContent).toMatch(/^Below cost\. Charge at least \$/)
})
