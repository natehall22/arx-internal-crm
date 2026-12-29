'use client'

import { useState } from 'react'

import { Field, Input } from '@/components/ui/field'
import { Sheet } from '@/components/ui/form-sheet'

/**
 * Void one invoice, in one dialog: why, then Void. When money is on the invoice the server answers how much and where it goes; the same
 * dialog says so and the button becomes "Void it, keep the money", which voids for exactly that amount.
 */
export default function VoidInvoiceSheet({ invoiceId, invoiceNumber, onChanged, onRefused, onClose }: {
  invoiceId: string
  invoiceNumber: string
  /** Voided: read the list again. The sheet stays busy until this is done. */
  onChanged: () => Promise<void>
  /** The invoice is not as the list shows it: read it again behind the sheet. */
  onRefused: () => void
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [money, setMoney] = useState<{ cents: number; says: string } | null>(null)

  const save = async (): Promise<string | null> => {
    if (!reason.trim()) return 'Say why you are voiding it.'
    const res = await fetch(`/api/invoices/${invoiceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'void', reason: reason.trim(), ...(money ? { release_cents: money.cents } : {}) }),
    }).catch(() => null)
    if (res?.ok) {
      await onChanged()
      return null
    }
    const answer = (await res?.json().catch(() => null)) as { error?: string; confirm_release_cents?: number } | null
    if (res?.status === 409) {
      if (answer?.confirm_release_cents) {
        setMoney({ cents: answer.confirm_release_cents, says: answer.error ?? '' })
        return ''
      }
      // Something moved: the amount shown may be old, so the next tap asks again.
      setMoney(null)
      onRefused()
    }
    return answer?.error || 'Could not void it. Check your connection and try again.'
  }

  return (
    <Sheet title={`Void ${invoiceNumber}?`} save={save} saveLabel={money ? 'Void it, keep the money' : 'Void it'} busyLabel="Voiding…" destructive holdWhileBusy onClose={onClose}>
      <Field label="Why are you voiding it?">{(f) => <Input {...f} autoFocus autoComplete="off" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      {money ? <p role="status" className="text-ui-base font-semibold text-ink">{money.says}</p> : null}
    </Sheet>
  )
}
