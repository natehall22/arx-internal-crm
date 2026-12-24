/** "Deposit and credit" opens by itself when no one is picked, and stays open while the rep picks: the setter must not fold away. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ canvassing: true }), useRoofingWord: () => (a: string) => a }))

import QuoteLinkCard from '@/components/quotes/QuoteLinkCard'

let closer = ''
let posted: Record<string, unknown> = {}
beforeEach(() => {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => ({
    ok: true, status: 200,
    json: async () => {
      const u = String(url)
      if (init?.method === 'POST') return posted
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

describe('sent means emailed or marked', () => {
  const card = { opportunityId: 'o1', customerEmail: 'a@example.com', status: 'draft', optionalCount: 0, totalCents: 100000, deposit: { mode: 'none', percent: 0, fixedCents: 0, overridden: false, cents: 0 }, company: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0 }, problems: [], approval: null, url: 'https://x.test/q/t', link: { active: true, expiresAt: '2030-01-01T00:00:00Z', revoked: false, firstOpenedAt: null, lastOpenedAt: null, sentTo: null, sentAt: null } }
  const open = async (props: Partial<Parameters<typeof QuoteLinkCard>[0]>) => {
    closer = 'u1'
    render(<QuoteLinkCard proposalId="p1" {...props} />)
    await waitFor(() => expect(screen.getByTestId('quote-terms').textContent).toContain('Sam Rivera'))
  }
  it('a link to text says it sent nothing and offers the mark button', async () => {
    const onMarkSent = jest.fn()
    const onSent = jest.fn()
    posted = { ...card, emailed: null }
    await open({ onMarkSent, onSent })
    fireEvent.click(screen.getByRole('button', { name: 'Get link to text' }))
    expect((await screen.findByTestId('link-not-sent')).textContent).toContain('Copying the link sends nothing')
    fireEvent.click(screen.getByRole('button', { name: 'Mark as presented or sent' }))
    expect(onMarkSent).toHaveBeenCalledTimes(1)
    expect(onSent).not.toHaveBeenCalled()
  })
  it('a failed email is not reported as sent; a real one reloads the page', async () => {
    const onSent = jest.fn()
    posted = { ...card, emailed: { ok: false } }
    await open({ onSent, onMarkSent: jest.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'Email quote link' }))
    await screen.findByTestId('link-not-sent')
    expect(onSent).not.toHaveBeenCalled()
    posted = { ...card, status: 'sent', emailed: { ok: true } }
    fireEvent.click(screen.getByRole('button', { name: 'Email quote link' }))
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('link-not-sent')).toBeNull()
  })
})
