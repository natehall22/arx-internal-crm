'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

type Crew = { subId: string; name: string; channel: 'text' | 'email' | null; to: string | null; lines: string[] }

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

  const send = async (subId: string | null) => {
    setBusy(true)
    try {
      const res = await fetch(URL, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subId ? { subId } : {}) })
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
  // Counted from the same lines the list shows (one per change), never the number of crews.
  const changes = crews.reduce((a, c) => a + c.lines.length, 0)
  const sendable = crews.filter((c) => c.channel)
  return (
    <section className="mb-3 rounded-ui border border-surface-line bg-surface p-3 text-ink">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); void load() }} className="flex min-h-tap min-w-0 flex-1 items-center gap-2 whitespace-nowrap text-left text-ui-base font-semibold text-ink">
          <span aria-hidden="true" className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          Send schedule
          <span /* ui-ok: count badge */ className="sched-num whitespace-nowrap rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900">{changes} change{changes === 1 ? '' : 's'}</span>
          <span className="hidden text-ui-sm font-normal text-ink sm:inline">for {crews.length} crew{crews.length === 1 ? '' : 's'} without the app</span>
        </button>
        {sendable.length ? <Button onClick={() => void send(sendable.length === 1 ? sendable[0].subId : null)} disabled={busy}>Send</Button> : null}
      </div>
      {open && (
        <div className="mt-2 space-y-3">
          {crews.map((c) => (
            <div key={c.subId} className="border-t border-surface-line pt-2">
              <p className="text-ui-base font-semibold text-ink">{c.name}</p>
              <p className="break-words text-ui-sm text-ink">{c.channel ? `${c.channel === 'text' ? 'Text' : 'Email'} to ${c.to}` : 'No email on file'}</p>
              <ul className="my-1 text-ui-sm text-ink">{c.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
              <Button onClick={() => void send(c.subId)} disabled={busy || !c.channel}>Send to {c.name}</Button>
            </div>
          ))}
          {crews.filter((c) => c.channel).length > 1 && <Button onClick={() => void send(null)} disabled={busy}>Send to all changed</Button>}
        </div>
      )}
    </section>
  )
}
