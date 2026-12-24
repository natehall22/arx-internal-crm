'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import type { LimitKey, LimitTrade, WeatherLimits } from '@/lib/weather-work'

const CHECK = 'h-5 w-5 shrink-0 accent-[var(--theme-accent-ink,#6a6119)]'
const FIELD = 'min-h-tap rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink'
const hourWords = (h: number) => (h === 0 || h === 24 ? 'midnight' : h === 12 ? 'noon' : h < 12 ? `${h} AM` : `${h - 12} PM`)

type Draft = Record<'pct' | 'mph' | 'warnF' | 'strongF', string>
const draftOf = (l: WeatherLimits): Draft => ({ pct: String(l.rain.pct), mph: String(l.wind.mph), warnF: String(l.cold.warnF), strongF: String(l.cold.strongF) })
/** An emptied box is refused by the server, never saved as 0. */
const whole = (v: string) => (v.trim() === '' ? null : Number(v))

/** Settings → Crews & subcontractors: when the Weather and work card warns. Owners and admins (the route decides; others see nothing). */
export default function WeatherLimitsCard() {
  const [state, setState] = React.useState<{ limits: WeatherLimits; trades: LimitTrade[] } | null>(null)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    let live = true
    void (async () => {
      try {
        const res = await fetch('/api/admin/weather-limits', { cache: 'no-store', credentials: 'same-origin' })
        if (res.status === 401 || res.status === 403) return
        const body = (await res.json()) as { limits: WeatherLimits; trades: LimitTrade[] }
        if (!res.ok || !body.limits) throw new Error('bad')
        if (live) {
          setState(body)
          setDraft(draftOf(body.limits))
        }
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => {
      live = false
    }
  }, [])

  if (failed) return <p role="status" className="mb-6 rounded-ui border border-surface-line bg-surface p-4 text-ui-base font-semibold text-ink">Weather warnings couldn’t load.</p>
  if (!state || !draft) return null
  const { limits, trades } = state
  const change = (next: WeatherLimits) => setState({ limits: next, trades })
  const set = <K extends LimitKey>(key: K, patch: Partial<WeatherLimits[K]>) => change({ ...limits, [key]: { ...limits[key], ...patch } })

  const save = async () => {
    setSaving(true)
    try {
      const body = {
        rain: { ...limits.rain, pct: whole(draft.pct) },
        wind: { ...limits.wind, mph: whole(draft.mph) },
        cold: { ...limits.cold, warnF: whole(draft.warnF), strongF: whole(draft.strongF) },
        hours: limits.hours,
      }
      const res = await fetch('/api/admin/weather-limits', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const out = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) return void toast.error(out?.error ?? 'Could not save')
      toast.success('Saved')
    } catch {
      toast.error('Could not save')
    } finally {
      setSaving(false)
    }
  }

  const number = (key: keyof Draft, label: string, unit: string) => (
    <label className="flex items-center gap-2 text-ui-base text-ink">
      <span>{label}</span>
      <input aria-label={`${label} (${unit})`} type="number" inputMode="numeric" value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} className={`${FIELD} w-24`} />
      <span>{unit}</span>
    </label>
  )

  const rule = (key: LimitKey, title: string, body: React.ReactNode) => (
    <fieldset className="mt-4 border-t border-surface-line pt-3">
      <legend className="sr-only">{title}</legend>
      <label className="flex min-h-tap items-center gap-3 text-ui-base font-semibold text-ink">
        <input type="checkbox" checked={limits[key].on} onChange={(e) => set(key, { on: e.target.checked })} className={CHECK} />
        {title}
      </label>
      {limits[key].on ? (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{body}</div>
          <p className="mt-2 text-ui-sm font-semibold text-ink">Warn for:</p>
          <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label={`${title}: which work`}>
            {trades.map((t) => {
              const on = limits[key].trades.includes(t.slug)
              return (
                <label key={t.slug} className={`flex min-h-tap max-w-full items-center gap-2 rounded-ui border px-3 text-ui-sm text-ink ${on ? 'border-accent bg-accent-soft font-semibold' : 'border-surface-line bg-surface'}`}>
                  <input type="checkbox" checked={on} onChange={() => set(key, { trades: on ? limits[key].trades.filter((s) => s !== t.slug) : [...limits[key].trades, t.slug] })} className={CHECK} />
                  <span className="break-words text-ink">{t.label}</span>
                </label>
              )
            })}
          </div>
          {limits[key].trades.length === 0 ? <p className="mt-1 text-ui-sm text-ink">No work picked, so this never warns.</p> : null}
        </>
      ) : null}
    </fieldset>
  )

  const hour = (label: string, value: number, options: number[], onPick: (h: number) => void) => (
    <select aria-label={label} value={value} onChange={(e) => onPick(Number(e.target.value))} className={`${FIELD} min-w-0 flex-1 sm:w-32 sm:flex-none`}>
      {options.map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}
    </select>
  )

  return (
    <section id="weather-warnings" className="mb-6 rounded-ui border border-surface-line bg-surface p-4 text-ink" aria-labelledby="weather-limits-heading">
      <h2 id="weather-limits-heading" className="text-ui-lg font-semibold text-ink">Weather warnings</h2>
      <p className="mt-1 text-ui-sm text-ink">Warns on Today and the Schedule. It never moves a job or messages a customer.</p>
      {rule('rain', 'Rain', number('pct', 'Chance of rain at least', '%'))}
      {rule('wind', 'Wind', (
        <>
          <select aria-label="Which wind" value={limits.wind.measure} onChange={(e) => set('wind', { measure: e.target.value === 'gust' ? 'gust' : 'wind' })} className={FIELD}>
            <option value="gust">Gusts</option>
            <option value="wind">Steady wind</option>
          </select>
          {number('mph', 'at least', 'mph')}
        </>
      ))}
      {rule('cold', 'Cold', (
        <>
          {number('strongF', 'Warn when the day never gets above', '°F')}
          {number('warnF', 'Say “Cool” when it never gets above', '°F')}
          <p className="basis-full text-ui-sm text-ink">Uses the day’s high in working hours. “Cool” is a quiet note, not a warning.</p>
        </>
      ))}
      <div className="mt-4 border-t border-surface-line pt-3">
        <p className="text-ui-base font-semibold text-ink">Working hours</p>
        <p className="text-ui-sm text-ink">Weather outside these hours doesn’t warn.</p>
        <div className="mt-2 flex items-center gap-2">
          {hour('Work starts', limits.hours.start, [4, 5, 6, 7, 8, 9, 10], (start) => change({ ...limits, hours: { ...limits.hours, start } }))}
          <span className="text-ui-base text-ink">to</span>
          {hour('Work ends', limits.hours.end, [14, 15, 16, 17, 18, 19, 20, 21], (end) => change({ ...limits, hours: { ...limits.hours, end } }))}
        </div>
      </div>
      <Button className="mt-4" onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
    </section>
  )
}
