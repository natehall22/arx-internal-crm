/** The price book screen: search, what a tax-off company sees, who gets Add item, and a failed read that never looks empty. */
import { fireEvent, render, screen } from '@testing-library/react'
import PricebookView, { type PricebookRow } from '@/components/pricebook/PricebookView'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }), usePathname: () => '/pricebook', useSearchParams: () => new URLSearchParams() }))

const row = (id: string, name: string): PricebookRow => ({ id, category: 'mowing', name, description: null, type: 'labor', unit: 'each', price: '$55.00', labor: true, taxable: true, imageUrl: null })
const view = (over: Partial<Parameters<typeof PricebookView>[0]> = {}) => (
  <PricebookView rows={[row('a', 'Weekly mowing'), row('b', 'Mulch')]} lists={[]} selectedList={null} canAdd canEditPhotos={false} showTaxable={false} {...over} />
)

it('search narrows the list and says when nothing matches', () => {
  render(view())
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mulch' } })
  expect(screen.getAllByTestId('pricebook-row')).toHaveLength(1)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
  expect(screen.getByText('Nothing matches “zzz”.')).toBeTruthy()
})

it('says nothing about tax when sales tax is off', () => {
  const off = render(view())
  expect(off.container.textContent).not.toMatch(/tax/i)
  off.unmount()
  expect(render(view({ showTaxable: true })).container.textContent).toContain('Taxable')
})

it('Add item only for people who may add', () => {
  const first = render(view())
  expect(screen.getByRole('link', { name: 'Add item' }).getAttribute('href')).toBe('/admin/pricing?tab=price-book')
  first.unmount()
  render(view({ canAdd: false }))
  expect(screen.queryByRole('link', { name: 'Add item' })).toBeNull()
})

it('a failed read is not an empty price book', () => {
  render(view({ rows: [], failed: true }))
  expect(screen.getByRole('alert').textContent).toContain('Couldn’t load your price book')
  expect(screen.queryByText('No items on this price list yet.')).toBeNull()
})
