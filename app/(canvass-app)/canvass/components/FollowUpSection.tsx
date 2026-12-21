'use client'

import { useEffect, useRef, useState } from 'react'

import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { dueTimeLabel } from '@/lib/reminder-time'

/**
 * "Follow up" on a saved canvass pin (lib/pin-follow-up.ts behind /api/canvass/follow-ups). Quick choices (tomorrow morning /
 * evening, in 3 days) or a picked day + time, an optional short note, Save → a timed task for the rep that lands on their own
 * Google / Outlook calendar. Lists the pin's open follow-ups (once tasks can link to pins) with Done.
 * Shows nothing for an unsaved pin, offline, or when the company has Tasks or door knocking off. Picking "Go Back" opens the
 * chooser (never required). Double tap: a ref is armed before the first await, and the server answers a repeat with the same task.
 */
type Preset = { key: string; label: string; dueOn: string; dueTime: string }
type FollowUp = { id: string; body: string; dueOn: string; dueTime: string | null; assigneeName: string | null; mine: boolean }
type Setup = { enabled: boolean; today?: string; presets?: Preset[]; linkReady?: boolean; followUps: FollowUp[] }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function dayLabel(ymd: string, today: string | undefined): string {
  if (today && ymd === today) return 'Today'
  const d = new Date(`${ymd}T12:00:00Z`)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

export default function FollowUpSection({ leadId, disposition, savedDisposition, isOnline }: { leadId: string | null | undefined; disposition: string; savedDisposition?: string | null; isOnline: boolean }) {
  // Tasks + door knocking from the shared, cached feature map (no extra request when the company has Tasks off).
  const features = useOrgFeatures()
  const usable = !!leadId && UUID_RE.test(leadId) && isOnline && features.reminders && features.canvassing
  const [setup, setSetup] = useState<Setup | null>(null)
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<string>('')
  const [day, setDay] = useState('')
  const [time, setTime] = useState('17:30')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const lock = useRef(false)

  const load = useRef<() => void>(() => undefined)
  load.current = () => {
    if (!usable) return
    void fetch(`/api/canvass/follow-ups?leadId=${encodeURIComponent(leadId as string)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Setup | null) => { if (d) setSetup(d) })
      .catch(() => null)
  }
  useEffect(() => { load.current() }, [leadId, usable])

  // "Go Back" picked now (not the pin's saved result): open the chooser gently.
  useEffect(() => {
    if (disposition === 'go_back' && savedDisposition !== 'go_back') setOpen(true)
  }, [disposition, savedDisposition])

  if (!usable || !setup?.enabled) return null
  const presets = setup.presets ?? []
  const chosen = pick === 'custom' ? (day && time ? { dueOn: day, dueTime: time } : null) : presets.find((p) => p.key === pick) ?? null

  async function save() {
    if (lock.current || !chosen) return
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/canvass/follow-ups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leadId, dueOn: chosen.dueOn, dueTime: chosen.dueTime, note }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) {
        setError(typeof d.error === 'string' ? d.error : 'Could not save the follow-up. Try again.')
        return
      }
      setSaved(`${dayLabel(chosen.dueOn, setup?.today)} at ${dueTimeLabel(chosen.dueTime)}`)
      setOpen(false)
      setPick('')
      setNote('')
      load.current()
    } catch {
      setError('No connection. Try again.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  async function markDone(id: string) {
    if (lock.current) return
    lock.current = true
    try {
      const r = await fetch(`/api/reminders/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) })
      if (r.ok) setSetup((s) => (s ? { ...s, followUps: s.followUps.filter((f) => f.id !== id) } : s))
      else setError('Could not mark it done. Try again.')
    } catch {
      setError('No connection. Try again.')
    } finally {
      lock.current = false
    }
  }

  const chip = (active: boolean) =>
    `min-h-[44px] rounded-xl border-2 px-3 text-left text-base font-medium text-gray-900 ${active ? 'border-indigo-600 bg-indigo-50' : 'border-gray-300 bg-white'}`

  return (
    <div className="border-t pt-4 space-y-3" data-testid="pin-follow-up">
      {setup.followUps.length > 0 ? (
        <ul className="space-y-2">
          {setup.followUps.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 rounded-xl border border-gray-300 bg-white px-3 py-2">
              <div className="min-w-0 text-gray-900">
                <p className="text-sm font-semibold">{dayLabel(f.dueOn, setup.today)}{f.dueTime ? ` · ${dueTimeLabel(f.dueTime)}` : ''}{f.mine ? '' : f.assigneeName ? ` · ${f.assigneeName}` : ''}</p>
                <p className="truncate text-sm">{f.body.replace(/^Follow up: [^—]*(— )?/, '') || 'Follow up'}</p>
              </div>
              <button type="button" onClick={() => void markDone(f.id)} className="min-h-[44px] shrink-0 rounded-lg border-2 border-gray-400 bg-white px-3 text-sm font-semibold text-gray-900">
                Done
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {saved && !open ? <p className="text-sm font-medium text-green-800" role="status">Follow-up set for {saved}. It’s in your Tasks and calendar.</p> : null}

      {!open ? (
        <button type="button" onClick={() => { setOpen(true); setSaved(null) }} className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl border-2 border-gray-300 bg-white px-4 text-base font-semibold text-gray-900">
          <span aria-hidden>⏰</span> Follow up
        </button>
      ) : (
        <div className="space-y-3 rounded-xl border-2 border-indigo-600 bg-white p-3">
          <div className="flex items-center justify-between">
            <p className="text-base font-semibold text-gray-900">Come back when?</p>
            <button type="button" onClick={() => setOpen(false)} className="min-h-[44px] px-2 text-sm font-medium text-gray-900 underline">Close</button>
          </div>
          <div className="grid grid-cols-1 gap-2">
            {presets.map((p) => (
              <button key={p.key} type="button" onClick={() => setPick(p.key)} className={chip(pick === p.key)} aria-pressed={pick === p.key}>
                {p.label}
              </button>
            ))}
            <button type="button" onClick={() => { setPick('custom'); if (!day && setup.today) setDay(setup.today) }} className={chip(pick === 'custom')} aria-pressed={pick === 'custom'}>
              Pick day and time
            </button>
          </div>
          {pick === 'custom' ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm font-medium text-gray-900">
                Day
                <input type="date" value={day} min={setup.today} onChange={(e) => setDay(e.target.value)} className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-2 text-base text-gray-900" />
              </label>
              <label className="text-sm font-medium text-gray-900">
                Time
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-2 text-base text-gray-900" />
              </label>
            </div>
          ) : null}
          <label className="block text-sm font-medium text-gray-900">
            Note (optional)
            <input
              type="text"
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
              // The pin modal is a <form>: Enter here must never save the pin.
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save() } }}
              placeholder="e.g. come back after 5"
              className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-base text-gray-900 placeholder:text-gray-600"
            />
          </label>
          {error ? <p className="text-sm font-medium text-red-800" role="alert">{error}</p> : null}
          <button type="button" disabled={!chosen || busy} onClick={() => void save()} className={`min-h-[52px] w-full rounded-xl text-base font-semibold ${!chosen || busy ? 'bg-gray-300 text-gray-900' : 'bg-indigo-600 text-white'}`}>
            {busy ? 'Saving…' : 'Save follow-up'}
          </button>
        </div>
      )}
    </div>
  )
}
