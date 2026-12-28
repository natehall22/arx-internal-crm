/** The "Settled outside the CRM" card: an owner records that no commission was paid, and takes it back. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import SettledExternallyCard from '@/components/ops/SettledExternallyCard'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))

let state: { records: unknown[]; crmPaidCents: number; settledReason: string | null; noCommission: boolean }
const posts: unknown[] = []
beforeEach(() => {
  posts.length = 0
  state = { records: [], crmPaidCents: 0, settledReason: 'paid before cutover', noCommission: false }
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      expect(url).toBe('/api/ops/jobs/j1/external-payments/no-commission')
      const body = JSON.parse(init.body!)
      posts.push(body)
      state = { ...state, noCommission: body.noCommission, settledReason: body.noCommission ? 'No commission was paid on this job' : 'paid before cutover' }
    }
    return { ok: true, status: 200, json: async () => ({ ...state, people: [], ready: true }) }
  }) as never
})
const card = async (onChanged = jest.fn(), owner = true) => {
  render(<SettledExternallyCard jobId="j1" settledAt="2026-12-03T00:00:00Z" reason={state.settledReason} canUnsettle={owner} canManagePayments={owner} onPaymentsChanged={onChanged} />)
  await act(async () => {})
}

it('records it, shows it, re-reads the profit, and takes it back', async () => {
  const changed = jest.fn()
  await card(changed)
  fireEvent.click(screen.getByRole('button', { name: 'No commission was paid on this job' }))
  fireEvent.click(screen.getByRole('button', { name: 'Yes, none was paid' }))
  await waitFor(() => expect(screen.getByText(/profit counts \$0 commission/)).toBeTruthy())
  expect(changed).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/No commission was paid on this job/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Take back/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Take it back' }))
  await waitFor(() => expect(screen.getByText(/paid before cutover/)).toBeTruthy())
  expect(posts).toEqual([{ noCommission: true }, { noCommission: false }])
})

it('is not offered when commission is recorded or the CRM paid, nor to anyone but an owner', async () => {
  state.crmPaidCents = 20000
  await card()
  expect(screen.queryByRole('button', { name: 'No commission was paid on this job' })).toBeNull()
  document.body.innerHTML = ''
  state = { ...state, crmPaidCents: 0, records: [{ id: 'r', user_id: null, payee_name: 'Evan', amount: 10, paid_on: '2026-12-02', kind: 'commission', note: null, voided_at: null, void_reason: null }] }
  await card()
  expect(screen.getByText(/Evan/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'No commission was paid on this job' })).toBeNull()
  document.body.innerHTML = ''
  await card(jest.fn(), false)
  expect(screen.queryByRole('button')).toBeNull()
})
