'use client'

import { useState } from 'react'
import { 
  PaymentType, 
  PaymentMethod,
  PaymentPayer,
  OpenJobInvoice,
  PAYMENT_METHOD_LABELS,
} from '@/lib/types/job-payments'
import { Button } from '@/components/ui/button'
import { formatCents } from '@/lib/format'
import { toast } from '@/components/ui/toast'
import { paymentOptionsFor, paymentPayerLabel, paymentTypeLabel, type PaymentOptions } from '@/lib/payment-options'
import { splitBatchPayment } from '@/lib/invoice-batch'
import { todayYmd } from '@/lib/timezone'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'

interface AddPaymentModalProps {
  jobId: string
  onClose: () => void
  onSave: () => void
  /** The company's choices from the payments API. Left out = the original (roofing) lists. */
  options?: PaymentOptions
  /** What the job still owes, offered by the "Use full balance" button when no invoice is waiting. */
  owedCents?: number
  /** The invoice waiting to be paid: the amount and type start as it, and can be changed. */
  invoiceDue?: { cents: number; kind: string | null } | null
  /** The invoices this money can go on. With two or more the form asks which; with one it goes there, as always. */
  openInvoices?: OpenJobInvoice[]
  /** Who pays when no invoice says it. Null / left out = unknown: the person picks. */
  defaultPayer?: PaymentPayer | null
}

const PAYMENT_METHODS: PaymentMethod[] = [
  'check',
  'cash',
  'ach',
  'card',
  'financing',
  'insurance',
  'other',
]

/** "Dec 12" for a plain calendar day. */
const dueDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** The type that pays this kind of invoice. Only a deposit invoice is ever a Deposit. */
function invoicePaymentType(kind: string | null, types: PaymentType[], fallback: PaymentType): PaymentType {
  if (kind === 'deposit') return 'deposit'
  if (kind === 'final') return 'final'
  return fallback !== 'deposit' ? fallback : types.includes('payment') ? 'payment' : 'other'
}

export default function AddPaymentModal({ jobId, onClose, onSave, options, owedCents = 0, invoiceDue = null, openInvoices, defaultPayer = null }: AddPaymentModalProps) {
  const timeZone = useOrgTimeZone()
  // The choices come from ONE place per company (lib/payment-options.ts, resolved by the payments API); roofing keeps the old lists and default.
  const opts = options ?? paymentOptionsFor({ profileId: 'roofing', insuranceOn: true })
  const profileId = opts.profileId
  const typeChoices = opts.types
  const payerChoices = opts.payers
  const [saving, setSaving] = useState(false)
  // One key per opening of this form: a double tap or a retried request records the payment once (record_job_payment dedupes on it).
  const [idempotencyKey] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`))
  const [open, setOpen] = useState<OpenJobInvoice[]>(openInvoices ?? [])
  // Once asked it stays asked: if the picked invoice was just paid elsewhere, the money must not slide onto the one left.
  const [mustPick, setMustPick] = useState(open.length > 1)
  const [picked, setPicked] = useState<string[]>([])
  const [noInvoice, setNoInvoice] = useState(false)
  // What the person set by hand stays; the rest follows the invoices they pick.
  const [touched, setTouched] = useState<{ amount?: true; payment_type?: true; payer?: true }>({})
  const startPayer = (p: PaymentPayer | null): PaymentPayer | '' => (p && payerChoices.includes(p) ? p : '')
  const [formData, setFormData] = useState({
    paid_at: todayYmd(timeZone),
    amount: mustPick ? '' : invoiceDue ? (invoiceDue.cents / 100).toFixed(2) : '',
    payment_type: !mustPick && open[0]?.stepType && typeChoices.includes(open[0].stepType) ? open[0].stepType : !mustPick && invoiceDue ? invoicePaymentType(invoiceDue.kind, typeChoices, opts.defaultType) : (opts.defaultType as PaymentType),
    method: 'check' as PaymentMethod,
    payer: startPayer(open.length === 1 ? open[0].payer : mustPick || !openInvoices ? null : defaultPayer),
    note: '',
  })

  /** The amount, type and payer start as the picked invoices say. Two that different people pay = the person says who paid. */
  const pick = (ids: string[], none = false) => {
    setPicked(ids)
    setNoInvoice(none)
    const rows = open.filter((i) => ids.includes(i.id))
    const total = rows.reduce((t, i) => t + i.openCents, 0)
    const types = Array.from(new Set(rows.map((i) => (i.stepType && typeChoices.includes(i.stepType) ? i.stepType : invoicePaymentType(i.kind, typeChoices, opts.defaultType)))))
    const payers = Array.from(new Set(rows.map((i) => i.payer)))
    setFormData((f) => ({
      ...f,
      ...(touched.amount ? {} : { amount: total > 0 ? ((owedCents > 0 ? Math.min(total, owedCents) : total) / 100).toFixed(2) : '' }),
      ...(touched.payment_type || rows.length === 0 ? {} : { payment_type: types.length === 1 ? types[0] : invoicePaymentType(null, typeChoices, opts.defaultType) }),
      ...(touched.payer ? {} : { payer: startPayer(payers.length === 0 ? (none ? defaultPayer : null) : payers.length === 1 ? payers[0] : null) }),
    }))
  }
  const amountCents = Math.round((parseFloat(formData.amount) || 0) * 100)
  const split = splitBatchPayment(amountCents, open.filter((i) => picked.includes(i.id)).map((i) => ({ id: i.id, balanceCents: i.openCents })))
  const goesTo = new Map(split.parts.map((p) => [p.invoiceId, p.cents]))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    
    const amountDollars = parseFloat(formData.amount)
    if (isNaN(amountDollars) || amountDollars <= 0) {
      toast.error('Please enter a valid amount')
      return
    }
    if (mustPick && picked.length === 0 && !noInvoice) {
      toast.error('Pick which invoice this payment goes to')
      return
    }
    if (!formData.payer) {
      toast.error('Pick who paid')
      return
    }
    if (mustPick && picked.some((id) => !goesTo.has(id))) {
      toast.error('This payment is used up before it reaches every invoice you picked. Uncheck the ones it does not pay.')
      return
    }

    setSaving(true)

    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paid_at: formData.paid_at,
          amount_cents: Math.round(amountDollars * 100),
          payment_type: formData.payment_type,
          method: formData.method,
          payer: formData.payer,
          note: formData.note || null,
          idempotency_key: idempotencyKey,
          ...(mustPick ? { invoice_ids: picked } : {}),
        }),
      })

      if (response.ok) {
        const saved = await response.json().catch(() => ({}))
        if (saved.notice) toast.error(saved.notice)
        onSave()
      } else {
        const error = await response.json()
        // An invoice was sent, paid or voided since this form opened: show the ones open now and let the person pick again.
        if (Array.isArray(error.open_invoices)) {
          setOpen(error.open_invoices)
          setMustPick(true)
          setPicked([])
          setNoInvoice(false)
        }
        toast.error(error.error || 'Failed to add payment')
      }
    } catch (error) {
      console.error('Error adding payment:', error)
      toast.error('Failed to add payment')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-bold text-gray-900">Add Payment</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 items-center justify-center text-ink"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mustPick ? (
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink">Which invoice is this for? Pick one or more.</legend>
              <div className="divide-y divide-gray-300 rounded-ui border border-gray-300">
                {open.map((inv) => (
                  <label key={inv.id} className="flex min-h-[44px] cursor-pointer items-start gap-3 px-3 py-2.5 text-ink">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-5 w-5 shrink-0"
                      checked={picked.includes(inv.id)}
                      onChange={(e) => pick(e.target.checked ? [...picked, inv.id] : picked.filter((id) => id !== inv.id))}
                    />
                    <span className="min-w-0 flex-1 text-ink">
                      <span className="flex items-start justify-between gap-3 text-base">
                        <span className="min-w-0 break-words">{inv.what ?? inv.number}</span>
                        <span className="shrink-0 font-semibold tabular-nums">{formatCents(inv.openCents)}</span>
                      </span>
                      <span className="block break-words text-sm">
                        {[inv.what ? inv.number : '', inv.dueAt ? `Due ${dueDay(inv.dueAt)}` : '', inv.payer === 'insurance' ? 'Insurance pays' : ''].filter(Boolean).join(' · ')} {/* roofing-ok: only a carrier's insurance step has this payer */}
                      </span>
                      {goesTo.has(inv.id) ? <span className="block text-sm font-semibold tabular-nums">Gets {formatCents(goesTo.get(inv.id) ?? 0)} of this payment</span> : null}
                    </span>
                  </label>
                ))}
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-3 py-2.5 text-base text-ink">
                  <input type="checkbox" className="h-5 w-5 shrink-0" checked={noInvoice} onChange={(e) => pick([], e.target.checked)} />
                  Not for an invoice yet. Keep it on the job.
                </label>
              </div>
              {(noInvoice || picked.length > 0) && split.leftoverCents > 0 ? (
                <p className="mt-1 text-sm text-ink">{formatCents(split.leftoverCents)} stays on the job, not on an invoice.</p>
              ) : null}
            </fieldset>
          ) : null}

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Amount ($)
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={formData.amount}
              onChange={(e) => {
                setTouched((t) => ({ ...t, amount: true }))
                setFormData({ ...formData, amount: e.target.value })
              }}
              placeholder="0.00"
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
              required
            />
            {mustPick ? null : invoiceDue ? (
              <p className="mt-1 text-sm text-ink">What the {invoiceDue.kind === 'deposit' ? 'deposit invoice' : 'invoice'} still owes.</p>
            ) : owedCents > 0 ? (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink">Full balance owed {formatCents(owedCents)}</p>
                <Button type="button" variant="secondary" size="sm" onClick={() => setFormData((f) => ({ ...f, amount: (owedCents / 100).toFixed(2), payment_type: 'final' }))}>
                  Use full balance
                </Button>
              </div>
            ) : null}
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Who paid
            </label>
            <select
              value={formData.payer}
              onChange={(e) => {
                setTouched((t) => ({ ...t, payer: true }))
                setFormData({ ...formData, payer: e.target.value as PaymentPayer })
              }}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {formData.payer ? null : <option value="">Pick who paid</option>}
              {payerChoices.map((payer) => (
                <option key={payer} value={payer}>
                  {paymentPayerLabel(profileId, payer)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Date
            </label>
            <input
              type="date"
              value={formData.paid_at}
              onChange={(e) => setFormData({ ...formData, paid_at: e.target.value })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Payment Type
            </label>
            <select
              value={formData.payment_type}
              onChange={(e) => {
                setTouched((t) => ({ ...t, payment_type: true }))
                setFormData({ ...formData, payment_type: e.target.value as PaymentType })
              }}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {typeChoices.map((type) => (
                <option key={type} value={type}>
                  {paymentTypeLabel(profileId, type)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Method
            </label>
            <select
              value={formData.method}
              onChange={(e) => setFormData({ ...formData, method: e.target.value as PaymentMethod })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {PAYMENT_METHOD_LABELS[method]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Note <span className="text-ink font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={formData.note}
              onChange={(e) => setFormData({ ...formData, note: e.target.value })}
              placeholder="Check #1234, etc."
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving} className="flex-1">
              Cancel
            </Button>
            <Button type="submit" disabled={saving} className="flex-1">
              {saving ? 'Saving...' : 'Add Payment'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
