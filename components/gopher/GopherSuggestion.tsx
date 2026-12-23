'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/field'

type Row = { id: string; body?: string | null; link_url?: string | null; resolution?: string | null; data?: unknown }

/** One Gopher suggestion inside the bell and the Notifications page: what it saw, where to look, and "Not now" / "Not useful". It never does anything by itself. */
export default function GopherSuggestion({ n }: { n: Row }) {
  const [answer, setAnswer] = useState<string | null>(n.resolution ?? null)
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function send(a: 'not_now' | 'not_useful') {
    setBusy(true)
    setFailed(false)
    const res = await fetch(`/api/gopher/suggestions/${n.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: a, reason: a === 'not_useful' ? reason : undefined }) }).catch(() => null)
    setBusy(false)
    if (!res?.ok) return setFailed(true)
    setAsking(false)
    setAnswer(a)
  }

  const map = (n.data as { map_url?: string | null } | null)?.map_url ?? null
  const customers = n.link_url && n.link_url !== map ? n.link_url : null
  return (
    <div className="mt-1 text-ui-sm text-ink" onClick={(e) => e.stopPropagation()}>
      <p>{n.body}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {customers ? <Button asChild variant="secondary" size="sm"><Link href={customers}>See customers</Link></Button> : null}
        {map ? <Button asChild variant="secondary" size="sm"><Link href={map}>Open map</Link></Button> : null}
        {!answer && !asking ? (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send('not_now')}>Not now</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(true)}>Not useful</Button>
          </>
        ) : null}
      </div>
      {asking ? (
        <div className="mt-2 flex gap-2">
          <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Why? (optional)" aria-label="Why? (optional)" className="min-w-0 flex-1" />
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void send('not_useful')}>Send</Button>
        </div>
      ) : null}
      {answer ? <p className="mt-2" role="status">{answer === 'not_useful' ? 'Thanks. This area stays quiet for a long while.' : 'OK. This area stays quiet for now.'}</p> : null}
      {failed ? <p className="mt-2 text-danger" role="alert">Could not save. Try again.</p> : null}
    </div>
  )
}
