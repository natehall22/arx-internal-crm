/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'

import AddPaymentModal from '@/components/ops/AddPaymentModal'
import { paymentOptionsFor } from '@/lib/payment-options'
import { loadInvoiceDue } from '@/lib/invoice-balance'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => 'America/New_York' }))

const roofing = paymentOptionsFor({ profileId: 'roofing', insuranceOn: true })
const lawn = paymentOptionsFor({ profileId: 'lawn_landscape', insuranceOn: false })
function open(props: Partial<Parameters<typeof AddPaymentModal>[0]>) {
  const { container, unmount } = render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={() => {}} options={roofing} {...props} />)
  const values = () => [(container.querySelector('input[type="number"]') as HTMLInputElement).value, (container.querySelector('select') as HTMLSelectElement).value]
  return { values, unmount }
}

describe('Add Payment starts with what its label says', () => {
  it('an invoice waiting: its amount and its type, and only a deposit invoice is a Deposit', () => {
    for (const [kind, options, type] of [['deposit', roofing, 'deposit'], ['final', roofing, 'final'], ['standard', roofing, 'other'], ['standard', lawn, 'payment']] as const) {
      const form = open({ options, owedCents: 48713, invoiceDue: { cents: 12178, kind } })
      expect(form.values()).toEqual(['121.78', type])
      expect(screen.queryByRole('button', { name: 'Use full balance' })).toBeNull()
      form.unmount()
    }
  })
  it('no invoice: blank, and the full balance is one tap that is never a Deposit', () => {
    const form = open({ owedCents: 1632500 })
    expect(form.values()).toEqual(['', 'deposit'])
    expect(screen.getByText('Full balance owed $16,325.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use full balance' }))
    expect(form.values()).toEqual(['16325.00', 'final'])
  })
  it('nothing owed: no offer', () => {
    expect(open({}).values()[0]).toBe('')
    expect(screen.queryByRole('button', { name: 'Use full balance' })).toBeNull()
  })
})

describe('the invoice Add Payment starts with', () => {
  const inv = (id: string, due: string, total: number, over: Record<string, unknown> = {}) => ({ id, org_id: 'o1', job_id: 'j1', status: 'sent', total_cents: total, invoice_kind: 'standard', created_at: '2026-10-01T00:00:00Z', due_at: due, ...over })
  const due = (rows: Record<string, unknown>[]) => loadInvoiceDue(createFakeDb({ job_invoices: rows, invoice_payments: [], job_payments: [], production_jobs: [{ id: 'j1', org_id: 'o1', sale_amount: 487.13, status: 'sold' }] }).client as never, 'o1', 'j1')
  it('is the unpaid one due soonest, of this company only', async () => {
    expect(await due([inv('b', '2027-01-28', 36535), inv('a', '2026-12-28', 12178, { invoice_kind: 'deposit' })])).toEqual({ cents: 12178, kind: 'deposit' })
    expect(await due([inv('d', '2026-12-28', 12178, { status: 'draft' }), inv('x', '2026-12-01', 5, { org_id: 'other' })])).toBeNull()
  })
})
