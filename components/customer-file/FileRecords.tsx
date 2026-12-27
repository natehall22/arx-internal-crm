'use client'

import { useRouter } from 'next/navigation'

import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'
import { canEmailInvoice, canPayInvoice, useCustomerInvoices } from '@/components/billing/useCustomerInvoices'
import RecordsCard from '@/components/customer-file/RecordsCard'
import { Button } from '@/components/ui/button'
import { useInvoicesChanged } from '@/lib/customer-file/quick-events'

/**
 * The deal file's ONE invoice list: Records, with Mark paid / Email on the rows the invoice API gives this person, then
 * (after `children`) the Billing card's tools: new invoice, statement, PO, terms. `billing` false = no API read.
 */
export default function FileRecords({ customerId, billing, children, ...list }: { customerId: string; billing: boolean; children?: React.ReactNode } & Omit<React.ComponentProps<typeof RecordsCard>, 'onOpenInvoice' | 'actions'>) {
  const router = useRouter()
  const api = useCustomerInvoices(customerId, { enabled: billing, onChanged: () => router.refresh() })
  useInvoicesChanged(() => void api.reload())
  return (
    <>
      <RecordsCard
        {...list}
        onOpenInvoice={api.open}
        actions={(r) => {
          const inv = r.invoiceId ? api.data?.rows.find((x) => x.id === r.invoiceId) : undefined
          if (!inv || (!canPayInvoice(inv) && !canEmailInvoice(inv))) return null
          return (
            <>
              {canPayInvoice(inv) ? <Button size="sm" variant="secondary" disabled={api.busy === inv.id} onClick={() => api.markPaid(inv)}>Mark paid</Button> : null}
              {canEmailInvoice(inv) ? <Button size="sm" variant="secondary" disabled={api.busy === inv.id} onClick={() => void api.email(inv)}>{inv.status === 'draft' ? 'Email' : 'Email again'}</Button> : null}
            </>
          )
        }}
      />
      {children}
      {billing ? <CustomerInvoicesCard customerId={customerId} api={api} /> : null}
      {api.dialogs}
    </>
  )
}
