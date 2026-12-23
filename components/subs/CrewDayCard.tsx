'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** "Crew day (hours)": what Dispatch counts free and over against (lib/crew-day.ts). Owners change it. */
export default function CrewDayCard() {
  const [state, setState] = useState<{ hours: number; weekStartDay: number; linkGraceHours: number; noticeDelayMinutes: number; noticeWindowDays: number; dailyScheduleHour: number; pushQuietStart: number; pushQuietEnd: number; canChange: boolean } | null>(null)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/admin/crew-day', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { hours?: number; weekStartDay?: number; linkGraceHours?: number; noticeDelayMinutes?: number; noticeWindowDays?: number; dailyScheduleHour?: number; pushQuietStart?: number; pushQuietEnd?: number; canChange?: boolean } | null) => {
        if (typeof d?.hours !== 'number') return
        setState({ hours: d.hours, weekStartDay: typeof d.weekStartDay === 'number' ? d.weekStartDay : 1, linkGraceHours: typeof d.linkGraceHours === 'number' ? d.linkGraceHours : 2, noticeDelayMinutes: typeof d.noticeDelayMinutes === 'number' ? d.noticeDelayMinutes : 2, noticeWindowDays: typeof d.noticeWindowDays === 'number' ? d.noticeWindowDays : 7, dailyScheduleHour: typeof d.dailyScheduleHour === 'number' ? d.dailyScheduleHour : 6, pushQuietStart: typeof d.pushQuietStart === 'number' ? d.pushQuietStart : 21, pushQuietEnd: typeof d.pushQuietEnd === 'number' ? d.pushQuietEnd : 6, canChange: d.canChange === true })
        setValue(String(d.hours))
      })
      .catch(() => undefined)
  }, [])

  if (!state) return null

  const save = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/crew-day', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours: Number(value) }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Could not save. Try again.')
      setState({ ...state, hours: data.hours })
      toast.success('Saved')
    } catch {
      toast.error('Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const saveWeekStart = async (weekStartDay: number) => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/crew-day', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ weekStartDay }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Could not save. Try again.')
      setState({ ...state, weekStartDay })
      toast.success('Saved')
    } catch {
      toast.error('Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const saveLinkGrace = async (linkGraceHours: number) => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/crew-day', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linkGraceHours }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Could not save. Try again.')
      setState({ ...state, linkGraceHours })
      toast.success('Saved')
    } catch {
      toast.error('Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }
  const saveNotice = async (patch: { noticeDelayMinutes?: number; noticeWindowDays?: number; dailyScheduleHour?: number; pushQuietStart?: number; pushQuietEnd?: number }) => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/crew-day', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Could not save. Try again.')
      setState({ ...state, ...patch })
      toast.success('Saved')
    } catch {
      toast.error('Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }
  const windowWords = (d: number) => (d === 0 ? 'Today only' : `Today and the next ${d} days`)
  const hourWords = (h: number) => (h < 0 ? 'Off' : `${h % 12 || 12}:00 ${h < 12 ? 'am' : 'pm'}`)
  const delayWords = (m: number) => `${m} minute${m === 1 ? '' : 's'} after the last change`
  const graceWords = (h: number) => (h === 0 ? 'Right away' : `${h} hour${h === 1 ? '' : 's'} after it’s done`)

  return (
    <section className="mb-6 rounded-ui border border-surface-line bg-surface p-4 text-ink" aria-labelledby="crew-day-heading">
      <h2 id="crew-day-heading" className="text-ui-lg font-semibold text-ink">Crew day (hours)</h2>
      <p className="mt-1 text-ui-sm text-ink">The Schedule (Day, Week, Month) shows free and over time against this.</p>
      {state.canChange ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input aria-label="Crew day (hours)" type="number" inputMode="decimal" min={1} max={24} step={0.5} value={value} onChange={(e) => setValue(e.target.value)} className="min-h-tap w-28 rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink" />
          <Button onClick={save} disabled={saving || value === '' || Number(value) === state.hours}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      ) : (
        <p className="mt-2 text-ui-base font-semibold text-ink">{state.hours} hours. Only an owner can change this.</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="schedule-week-start">Schedule week starts on</label>
      {state.canChange ? (
        <select id="schedule-week-start" value={state.weekStartDay} disabled={saving} onChange={(e) => void saveWeekStart(Number(e.target.value))} className="mt-1 min-h-tap w-48 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
          {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
        </select>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{WEEKDAYS[state.weekStartDay]}</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="crew-link-grace">Crew and sub links close</label>
      <p className="mt-1 text-ui-sm text-ink">When a job or stop is done, its crew links stop showing the address, notes and photos.</p>
      {state.canChange ? (
        <select id="crew-link-grace" value={state.linkGraceHours} disabled={saving} onChange={(e) => void saveLinkGrace(Number(e.target.value))} className="mt-1 min-h-tap w-64 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
          {Array.from(new Set([0, 1, 2, 4, 8, 12, 24, 48, 72, state.linkGraceHours])).sort((a, b) => a - b).map((h) => <option key={h} value={h}>{graceWords(h)}</option>)}
        </select>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{graceWords(state.linkGraceHours)}</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="crew-notice-delay">Tell crews about schedule changes</label>
      <p className="mt-1 text-ui-sm text-ink">App alerts wait this long, so an undo sends nothing. Crews without the app are only told when you tap Send schedule.</p>
      {state.canChange ? (
        <select id="crew-notice-delay" value={state.noticeDelayMinutes} disabled={saving} onChange={(e) => void saveNotice({ noticeDelayMinutes: Number(e.target.value) })} className="mt-1 min-h-tap w-64 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
          {Array.from(new Set([1, 2, 5, 10, 15, 30, 60, state.noticeDelayMinutes])).sort((a, b) => a - b).map((m) => <option key={m} value={m}>{delayWords(m)}</option>)}
        </select>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{delayWords(state.noticeDelayMinutes)}</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="crew-notice-window">Push alerts for work</label>
      {state.canChange ? (
        <select id="crew-notice-window" value={state.noticeWindowDays} disabled={saving} onChange={(e) => void saveNotice({ noticeWindowDays: Number(e.target.value) })} className="mt-1 min-h-tap w-64 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
          {Array.from(new Set([0, 1, 3, 7, 14, 30, state.noticeWindowDays])).sort((a, b) => a - b).map((d) => <option key={d} value={d}>{windowWords(d)}</option>)}
        </select>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{windowWords(state.noticeWindowDays)}</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="crew-daily-hour">Daily schedule alert to crews</label>
      {state.canChange ? (
        <select id="crew-daily-hour" value={state.dailyScheduleHour} disabled={saving} onChange={(e) => void saveNotice({ dailyScheduleHour: Number(e.target.value) })} className="mt-1 min-h-tap w-64 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
          {[-1, 4, 5, 6, 7, 8, 9].map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}
        </select>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{hourWords(state.dailyScheduleHour)}</p>
      )}
      <label className="mt-4 block text-ui-base font-semibold text-ink" htmlFor="crew-quiet-start">No push alerts at night</label>
      <p className="mt-1 text-ui-sm text-ink">Changes made in these hours wait for the daily schedule alert.</p>
      {state.canChange ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <select id="crew-quiet-start" aria-label="Quiet from" value={state.pushQuietStart} disabled={saving} onChange={(e) => void saveNotice({ pushQuietStart: Number(e.target.value) })} className="min-h-tap w-40 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
            {[-1, 18, 19, 20, 21, 22, 23].map((h) => <option key={h} value={h}>{h < 0 ? 'Off' : `From ${hourWords(h)}`}</option>)}
          </select>
          {state.pushQuietStart >= 0 ? (
            <select aria-label="Quiet until" value={state.pushQuietEnd} disabled={saving} onChange={(e) => void saveNotice({ pushQuietEnd: Number(e.target.value) })} className="min-h-tap w-40 max-w-full rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink">
              {[4, 5, 6, 7, 8].map((h) => <option key={h} value={h}>{`Until ${hourWords(h)}`}</option>)}
            </select>
          ) : null}
        </div>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{state.pushQuietStart < 0 ? 'Off' : `${hourWords(state.pushQuietStart)} to ${hourWords(state.pushQuietEnd)}`}</p>
      )}
    </section>
  )
}
