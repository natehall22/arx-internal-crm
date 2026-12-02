'use client'

import JobInvoicesCard from '@/components/ops/JobInvoicesCard'
import JobPaymentsCard from '@/components/ops/JobPaymentsCard'
import BatchInvoicesCard from '@/components/billing/BatchInvoicesCard'
import { formatDate } from '@/lib/format'

/** Money tab: the existing payments + invoices cards, one place. Billing roles only (the server decides `canBill`). */
export default function MoneyCards({ jobId, customerId, saleAmount, jobSource, customerEmail, canBill, payrollSentAt }: { jobId: string; customerId?: string; saleAmount: number | null; jobSource: 'retail' | 'insurance' | null; customerEmail: string | null; canBill: boolean; payrollSentAt?: string | null }) {
  return (
    <div className="space-y-4">
      <p className="text-ui-base text-ink">{payrollSentAt ? `Sent to payroll ${formatDate(payrollSentAt)}` : 'Not sent to payroll yet'}</p>
      {canBill ? (
        <>
          <JobPaymentsCard jobId={jobId} saleAmount={saleAmount} />
          <JobInvoicesCard jobId={jobId} saleAmount={saleAmount} jobSource={jobSource} customerEmail={customerEmail} />
          {customerId ? <BatchInvoicesCard customerId={customerId} /> : null}
        </>
      ) : (
        <div className="rounded-ui border border-amber-200 bg-surface p-4 text-ui-base text-ink">
          Recording deposits and payments is limited to admin, owner, operations and finance roles.
        </div>
      )}
    </div>
  )
}
