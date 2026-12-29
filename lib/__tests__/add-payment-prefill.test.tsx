/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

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

describe('two or more open invoices: the person picks', () => {
  const two = [
    { id: 'i1', number: 'INV-1', kind: 'standard', what: 'ACV payment', dueAt: '2026-12-10', openCents: 850000, payer: 'insurance' as const },
    { id: 'i2', number: 'INV-2', kind: 'standard', what: 'Deductible', dueAt: '2026-12-20', openCents: 100000, payer: 'homeowner' as const },
  ]
  const sent: Array<Record<string, unknown>> = []
  beforeEach(() => {
    sent.length = 0
    global.fetch = jest.fn(async (_u: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ success: true }) } }) as never
  })
  const field = (label: string) => screen.getByText(label).parentElement!.querySelector('input,select') as HTMLInputElement

  it('nothing is picked for them; a pick sets the amount and who paid, and only the picked one is sent', async () => {
    const onSave = jest.fn()
    render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={onSave} options={roofing} invoiceDue={{ cents: 850000, kind: 'standard' }} owedCents={950000} openInvoices={two} />)
    expect(field('Amount ($)').value).toBe('')
    fireEvent.click(screen.getByRole('checkbox', { name: /ACV payment/ }))
    expect([field('Amount ($)').value, field('Payer').value]).toEqual(['8500.00', 'insurance'])
    fireEvent.click(screen.getByRole('checkbox', { name: /Deductible/ }))
    // two that different people pay: the form does not guess
    expect([field('Amount ($)').value, field('Payer').value]).toEqual(['9500.00', ''])
    fireEvent.click(screen.getByRole('checkbox', { name: /ACV payment/ }))
    expect(field('Payer').value).toBe('homeowner')
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(sent).toEqual([expect.objectContaining({ amount_cents: 100000, payer: 'homeowner', invoice_ids: ['i2'] })])
  })
  it('no pick, or a check used up before it reaches a picked invoice: not sent', () => {
    const { container } = render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={() => {}} options={roofing} openInvoices={two} />)
    fireEvent.change(field('Amount ($)'), { target: { value: '500' } })
    fireEvent.submit(container.querySelector('form')!)
    fireEvent.click(screen.getByRole('checkbox', { name: /ACV payment/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Deductible/ }))
    fireEvent.change(field('Payer'), { target: { value: 'homeowner' } })
    fireEvent.submit(container.querySelector('form')!)
    expect([sent.length, field('Amount ($)').value]).toEqual([0, '500'])
  })
  it('the picked invoice was just paid by someone else: it asks again, even with one left, and never sends without a pick', async () => {
    const onSave = jest.fn()
    render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={onSave} options={roofing} openInvoices={two} />)
    fireEvent.click(screen.getByRole('checkbox', { name: /Deductible/ }))
    ;(global.fetch as jest.Mock).mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: 'Pick again.', open_invoices: [two[0]] }) }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }))
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /Deductible/ })).toBeNull())
    expect((screen.getByRole('checkbox', { name: /ACV payment/ }) as HTMLInputElement).checked).toBe(false)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Add Payment' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }))
    expect([sent.length, onSave.mock.calls.length]).toEqual([0, 0])
    fireEvent.click(screen.getByRole('checkbox', { name: /None of these yet/ }))
    fireEvent.change(field('Amount ($)'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }))
    await waitFor(() => expect(sent).toEqual([expect.objectContaining({ invoice_ids: [] })]))
  })
  it('one open invoice: no question and no pick is sent', async () => {
    const onSave = jest.fn()
    render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={onSave} options={roofing} invoiceDue={{ cents: 850000, kind: 'standard' }} openInvoices={[two[0]]} />)
    expect(screen.queryByText('Which invoice is this for?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add Payment' }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(sent[0]).not.toHaveProperty('invoice_ids')
  })
})
