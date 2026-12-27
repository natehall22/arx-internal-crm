/** Paying in the window the header opens must not leave a stale "Mark paid" on the Records rows. */
import { act, render, screen } from '@testing-library/react'

import FileRecords from '@/components/customer-file/FileRecords'
import { fireInvoicesChanged } from '@/lib/customer-file/quick-events'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

it('reloads the rows’ buttons when an invoice was changed from the header', async () => {
  let balance = 6500
  global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/invoices') ? { ready: true, invoices: [{ id: 'i1', invoice_number: 'INV-1', status: balance ? 'sent' : 'paid', total_cents: 6500, balance_cents: balance }] } : {}) })) as never
  const row = { key: 'i:i1', invoiceId: 'i1', type: 'Invoice', number: 'INV-1', date: null, dateWord: 'Made', status: { domain: 'invoice' as const, value: 'sent' }, amount: 65, href: '/x', action: 'View' }
  render(<FileRecords customerId="c1" billing rows={[row]} zone="America/New_York" empty="" />)
  expect(await screen.findByRole('button', { name: 'Mark paid' })).toBeTruthy()
  balance = 0
  await act(async () => { fireInvoicesChanged() })
  expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull()
})
