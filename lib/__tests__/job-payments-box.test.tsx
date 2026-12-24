/** @jest-environment jsdom */
/** The Payments box, the header tile and the Jobs board card state the same amount owed (one rule: lib/job-collection.ts). */
import { render, screen, cleanup } from '@testing-library/react'
import JobPaymentsCard from '@/components/ops/JobPaymentsCard'
import { buildJobPaymentSummary, formatCurrency, summaryOutstandingCents } from '@/lib/job-payments'
import { outstandingCents } from '@/lib/job-collection'
import { boardJobCollection } from '@/lib/job-status'
import type { JobPayment } from '@/lib/types/job-payments'

jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn() } }))

const paid = (cents: number) => [{ id: 'p1', job_id: 'j1', amount_cents: cents, paid_at: '2026-10-02', payment_type: 'deposit', method: 'check', payer: 'homeowner', note: null }] as unknown as JobPayment[]

const CASES = [
  { name: 'invoice tax on top of the sale', job: { sale_amount: 10000, invoice_tax_cents: 70000 }, collected: 1000000, owed: 70000, total: 1070000 },
  { name: 'hourly job owes what is invoiced', job: { sale_amount: 10000, tm_invoiced_cents: 250000 }, collected: 100000, owed: 150000, total: 250000 },
  { name: 'lot extras owed on top', job: { sale_amount: 5000, invoice_tax_cents: 40000 }, collected: 500000, owed: 40000, total: 540000 },
  { name: 'still being billed is never paid in full', job: { sale_amount: 5000, tm_pending: true }, collected: 500000, owed: 0, total: 500000, billing: true },
  { name: 'closed with a balance by a super admin', job: { sale_amount: 5000, allow_close_with_balance: true, close_balance_by: 'u1' }, collected: 100000, owed: 0, total: 500000, full: true },
]

describe('payments box', () => {
  afterEach(cleanup)
  it.each(CASES)('$name', async ({ job, collected, owed, total, billing, full }) => {
    const summary = { ...buildJobPaymentSummary(job, paid(collected)), payment_options: { profileId: 'roofing', types: [], payers: [] } }
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => summary }) as unknown as typeof fetch
    render(<JobPaymentsCard jobId="j1" saleAmount={job.sale_amount} />)
    const label = await screen.findByText(full ? 'Paid in full' : 'Still owed', { selector: 'dt' })

    expect(summaryOutstandingCents(summary)).toBe(owed)
    expect(outstandingCents(boardJobCollection({ ...job, collected_cents: collected }))).toBe(owed)
    expect(label.nextElementSibling?.textContent).toBe(formatCurrency(full ? collected : owed))
    expect(screen.queryByText('Paid in full', { selector: 'dt' }) !== null).toBe(Boolean(full))
    expect(screen.queryByText('Still being billed.') !== null).toBe(Boolean(billing))
    expect(screen.getByText(`${Math.round((collected / total) * 100)}% of ${formatCurrency(total)}`)).toBeTruthy()
  })
})
