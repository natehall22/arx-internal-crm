'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

type Crew = { subId: string; name: string; channel: 'text' | 'email' | null; to: string | null; items: Array<{ id: string; line: string }> }

const URL = '/api/ops/install-schedule/send-schedule'

/** "Send schedule": the only way a crew without the app is emailed or texted. Shows who and what first. */
export default function SendSchedule() {
  const [crews, setCrews] = useState<Crew[]>([])
  const [ready, setReady] = useState(true)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(URL, { credentials: 'same-origin' })
      if (!res.ok) return
      const data = (await res.json()) as { crews?: Crew[]; ready?: boolean }
      setCrews(data.crews ?? [])
      setReady(data.ready !== false)
    } catch {
      // Nothing to offer until it loads.
    }
  }, [])

  // Moves happen on the board beside this: look again now and then.
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 30_000)
    return () => clearInterval(timer)
  }, [load])

  /** Sends exactly these crews' listed lines. */
  const send = async (list: Crew[]) => {
    setBusy(true)
    try {
      const res = await fetch(URL, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ crews: list.map((c) => ({ subId: c.subId, items: c.items })) }) })
      const data = (await res.json().catch(() => ({}))) as { error?: string; sent?: string[]; failed?: Array<{ name: string; reason: string }> }
      if (!res.ok) return void toast.error(data.error || 'Could not send. Try again.')
      if (data.sent?.length) toast.success(`Sent to ${data.sent.join(', ')}`)
      for (const f of data.failed ?? []) toast.error(`${f.name}: ${f.reason}`)
      await load()
    } catch {
      toast.error('Could not send. Try again.')
    } finally {
      setBusy(false)
    }
  }

  // Before the notices migration: say so instead of silence (crews are still told by the calendar invite email meanwhile).
  if (!ready)
    return (
      <p role="status" className="mb-3 rounded-ui border border-surface-line bg-surface p-3 text-ui-base text-ink">
        Schedule notices need a database update; ask the owner. Until then crews get the calendar invite email for each change.
      </p>
    )
  if (!crews.length) return null
  // Only what will actually send is counted and listed to send; a crew with no way to reach it is shown apart.
  const sendable = crews.filter((c) => c.channel)
  const stuck = crews.filter((c) => !c.channel)
  // Counted from the same lines the list shows (one per change), never the number of crews.
  const changes = sendable.reduce((a, c) => a + c.items.length, 0)
  const stuckChanges = stuck.reduce((a, c) => a + c.items.length, 0)
  const lines = (c: Crew) => <ul className="my-1 text-ui-sm text-ink">{c.items.map((i) => <li key={i.id}>{i.line}</li>)}</ul>
  return (
    <section className="mb-3 rounded-ui border border-surface-line bg-surface p-3 text-ink">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); void load() }} className="flex min-h-tap min-w-0 flex-1 flex-wrap items-center gap-2 text-left text-ui-base font-semibold text-ink">
          <span aria-hidden="true" className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          Send schedule
          {sendable.length ? <span /* ui-ok: count badge */ className="sched-num whitespace-nowrap rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900">{changes} to send</span> : null}
          {sendable.length ? <span className="hidden text-ui-sm font-normal text-ink sm:inline">for {sendable.length} crew{sendable.length === 1 ? '' : 's'} without the app</span> : null}
          {stuck.length ? <span /* ui-ok: cannot-send count badge */ className="whitespace-nowrap rounded-full bg-amber-100 px-2 text-ui-sm font-bold text-amber-900">{stuckChanges} can’t send</span> : null}
        </button>
        {/* One send button at a time: the open list has its own. */}
        {sendable.length && !open ? <Button onClick={() => void send(sendable)} disabled={busy}>Send</Button> : null}
      </div>
      {open && (
        <div className="mt-2 space-y-3">
          {sendable.map((c) => (
            <div key={c.subId} className="border-t border-surface-line pt-2">
              <p className="text-ui-base font-semibold text-ink">{c.name}</p>
              <p className="break-words text-ui-sm text-ink">{c.channel === 'text' ? 'Text' : 'Email'} to {c.to}</p>
              {lines(c)}
              <Button className="h-auto whitespace-normal py-2" onClick={() => void send([c])} disabled={busy}>Send to {c.name}</Button>
            </div>
          ))}
          {sendable.length > 1 && <Button onClick={() => void send(sendable)} disabled={busy}>Send to all {sendable.length} crews</Button>}
          {stuck.map((c) => (
            <div key={c.subId} data-testid="cant-send" className="border-t border-surface-line pt-2">
              <p className="text-ui-base font-semibold text-ink">{c.name}</p>
              <p className="text-ui-sm font-semibold text-amber-900">Can’t send – no email</p>
              {lines(c)}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
