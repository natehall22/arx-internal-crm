'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { reloadNotifications } from '@/hooks/useRealtimeUpdates'

type Row = { id: string; body?: string | null; link_url?: string | null; resolution?: string | null; data?: unknown }

/** One Gopher suggestion inside the bell and the Notifications page: what it saw, where to look, and "Not now" / "Not useful". It never does anything by itself. */
export default function GopherSuggestion({ n }: { n: Row }) {
  const [answer, setAnswer] = useState<string | null>(n.resolution ?? null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function send(a: 'not_now' | 'not_useful') {
    setBusy(true)
    setFailed(false)
    const res = await fetch(`/api/gopher/suggestions/${n.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: a }) }).catch(() => null)
    setBusy(false)
    if (!res?.ok) return setFailed(true)
    setAnswer(a)
    reloadNotifications()
  }

  const map = (n.data as { map_url?: string | null } | null)?.map_url ?? null
  const customers = n.link_url && n.link_url !== map ? n.link_url : null
  return (
    <div className="mt-1 text-ui-sm text-ink" onClick={(e) => e.stopPropagation()}>
      <p>{n.body}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {customers ? <Button asChild variant="secondary" size="sm"><Link href={customers}>Customers</Link></Button> : null}
        {map ? <Button asChild variant="secondary" size="sm"><Link href={map}>Map</Link></Button> : null}
      </div>
      {answer ? (
        <p className="mt-2" role="status">{answer === 'not_useful' ? 'Thanks. This area stays quiet for a long while.' : 'OK. This area stays quiet for now.'}</p>
      ) : (
        <div className="-ml-3 mt-1 flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send('not_now')}>Not now</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send('not_useful')}>Not useful</Button>
        </div>
      )}
      {failed ? <p className="mt-2 text-danger" role="alert">Could not save. Try again.</p> : null}
    </div>
  )
}
