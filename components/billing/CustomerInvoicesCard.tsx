'use client'

import CardOnFile from '@/components/billing/CardOnFile'
import * as React from 'react'

import NewInvoiceSheet from '@/components/billing/NewInvoiceSheet'
import { canEmailInvoice, canPayInvoice, useCustomerInvoices, type CustomerInvoicesApi } from '@/components/billing/useCustomerInvoices'
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Select, toast } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { formatCurrency } from '@/lib/job-payments'
import { formatDate } from '@/lib/format'
import { PAYMENT_TERMS, PAYMENT_TERMS_LABELS } from '@/lib/payment-terms'
import { invoiceStatusLabel, type InvoiceStatus } from '@/lib/types/invoices'

const STATUS_TONE: Record<InvoiceStatus, 'neutral' | 'success' | 'warning' | 'info' | 'danger'> = {
  draft: 'neutral',
  sent: 'info',
  partially_paid: 'warning',
  paid: 'success',
  void: 'neutral',
}

/**
 * Customer File → Invoices: the customer's service invoices (no job — recurring visits). Each row: Email, Mark paid,
 * Print, and Open (lines, notes, void). Renders nothing for people who don't record money or when the company has no
 * service plans (the API answers 403 / 404). Data and actions: useCustomerInvoices.
 * `api` (the deal file): its Records list has the invoices and their actions, so only the tools are here, as "Billing".
 */
export default function CustomerInvoicesCard(props: { customerId: string; api?: CustomerInvoicesApi; onChanged?: () => void }) {
  const own = useCustomerInvoices(props.customerId, { enabled: !props.api, onChanged: props.onChanged })
  const api = props.api ?? own
  const { customerId } = props
  const toolsOnly = !!props.api
  const [showAll, setShowAll] = React.useState(false)
  const [newOpen, setNewOpen] = React.useState(false)

  if (!api.data) return null
  const { rows, addresses, defaultPo, poReady, lotPo, terms } = api.data
  const { busy, setBusy, reload: load } = api

  async function emailStatement() {
    if (!(await confirmDialog({ title: 'Email this customer their statement?' }))) return
    setBusy('statement')
    try {
      const res = await fetch(`/api/customers/${customerId}/statement`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error || 'Could not email the statement')
      else toast.success(`Statement emailed to ${body.to}`)
    } finally {
      setBusy(null)
    }
  }

  async function saveDefaultPo(value: string) {
    if (value.trim() === (defaultPo ?? '')) return
    const res = await fetch(`/api/customers/${customerId}/default-po`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ po: value.trim() || null }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(body.error || 'Could not save the PO')
    toast.success('PO saved for new invoices')
    await load()
  }

  async function saveLotPoRequired(required: boolean) {
    const res = await fetch(`/api/customers/${customerId}/default-po`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lotPoRequired: required }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(body.error || 'Could not save')
    toast.success(required ? 'This builder’s lots now need a PO # before they are invoiced' : 'Lots can be invoiced without a PO #')
    await load()
  }

  async function saveTerms(value: string) {
    const res = await fetch(`/api/customers/${customerId}/payment-terms`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ terms: value || null }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(body.error || 'Could not save the terms')
    toast.success('Payment terms saved for new invoices')
    await load()
  }

  const unpaid = rows.filter((r) => r.status !== 'void' && r.status !== 'paid' && r.balance_cents > 0)
  const owed = unpaid.reduce((s, r) => s + r.balance_cents, 0)
  const list = showAll ? rows : rows.slice(0, 6)

  return (
    <Card>
      <CardHeader>
        <CardTitle>{toolsOnly ? 'Billing' : 'Invoices'}</CardTitle>
        {owed > 0 && !toolsOnly ? <Badge tone="warning">{formatCurrency(owed)} owed</Badge> : null}
      </CardHeader>
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-line px-4 py-3">
        <Button size="sm" onClick={() => setNewOpen(true)}>New invoice</Button>
        {rows.length > 0 ? (
          <>
            <Button size="sm" variant="secondary" asChild>
              <a href={`/customers/${customerId}/statement`} target="_blank" rel="noreferrer">Statement</a>
            </Button>
            <Button size="sm" variant="secondary" loading={busy === 'statement'} onClick={() => void emailStatement()}>Email statement</Button>
          </>
        ) : null}
        {poReady ? (
          <label className="flex min-h-tap items-center gap-2 text-ui-sm text-ink">
            PO #
            <input
              key={defaultPo ?? ''}
              aria-label="Default PO number"
              defaultValue={defaultPo ?? ''}
              maxLength={60}
              placeholder="For new invoices"
              onBlur={(e) => void saveDefaultPo(e.target.value)}
              className="min-h-tap w-44 rounded-md border border-surface-line px-2 text-base text-ink"
            />
          </label>
        ) : null}
        {lotPo ? (
          <label className="flex min-h-tap items-center gap-2 text-ui-sm text-ink" data-testid="lot-po-required">
            <Checkbox checked={lotPo.required} onChange={(e) => void saveLotPoRequired(e.target.checked)} />
            Requires a PO to invoice
          </label>
        ) : null}
        {terms ? (
          <label className="flex min-h-tap items-center gap-2 text-ui-sm text-ink max-sm:w-full">
            Terms
            <Select aria-label="Payment terms" value={terms.override ?? ''} onChange={(e) => void saveTerms(e.target.value)} className="min-w-0 flex-1 sm:w-auto sm:flex-none">
              <option value="">Company default ({PAYMENT_TERMS_LABELS[terms.orgDefault]})</option>
              {PAYMENT_TERMS.map((t) => (
                <option key={t} value={t}>{PAYMENT_TERMS_LABELS[t]}</option>
              ))}
            </Select>
          </label>
        ) : null}
      </div>
      <CardContent className="p-0">
        {/* Online payments: the customer's card on file for automatic payments (hidden when the company doesn't use them). */}
        <CardOnFile customerId={customerId} />
        {toolsOnly ? null : <ul>
          {list.map((inv) => {
            const canPay = canPayInvoice(inv)
            const canEmail = canEmailInvoice(inv)
            return (
              <li key={inv.id} className="border-b border-surface-line px-4 py-3 last:border-b-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button type="button" className="min-h-tap text-left" onClick={() => api.open(inv.id)}>
                    <span className="block text-ui-base font-semibold text-ink underline">{inv.invoice_number}</span>
                    <span className="block text-ui-sm text-ink">
                      {formatDate(inv.issued_at ?? inv.created_at)}
                      {inv.property_id && addresses[inv.property_id] ? ` · ${addresses[inv.property_id]}` : ''}
                    </span>
                  </button>
                  <span className="flex items-center gap-2">
                    <Badge tone={STATUS_TONE[inv.status]}>{invoiceStatusLabel(inv.status, undefined, inv.sent_to_email)}</Badge>
                    <span className="text-ui-base font-semibold tabular-nums text-ink">{formatCurrency(canPay ? inv.balance_cents : inv.total_cents)}</span>
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {canPay ? (
                    <Button size="sm" disabled={busy === inv.id} onClick={() => api.markPaid(inv)}>
                      Mark paid
                    </Button>
                  ) : null}
                  {canEmail ? (
                    <Button size="sm" variant="secondary" disabled={busy === inv.id} onClick={() => void api.email(inv)}>
                      {inv.status === 'draft' ? 'Email' : 'Email again'}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="secondary" asChild>
                    <a href={`/invoices/${inv.id}/print`} target="_blank" rel="noreferrer">
                      Print
                    </a>
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>}
        {!toolsOnly && rows.length > list.length ? (
          <button type="button" className="min-h-tap px-4 text-ui-sm font-semibold text-brand-800 underline" onClick={() => setShowAll(true)}>
            Show all {rows.length}
          </button>
        ) : null}
      </CardContent>

      {newOpen ? (
        <NewInvoiceSheet
          customerId={customerId}
          onClose={() => setNewOpen(false)}
          onCreated={(id) => {
            setNewOpen(false)
            api.open(id)
            void api.changed()
          }}
        />
      ) : null}

      {toolsOnly ? null : api.dialogs}
    </Card>
  )
}
