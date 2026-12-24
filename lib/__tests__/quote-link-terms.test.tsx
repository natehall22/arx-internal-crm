/** "Deposit and sale credit" opens by itself when no one is picked, and stays open while the rep picks: the setter must not fold away. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ canvassing: true }), useRoofingWord: () => (a: string) => a }))

import QuoteLinkCard from '@/components/quotes/QuoteLinkCard'

let closer = ''
beforeEach(() => {
  global.fetch = jest.fn(async (url: string) => ({
    ok: true, status: 200,
    json: async () => {
      const u = String(url)
      if (u.includes('sale-credit')) return { closerUserId: closer, setterUserId: '', isSelfGenerated: false, canChange: true }
      if (u.includes('/api/users')) return { users: [{ id: 'u1', full_name: 'Sam Rivera' }] }
      return { opportunityId: 'o1', customerEmail: 'a@example.com', status: 'draft', optionalCount: 0, totalCents: 100000, deposit: { mode: 'none', percent: 0, fixedCents: 0, overridden: false, cents: 0 }, company: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0 }, problems: [], link: null, approval: null }
    },
  })) as never
})

const terms = () => screen.getByTestId('quote-terms') as HTMLDetailsElement

it('stays open after the closer is picked', async () => {
  closer = ''
  render(<QuoteLinkCard proposalId="p1" />)
  await screen.findByRole('option', { name: 'Sam Rivera' }).catch(() => null)
  await waitFor(() => expect(terms().open).toBe(true))
  await waitFor(() => expect(screen.getAllByRole('option', { name: 'Sam Rivera' }).length).toBeGreaterThan(0))
  const pick = terms().querySelectorAll('select')[1]
  fireEvent.change(pick, { target: { value: 'u1' } })
  expect((pick as HTMLSelectElement).value).toBe('u1')
  expect(terms().open).toBe(true)
  expect(terms().querySelector('input[type=checkbox]')).toBeTruthy()
})

it('starts folded when the closer is already picked', async () => {
  closer = 'u1'
  render(<QuoteLinkCard proposalId="p1" />)
  await waitFor(() => expect(screen.getByTestId('quote-terms').textContent).toContain('Sam Rivera'))
  expect(terms().open).toBe(false)
})
