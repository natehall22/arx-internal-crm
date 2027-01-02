'use client'

import Link from 'next/link'
import { useState } from 'react'

import { buttonVariants } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/field'
import { Sheet } from '@/components/ui/form-sheet'

export type ProposalEmailInfo = {
  canEmail: true
  to: string
  /** How many sends there were when this was read: the server's one-tap-one-email key. */
  seen: number
  last: { to: string; at: string } | null
  filename: string
  message: string
  problem: string | null
  unconfirmed: { to: string } | null
  noDeal: boolean
  expired: boolean
}

export const unconfirmedLine = (to: string) => `We could not confirm the last email to ${to}. Check before sending again.`

export default function EmailProposalSheet({ proposalId, info, title, onClose, onSent, onOpenPdf }: { proposalId: string; info: ProposalEmailInfo; title: string; onClose: () => void; /** After every try; `sent` = the proposal may have changed. */ onSent: (sent: boolean, to: string | null) => void; /** Shows the PDF that will be attached. */ onOpenPdf: () => void }) {
  // Held as it was when the sheet opened: a retry must send the same key.
  const [seen] = useState(info.seen)
  const [to, setTo] = useState(info.to)
  const [message, setMessage] = useState(info.message)
  const [expired, setExpired] = useState(info.expired)
  const [askPhoto, setAskPhoto] = useState<string | null>(null)
  const send = async (): Promise<string | null> => {
    try {
      // A button that says "Send anyway" / "Send without it" is the answer.
      const res = await fetch(`/api/proposals/${proposalId}/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, message, seen, ...(expired ? { expiredOk: true } : {}), ...(askPhoto ? { withoutPhoto: true } : {}) }) })
      const data = (await res.json().catch(() => ({}))) as { error?: string; ask?: 'expired' | 'no_photo'; already?: boolean }
      if (data.ask === 'expired') { setExpired(true); return '' }
      if (data.ask === 'no_photo') { setAskPhoto(data.error ?? ''); return '' }
      // Every answer: an unanswered mail server leaves a note the page should count.
      onSent(res.ok || !!data.already, res.ok ? to.trim() : null)
      return res.ok ? null : data.error || 'Could not tell whether it was sent. Tap Send again: it will not send twice.'
    } catch {
      return 'No answer. Tap Send again: it will not send twice.'
    }
  }
  return (
    <Sheet title={title} save={send} saveLabel={askPhoto ? 'Send without it' : expired ? 'Send anyway' : 'Send'} busyLabel="Sending…" saveDisabled={info.noDeal} holdWhileBusy onClose={onClose}>
      {info.unconfirmed ? <p className="text-ui-base font-semibold text-danger">{unconfirmedLine(info.unconfirmed.to)}</p> : null}
      {info.problem ? <p className="text-ui-base font-semibold text-danger">{info.problem}</p> : null}
      {info.noDeal ? <Link href="/opportunities" className={buttonVariants({ variant: 'secondary', className: 'min-h-[44px]' })}>Open deals</Link> : null}
      <Field label="To">{(f) => <Input {...f} type="email" inputMode="email" autoCapitalize="none" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      <Field label="Message">{(f) => <Textarea {...f} rows={7} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />}</Field>
      <button type="button" onClick={onOpenPdf} className="min-h-tap rounded-ui border border-gray-400 bg-white p-3 text-left text-ui-base text-ink" data-testid="email-attachment">
        <span className="block font-semibold">Attached PDF (tap to open)</span>
        <span className="block break-words underline">{info.filename}</span>
      </button>
      {expired ? <p role="status" className="text-ui-base font-semibold text-ink">This has expired. Send it anyway?</p> : null}
      {askPhoto ? <p role="alert" className="text-ui-base font-semibold text-ink">{askPhoto}</p> : null}
    </Sheet>
  )
}
