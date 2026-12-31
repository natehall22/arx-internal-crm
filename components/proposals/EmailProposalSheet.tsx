'use client'

import { useState } from 'react'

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
}

export default function EmailProposalSheet({ proposalId, info, title, onClose, onSent }: { proposalId: string; info: ProposalEmailInfo; title: string; onClose: () => void; /** After every try; `sent` = it went. */ onSent: (sent: boolean, to: string) => void }) {
  // Held as it was when the sheet opened: a retry must send the same key.
  const [seen] = useState(info.seen)
  const [to, setTo] = useState(info.to)
  const [message, setMessage] = useState(info.message)
  const send = async (): Promise<string | null> => {
    try {
      const res = await fetch(`/api/proposals/${proposalId}/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, message, seen }) })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      // Every answer: an unanswered mail server leaves a note the page should count.
      onSent(res.ok, to.trim())
      return res.ok ? null : data.error || 'Could not tell whether it was sent. Tap Send again: it will not send twice.'
    } catch {
      return 'No answer. Tap Send again: it will not send twice.'
    }
  }
  return (
    <Sheet title={title} save={send} saveLabel="Send" busyLabel="Sending…" holdWhileBusy onClose={onClose}>
      {info.problem ? <p className="text-ui-base font-semibold text-danger">{info.problem}</p> : null}
      <Field label="To">{(f) => <Input {...f} type="email" inputMode="email" autoCapitalize="none" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      <Field label="Message">{(f) => <Textarea {...f} rows={7} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />}</Field>
      <p className="rounded-ui border border-gray-300 bg-white p-3 text-ui-base text-ink" data-testid="email-attachment">
        <span className="block font-semibold">Attached PDF</span>
        <span className="block break-words">{info.filename}</span>
      </p>
    </Sheet>
  )
}
