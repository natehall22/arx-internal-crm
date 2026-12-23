/** Your own phone box: shows that card's number as 704-555-0101, never the last card's; Save appears only once edited. */
import { fireEvent, render, screen } from '@testing-library/react'

import { MyPhone } from '@/components/team/TeamProfilePanel'

const box = () => screen.getByLabelText('My phone') as HTMLInputElement

it('a different card gets a fresh box', () => {
  const { rerender } = render(<MyPhone key="staff:u1:7045550101" phone="7045550101" onSaved={() => {}} />)
  expect(box().value).toBe('704-555-0101')
  rerender(<MyPhone key="staff:u3:" phone="" onSaved={() => {}} />)
  expect(box().value).toBe('')
})

it('Save shows only after an edit', () => {
  render(<MyPhone phone="7045550101" onSaved={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Save number' })).toBeNull()
  fireEvent.change(box(), { target: { value: '704-555-0199' } })
  expect(screen.getByRole('button', { name: 'Save number' })).toBeTruthy()
})
