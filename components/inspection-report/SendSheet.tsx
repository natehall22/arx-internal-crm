'use client'

import { useState } from 'react'
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'

export default function SendSheet({ reportId, defaultTo, onClose, onSent }: { reportId: string; defaultTo: string; onClose: () => void; onSent: (to: string) => void }) {
  const [to, setTo] = useState(defaultTo)
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const send = async () => {
    setSending(true)
    setError(null)
    try {
      const res = await fetch(`/api/inspection-reports/${reportId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: to.trim(), message }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Send failed')
      onSent(to.trim())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Send failed')
      setSending(false)
    }
  }

  const input = 'w-full rounded-ui border border-gray-400 bg-white p-3 text-base text-ink'
  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent title="Email the report" showClose>
        <label className="block text-ui-sm font-semibold text-ink">
          To
          <input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="customer@email.com" className={input} />
        </label>
        <label className="block text-ui-sm font-semibold text-ink">
          Note (optional)
          <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Added to the top of the email" className={input} />
        </label>
        {error ? (
          <p role="alert" className="text-ui-sm font-semibold text-red-800">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => void send()} disabled={sending || !to.includes('@')}>
            {sending ? 'Sending…' : 'Send'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
