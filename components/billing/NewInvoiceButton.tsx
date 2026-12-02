'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'

import { Button, Dialog, DialogContent, Input } from '@/components/ui'
import NewInvoiceSheet from '@/components/billing/NewInvoiceSheet'
import InvoiceDetailModal from '@/components/ops/InvoiceDetailModal'
import { useCustomerSearch } from '@/hooks/useCustomerSearch'

/**
 * Money → "New invoice": pick the customer, then the SAME sheet the Customer File uses (NewInvoiceSheet → POST /api/customers/[id]/invoices,
 * the one invoice writer). It makes a draft; the draft opens in the invoice window so the office can review and send it.
 * The customer search is the same /api/customers/search the Visits board and Bill finished jobs use.
 */
export default function NewInvoiceButton() {
  const router = useRouter()
  const [pick, setPick] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [customerId, setCustomerId] = React.useState<string | null>(null)
  const [openId, setOpenId] = React.useState<string | null>(null)

  const { found, failed } = useCustomerSearch(query, pick)

  return (
    <>
      <Button onClick={() => { setQuery(''); setPick(true) }}>New invoice</Button>

      <Dialog open={pick} onOpenChange={(o) => !o && setPick(false)}>
        <DialogContent title="New invoice" description="Who is it for? Search by name, phone or email.">
          <div className="flex max-h-[65dvh] flex-col gap-3 overflow-y-auto">
            <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Customer name, phone or email" aria-label="Search customers" />
            {failed ? <p className="text-ui-sm text-ink">Couldn’t search customers. Try again, or open the customer and use New invoice there.</p> : null}
            {query.trim().length >= 2 && !failed && found.length === 0 ? <p className="text-ui-sm text-ink">No customer found.</p> : null}
            <ul className="flex flex-col gap-1">
              {found.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="flex min-h-tap w-full flex-col justify-center rounded-ui border border-surface-line px-3 py-2 text-left hover:bg-surface-subtle"
                    onClick={() => { setPick(false); setCustomerId(c.id) }}
                  >
                    <span className="text-ui-base font-semibold text-ink">{c.name || 'Customer'}</span>
                    {c.address_text ? <span className="text-ui-sm text-ink-muted">{c.address_text}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </DialogContent>
      </Dialog>

      {customerId ? (
        <NewInvoiceSheet
          customerId={customerId}
          onClose={() => setCustomerId(null)}
          onCreated={(id) => { setCustomerId(null); setOpenId(id) }}
        />
      ) : null}
      {openId ? <InvoiceDetailModal invoiceId={openId} onClose={() => { setOpenId(null); router.refresh() }} /> : null}
    </>
  )
}
