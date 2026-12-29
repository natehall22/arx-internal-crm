'use client'

import { useRef, useState } from 'react'

import { Field, Input } from '@/components/ui/field'
import { Sheet } from '@/components/ui/form-sheet'
import { withTimeout } from '@/lib/host-handoff'

/** No answer after this long: stop waiting so the sheet can be closed. The request itself is not cancelled (the void may still land). */
const ANSWER_MS = 30_000
const LIST_MS = 10_000

/**
 * Void one invoice, in one dialog: why, then Void. When money is on the invoice the server answers how much and where it goes; the same
 * dialog says so and the button becomes "Yes, void invoice", which voids for exactly that amount.
 */
export default function VoidInvoiceSheet({ invoiceId, invoiceNumber, onChanged, isVoidNow, onClose }: {
  invoiceId: string
  invoiceNumber: string
  /** Voided: read the list again. The sheet stays busy until this is done. */
  onChanged: () => Promise<void>
  /** Read the list again: is it void there? When it is, the rest of the page is refreshed too. */
  isVoidNow: () => Promise<boolean>
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [money, setMoney] = useState<{ cents: number; says: string } | null>(null)
  const unanswered = useRef(false)

  const ask = async () => {
    const res = await fetch(`/api/invoices/${invoiceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'void', reason: reason.trim(), ...(money ? { release_cents: money.cents } : {}) }),
    })
    return { status: res.status, ok: res.ok, body: (await res.json().catch(() => ({}))) as { error?: string; confirm_release_cents?: number } }
  }
  // Void with no answer: the server may have been cut off before QuickBooks and the lot work. Asking again finishes what is missing.
  const finish = () => void ask().catch((e) => console.error('[void] could not finish', invoiceId, e))

  const save = async (): Promise<string | null> => {
    if (!reason.trim()) return 'Say why you are voiding it.'
    const answer = await withTimeout(ask(), ANSWER_MS).catch(() => null)
    unanswered.current = !answer
    if (answer?.ok) {
      await withTimeout(onChanged(), LIST_MS).catch(() => undefined)
      return null
    }
    if (answer?.status === 409 && answer.body.confirm_release_cents) {
      setMoney({ cents: answer.body.confirm_release_cents, says: answer.body.error ?? '' })
      return ''
    }
    // The void may have saved though its answer was lost, or the invoice moved on: what the list says now decides.
    const isVoid = await withTimeout(isVoidNow(), LIST_MS).catch(() => false)
    // A server error can leave steps after the void undone, so it stays open: tapping again finishes them.
    if (isVoid && (!answer || answer.status === 409)) {
      unanswered.current = false
      if (!answer) finish()
      return null
    }
    // The amount shown may be old, so the next tap asks again.
    if (answer?.status === 409) setMoney(null)
    return answer?.body.error || 'No answer yet, so it may not be void. Check your connection and try again.'
  }
  // Still no answer when it is closed: look once more, so the list does not keep showing a void invoice as live.
  const close = () => {
    if (unanswered.current) void isVoidNow().then((isVoid) => { if (isVoid) finish() })
    onClose()
  }

  return (
    <Sheet title={`Void invoice ${invoiceNumber}?`} save={save} saveLabel={money ? 'Yes, void invoice' : 'Void invoice'} busyLabel="Voiding…" destructive holdWhileBusy onClose={close}>
      <Field label="Why are you voiding it?">{(f) => <Input {...f} autoFocus autoComplete="off" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      {money ? <p role="status" className="text-ui-base font-semibold text-ink">{money.says}</p> : null}
    </Sheet>
  )
}
