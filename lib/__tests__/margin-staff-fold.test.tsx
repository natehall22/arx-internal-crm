/** On a phone, cost, profit and margin start folded behind "Staff only" every time the builder opens. */
import { fireEvent, render, screen } from '@testing-library/react'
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
