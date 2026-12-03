/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { HARNESS_OPS_JOBS } from '@/e2e/fixtures'

const calm = { ...(HARNESS_OPS_JOBS[0] as object), priority: 'normal', scheduled_date: null, catch_up: null } as never
const card = (forceOpen: boolean) => (
  <DevelopmentGroupCard name="Cherry Oaks" builder={null} customerId={null} jobs={[calm]} renderJob={(j) => <p key={j.id}>LOTROW</p>} forceOpen={forceOpen} />
)

it('a card tapped closed re-opens when a filter turns on, and can be closed again', () => {
  const { rerender } = render(card(true))
  const head = () => screen.getByRole('button', { name: /Cherry Oaks/ })
  expect(head().getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(head())
  expect(head().getAttribute('aria-expanded')).toBe('false')
  rerender(card(false))
  expect(head().getAttribute('aria-expanded')).toBe('false')
  rerender(card(true))
  expect(head().getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('LOTROW')).toBeTruthy()
  fireEvent.click(head())
  expect(head().getAttribute('aria-expanded')).toBe('false')
})
