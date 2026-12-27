'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'

type Crew = { subId: string; name: string; channel: 'text' | 'email' | null; to: string | null; items: Array<{ id: string; line: string }> }

const URL = '/api/ops/install-schedule/send-schedule'

/**
 * "Send schedule": the only way a crew without the app is emailed or texted. A toolbar button with its count; it opens who and
 * what first, and sends from there.
 */
export default function SendSchedule({ onCount }: { /** How many changes wait to go out (or can't). */ onCount?: (n: number) => void } = {}) {
  const [crews, setCrews] = useState<Crew[]>([])
  const [loaded, setLoaded] = useState(false)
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
    } finally {
      setLoaded(true)
    }
  }, [])
  const waiting = crews.reduce((a, c) => a + c.items.length, 0)
  useEffect(() => onCount?.(waiting), [waiting, onCount])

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
      <p role="status" className="order-last w-full rounded-ui border border-surface-line bg-surface p-3 text-ui-base text-ink">
        Schedule notices need a database update; ask the owner. Until then crews get the calendar invite email for each change.
      </p>
    )
  // Its place is kept while it loads, so nothing moves when it arrives.
  if (!loaded) return <span aria-hidden="true" data-secondary className="min-h-tap w-[5.75rem] 2xl:w-40" />
  if (!crews.length) return null
  // Only what will actually send is counted and listed to send; a crew with no way to reach it is shown apart.
  const sendable = crews.filter((c) => c.channel)
  const stuck = crews.filter((c) => !c.channel)
  // Counted from the same lines the list shows (one per change), never the number of crews.
  const changes = sendable.reduce((a, c) => a + c.items.length, 0)
  const stuckChanges = stuck.reduce((a, c) => a + c.items.length, 0)
  const lines = (c: Crew) => <ul className="my-1 text-ui-sm text-ink">{c.items.map((i) => <li key={i.id}>{i.line}</li>)}</ul>
  const spoken = ['Send schedule', sendable.length ? `${changes} to send` : null, stuck.length ? `${stuckChanges} can’t send` : null].filter(Boolean).join(', ')
  return (
    <>
      <Button variant="secondary" data-secondary className="px-3" aria-label={spoken} aria-haspopup="dialog" onClick={() => { setOpen(true); void load() }}>
        {/* The word "schedule" only where the whole toolbar fits one row with it. */}
        <span>Send<span className="hidden 2xl:inline"> schedule</span></span>
        {sendable.length ? <span /* ui-ok: count badge */ className="sched-num rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900">{changes}</span> : null}
        {stuck.length ? <span /* ui-ok: cannot-send count badge */ title={`${stuckChanges} can’t send`} className="sched-num rounded-full bg-amber-100 px-2 text-ui-sm font-bold text-amber-900">⚠ {stuckChanges}</span> : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Send schedule" showClose>
          <p className="sched-num text-ui-base font-semibold text-ink">
            {[sendable.length ? `${changes} to send for ${sendable.length} crew${sendable.length === 1 ? '' : 's'}` : null, stuck.length ? `${stuckChanges} can’t send` : null].filter(Boolean).join(' · ')}
          </p>
          <div className="space-y-3">
            {sendable.map((c) => (
              <div key={c.subId} className="border-t border-surface-line pt-2">
                <p className="text-ui-base font-semibold text-ink">{c.name}</p>
                <p className="break-words text-ui-sm text-ink">{c.channel === 'text' ? 'Text' : 'Email'} to {c.to}</p>
                {lines(c)}
                <Button variant={sendable.length === 1 ? 'primary' : 'secondary'} className="h-auto whitespace-normal py-2" onClick={() => void send([c])} disabled={busy}>Send to {c.name}</Button>
              </div>
            ))}
            {stuck.map((c) => (
              <div key={c.subId} data-testid="cant-send" className="border-t border-surface-line pt-2">
                <p className="text-ui-base font-semibold text-ink">{c.name}</p>
                <p className="text-ui-sm font-semibold text-amber-900">Can’t send – no email on file</p>
                {lines(c)}
              </div>
            ))}
          </div>
          {sendable.length > 1 && <Button className="shrink-0" onClick={() => void send(sendable)} disabled={busy}>Send to all {sendable.length} crews</Button>}
        </DialogContent>
      </Dialog>
    </>
  )
}
