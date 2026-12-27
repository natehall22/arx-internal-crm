'use client'

import * as React from 'react'

import InvoiceDetailModal from '@/components/ops/InvoiceDetailModal'
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Select, toast } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { CUSTOMER_PAYMENT_METHOD_LABELS, CUSTOMER_PAYMENT_METHODS, type CustomerPaymentMethod } from '@/lib/invoice-lines'
import { formatCurrency } from '@/lib/job-payments'
import type { PaymentTerms } from '@/lib/payment-terms'
import type { JobInvoice } from '@/lib/types/invoices'

export type CustomerInvoiceRow = JobInvoice & { applied_cents: number; balance_cents: number }
type Row = CustomerInvoiceRow
type PaySheet = { invoice: Row; amount: string; paidAt: string; method: CustomerPaymentMethod; note: string }
type Data = { rows: Row[]; addresses: Record<string, string>; defaultPo: string | null; poReady: boolean; lotPo: { required: boolean } | null; terms: { orgDefault: PaymentTerms; override: PaymentTerms | null } | null }

export const canPayInvoice = (inv: Row) => inv.status !== 'void' && inv.status !== 'paid' && inv.balance_cents > 0
export const canEmailInvoice = (inv: Row) => inv.status !== 'void' && inv.total_cents > 0

function localToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * One home for what a person does with a customer's invoices: read the no-job ones (the API says who bills: 403 / 404 =
 * `data` stays null), email, mark paid, and open one in the invoice window. Render `dialogs` once. `enabled` false = no
 * read; opening an invoice still works (that window has its own gate).
 */
export function useCustomerInvoices(customerId: string, { enabled = true, onChanged }: { enabled?: boolean; onChanged?: () => void } = {}) {
  const [data, setData] = React.useState<Data | null>(null)
  const [openId, setOpenId] = React.useState<string | null>(null)
  const [pay, setPay] = React.useState<PaySheet | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    if (!enabled) return
    const res = await fetch(`/api/customers/${customerId}/invoices`, { cache: 'no-store' }).catch(() => null)
    if (!res || res.status === 403 || res.status === 404) return setData(null)
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body.ready === false) return setData(null)
    setData({
      rows: (body.invoices ?? []) as Row[],
      addresses: (body.addresses ?? {}) as Record<string, string>,
      defaultPo: (body.defaultPo ?? null) as string | null,
      poReady: body.poReady === true,
      lotPo: (body.lotPo ?? null) as Data['lotPo'],
      terms: (body.terms ?? null) as Data['terms'],
    })
  }, [customerId, enabled])

  React.useEffect(() => {
    void load()
  }, [load])

  const changed = async () => {
    await load()
    onChanged?.()
  }

  async function email(inv: Row) {
    const again = inv.status !== 'draft'
    if (!(await confirmDialog({ title: again ? `Email ${inv.invoice_number} again?` : `Email ${inv.invoice_number} to the customer?` }))) return
    setBusy(inv.id)
    try {
      const res = await fetch(`/api/invoices/${inv.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send' }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error || 'Could not email the invoice')
      else toast.success(`Emailed ${inv.invoice_number}`)
      await changed()
    } finally {
      setBusy(null)
    }
  }

  const markPaid = (inv: Row) => setPay({ invoice: inv, amount: (inv.balance_cents / 100).toFixed(2), paidAt: localToday(), method: 'check', note: '' })

  async function savePayment() {
    if (!pay) return
    const cents = Math.round(parseFloat(pay.amount) * 100)
    if (!Number.isFinite(cents) || cents <= 0) {
      toast.error('Enter the amount paid')
      return
    }
    setBusy(pay.invoice.id)
    try {
      const res = await fetch(`/api/invoices/${pay.invoice.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'record_payment', amount_cents: cents, paid_at: pay.paidAt, method: pay.method, note: pay.note }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error || 'Could not save the payment')
        return
      }
      toast.success(body.invoice?.balance_cents <= 0 ? `${pay.invoice.invoice_number} is paid` : 'Payment saved')
      setPay(null)
      await changed()
    } finally {
      setBusy(null)
    }
  }

  const dialogs = (
    <>
      {openId ? <InvoiceDetailModal invoiceId={openId} onClose={() => { setOpenId(null); void changed() }} /> : null}
      {pay ? (
        <Dialog open onOpenChange={(o) => !o && setPay(null)}>
          <DialogContent title={`Mark ${pay.invoice.invoice_number} paid`} description={`Balance ${formatCurrency(pay.invoice.balance_cents)}`}>
            <Field label="Amount paid">
              {(p) => <Input {...p} inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />}
            </Field>
            <Field label="How">
              {(p) => (
                <Select {...p} value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as CustomerPaymentMethod })}>
                  {CUSTOMER_PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {CUSTOMER_PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Day paid">{(p) => <Input {...p} type="date" value={pay.paidAt} onChange={(e) => setPay({ ...pay, paidAt: e.target.value })} />}</Field>
            <Field label="Note (check number…)">{(p) => <Input {...p} value={pay.note} maxLength={500} onChange={(e) => setPay({ ...pay, note: e.target.value })} />}</Field>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setPay(null)}>
                Cancel
              </Button>
              <Button loading={busy === pay.invoice.id} onClick={() => void savePayment()}>
                Save payment
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )

  return { data, busy, setBusy, reload: load, changed, open: setOpenId, email, markPaid, dialogs }
}

export type CustomerInvoicesApi = ReturnType<typeof useCustomerInvoices>
