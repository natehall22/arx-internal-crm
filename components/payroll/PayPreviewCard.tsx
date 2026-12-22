'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import type { PayWeekPerson } from '@/lib/payroll-pay-week'
import { payPreviewVersion, personPreviewStatus, previewPeople, scheduleWords, type PayPreviewState, type PersonPreviewStatus } from '@/lib/payroll-pay-preview'

const API = '/api/admin/payroll/pay-week/previews'
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`

function statusWords(s: PersonPreviewStatus): string {
  switch (s.kind) {
    case 'sent':
      return `Preview sent${s.atWords ? ` ${s.atWords}` : ''}`
    case 'changed':
      return 'Changed since preview'
    case 'sending':
      return 'Sending…'
    case 'failed':
      return "Couldn't send"
    case 'no_email':
      return 'No email'
    default:
      return 'Not sent'
  }
}

/**
 * Pay this week, before approval: "Send pay previews" (each person gets only their own pay + pay sheet), one line of counts, and a
 * per-person list folded away (no long scroll). Each person's status compares their CURRENT pay (payPreviewVersion over the week this
 * screen already has) with what was sent. Owners also set "Send automatically on <day> at <time>". Server: lib/payroll-pay-preview-email.ts.
 */
export default function PayPreviewCard({ periodId, people, refreshKey }: { periodId: string; people: PayWeekPerson[]; refreshKey: string }) {
  const [state, setState] = React.useState<PayPreviewState | null>(null)
  const [sending, setSending] = React.useState(false)
  const sendingRef = React.useRef(false)
  const [editing, setEditing] = React.useState(false)

  const load = React.useCallback(async () => {
    const r = await fetch(`${API}?period=${encodeURIComponent(periodId)}`, { cache: 'no-store' }).catch(() => null)
    const body = r ? await r.json().catch(() => null) : null
    if (r?.ok) setState((body?.state as PayPreviewState) ?? null)
  }, [periodId])
  React.useEffect(() => {
    void load()
  }, [load, refreshKey])

  const rows = React.useMemo(() => {
    if (!state) return []
    return previewPeople(people).map((p) => ({ p, status: personPreviewStatus(state, p.userId, payPreviewVersion(p)) }))
  }, [people, state])

  const send = async (userIds?: string[]) => {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ periodId, ...(userIds ? { userIds } : {}) }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || "Couldn't send the pay previews.")
      const noEmail = (body.people ?? []).filter((x: { status: string }) => x.status === 'no_email').length
      const parts = [`Sent ${body.sent}`]
      if (noEmail) parts.push(`${noEmail} with no email`)
      if (body.failed) parts.push(`${body.failed} couldn't send`)
      if (body.failed) toast.error(parts.join(' · '))
      else toast.success(parts.join(' · '))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      sendingRef.current = false
      setSending(false)
      await load()
    }
  }

  if (!state || rows.length === 0) return null
  const count = (k: PersonPreviewStatus['kind']) => rows.filter((r) => r.status.kind === k).length
  const toSend = rows.filter((r) => ['not_sent', 'changed', 'failed'].includes(r.status.kind)).length
  const summary = [
    count('sent') ? `${count('sent')} sent` : null,
    count('changed') ? `${count('changed')} changed since preview` : null,
    count('failed') ? `${count('failed')} couldn't send` : null,
    count('no_email') ? `${count('no_email')} no email` : null,
    count('not_sent') ? `${count('not_sent')} not sent` : null,
  ].filter(Boolean).join(' · ')

  return (
    <section aria-labelledby="preview-h" className="rounded-ui border border-surface-line bg-surface p-4 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="preview-h" className="text-ui-base font-semibold text-ink">Pay previews</h2>
        <Button variant="secondary" size="sm" loading={sending} disabled={toSend === 0} onClick={() => send()}>
          {toSend === 0 ? 'Previews up to date' : `Send pay previews (${toSend})`}
        </Button>
      </div>
      <p className="mt-1 text-ui-sm text-ink" role="status">{summary}</p>
      <p className="mt-1 text-ui-sm text-ink">
        {state.schedule.auto ? <>Sent automatically {scheduleWords(state.schedule)}.</> : <>Each person gets only their own pay and pay sheet.</>}{' '}
        {state.canEditSchedule ? (
          <button type="button" onClick={() => setEditing((v) => !v)} className="min-h-tap font-semibold text-brand-700 underline underline-offset-2">
            {state.schedule.auto ? 'Change' : 'Send automatically'}
          </button>
        ) : null}
      </p>
      {editing && state.canEditSchedule ? <ScheduleEditor state={state} onSaved={() => { setEditing(false); void load() }} /> : null}
      <details className="mt-2">
        <summary className="min-h-tap cursor-pointer py-2 text-ui-sm font-semibold text-ink">Who got what ({rows.length})</summary>
        <ul className="divide-y divide-surface-line">
          {rows.map(({ p, status }) => (
            <li key={p.userId} className="flex min-h-tap flex-wrap items-center justify-between gap-2 py-2">
              <span className="text-ui-base text-ink">{p.name}</span>
              <span className="flex items-center gap-2">
                <span className={status.kind === 'failed' || status.kind === 'no_email' ? 'text-ui-sm font-semibold text-danger' : 'text-ui-sm text-ink'}>{statusWords(status)}</span>
                {status.kind === 'no_email' ? <AddEmail userId={p.userId} onSaved={load} /> : null}
                {status.kind === 'changed' || status.kind === 'failed' || status.kind === 'not_sent' ? (
                  <Button variant="secondary" size="sm" disabled={sending} onClick={() => send([p.userId])}>{status.kind === 'changed' ? 'Send update' : 'Send'}</Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}

/** "Add email" for someone with none (fills a missing email only; changing one stays on the Users screen). */
function AddEmail({ userId, onSaved }: { userId: string; onSaved: () => Promise<void> }) {
  const [open, setOpen] = React.useState(false)
  const [email, setEmail] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  if (!open) return <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>Add email</Button>
  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const r = await fetch(API, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, email: email.trim() }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || 'Could not save')
      toast.success('Email added')
      setOpen(false)
      await onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Input type="email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@email.com" className="min-h-tap w-56" />
      <Button size="sm" loading={busy} disabled={!email.trim()} onClick={save}>Save</Button>
    </span>
  )
}

function ScheduleEditor({ state, onSaved }: { state: PayPreviewState; onSaved: () => void }) {
  const [weekday, setWeekday] = React.useState(state.schedule.weekday)
  const [hour, setHour] = React.useState(state.schedule.hour)
  const [busy, setBusy] = React.useState(false)
  const save = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      const r = await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto: on, weekday, hour }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || 'Could not save')
      toast.success(on ? 'Saved' : 'Turned off')
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-2 rounded-ui border border-surface-line p-3 text-ink">
      <p className="text-ui-sm text-ink">Previews for the week that just ended go out on (company time):</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="text-ui-sm text-ink">
          <span className="sr-only">Day</span>
          <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className="min-h-tap rounded-ui border border-surface-line bg-white px-2 text-ink">
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
        <label className="text-ui-sm text-ink">
          <span className="sr-only">Time</span>
          <select value={hour} onChange={(e) => setHour(Number(e.target.value))} className="min-h-tap rounded-ui border border-surface-line bg-white px-2 text-ink">
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </label>
        <Button size="sm" loading={busy} onClick={() => void save(true)}>Save</Button>
        {state.schedule.auto ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => void save(false)}>Turn off</Button> : null}
      </div>
    </div>
  )
}
