/** Crew page, extra items on a lot: a counted item can be added in part amounts, like on the office's quote. */
import { fireEvent, render, screen } from '@testing-library/react'

const enqueue = jest.fn()
jest.mock('@/lib/time-clock-queue', () => ({ useTimeClockQueue: (pick: (s: unknown) => unknown) => pick({ enqueue, pending: [], sent: [] }) }))

import LotAddItems from '@/app/crew/day/[token]/LotAddItems'

it('2.5 pallets is sent as 2.5; + and - move by one', () => {
  render(<LotAddItems token="t" stopId="s1" items={{ catalog: [{ id: 'sod', name: 'Sod', unit: 'pallet', options: [] }], mine: [] } as never} />)
  fireEvent.click(screen.getByTestId('lot-extras'))
  fireEvent.click(screen.getByTestId('lot-add-item'))
  fireEvent.click(screen.getByRole('button', { name: /Sod/ }))
  const box = screen.getByLabelText('Quantity') as HTMLInputElement
  expect(box.inputMode).toBe('decimal')
  fireEvent.change(box, { target: { value: '2.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  expect(box.value).toBe('3.5')
  fireEvent.click(screen.getByRole('button', { name: 'Less' }))
  fireEvent.click(screen.getAllByRole('button', { name: /^Add/ }).pop()!)
  expect(enqueue).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ itemId: 'sod', qty: 2.5 }), undefined, expect.anything())
})
