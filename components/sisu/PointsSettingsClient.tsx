'use client'

import { useRef, useState } from 'react'

import { card, input, linkBtn, primaryBtn, pts } from '@/components/sisu/store-shared'
import { Checkbox } from '@/components/ui/checkbox'
import { toast } from '@/components/ui/toast'
import { RANK_METRICS, type RankMetric } from '@/lib/reporting/rankings'
import { FOCUS_TIMES, shortDay, timesWord } from '@/lib/sisu-work-points'
import type { PointsSettings } from '@/lib/sisu-work-points-db'

type Boxes = Record<RankMetric, string>
const toBoxes = (v: Record<RankMetric, number>): Boxes => Object.fromEntries(RANK_METRICS.map((m) => [m, String(v[m])])) as Boxes
/** An example week, so an owner can price prizes against it. Not anyone's real numbers. */
const EXAMPLE_WEEK: Record<RankMetric, number> = { doors: 300, contacts: 50, set: 5, sat: 3, sales: 1 }

/** Owner / admin: what each action is worth and the focus. Every rule is checked again on the server. */
export default function PointsSettingsClient({ initial }: { initial: PointsSettings }) {
  const [data, setData] = useState(initial)
  const [on, setOn] = useState(initial.on)
  const [values, setValues] = useState(toBoxes(initial.values))
  const [caps, setCaps] = useState(toBoxes(initial.caps))
  const [metrics, setMetrics] = useState<RankMetric[]>([])
  const [times, setTimes] = useState('2')
  const [startsOn, setStartsOn] = useState(initial.today)
  const [endsOn, setEndsOn] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  const send = async (body: Record<string, unknown>, said: string) => {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    try {
      const res = await fetch('/api/sisu/points', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, version: data.version }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(json.error || 'Not saved. Try again.')
        return
      }
      if (json.settings) {
        const s = json.settings as PointsSettings
        setData(s)
        if (body.action === 'set_focus') {
          setMetrics([])
          setTimes('2')
          setStartsOn(s.today)
          setEndsOn('')
        }
      }
      toast(said)
    } catch {
      toast.error('No answer. Check your signal and try again.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const example = data.metrics.reduce((sum, m) => sum + (Number(values[m]) || 0) * EXAMPLE_WEEK[m], 0)
  // What one person makes on a day that hits every limit: a prize that costs less can be had in a day.
  const fullDay = on ? data.metrics.reduce((sum, m) => sum + (Number(values[m]) || 0) * (Number(caps[m]) || 0), 0) : 0
  const cheap = data.prizes.filter((p) => p.points < fullDay)
  const label = 'text-sm font-semibold text-ink'

  return (
    <div className="max-w-2xl space-y-4">
      {!data.ready ? <p className={`${card} text-base text-ink`}>{data.message}</p> : null}

      {data.lateSince ? <p role="alert" className={`${card} text-base font-semibold text-ink`}>Points not added since {data.lateSince}. It is tried again every hour. Days older than two weeks are not added later.</p> : null}

      <form className={`${card} text-ink`} aria-label="Points for work" onSubmit={(e) => { e.preventDefault(); void send({ action: 'save_values', on, values, caps }, on ? 'Saved. It counts from now.' : 'Saved. Points for work are off.') }}>
        <h2 className="text-lg font-bold">Points for work</h2>
        <p className="text-base">Everyone on the Sisu boards earns these. Owners, admins and office staff do not.</p>
        <label className="mt-2 flex min-h-[44px] items-center gap-3 text-base font-semibold">
          <Checkbox checked={on} onChange={(e) => setOn(e.target.checked)} />
          Give points for work
        </label>
        <ul className="mt-1 divide-y divide-surface-line">
          {data.metrics.map((m) => (
            <li key={m} className="grid grid-cols-2 gap-x-3 py-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem] sm:items-end">
              <p className="col-span-2 text-base font-semibold sm:col-span-1 sm:pb-2.5">{data.words[m].one}</p>
              <label className={label}>Points<input className={input} inputMode="numeric" aria-label={`${data.words[m].one}: points`} value={values[m]} onChange={(e) => setValues({ ...values, [m]: e.target.value })} /></label>
              <label className={label}>Most per day<input className={input} inputMode="numeric" aria-label={`${data.words[m].one}: most per day`} value={caps[m]} onChange={(e) => setCaps({ ...caps, [m]: e.target.value })} /></label>
            </li>
          ))}
        </ul>
        {data.noSat ? <p className="mb-2 text-base">{data.noSat}</p> : null}
        <p className="text-base">0 points earns nothing. A sale pays both the person who set it and the person who sold it.</p>
        <p className="mt-2 text-base">Example week ({data.metrics.map((m) => `${EXAMPLE_WEEK[m]} ${EXAMPLE_WEEK[m] === 1 ? data.words[m].one.toLowerCase() : data.words[m].many}`).join(', ')}): <span className="font-bold tabular-nums">{pts(example)} points</span>. Price your prizes against that.</p>
        {cheap.length > 0 ? (
          <div className="mt-2 rounded-ui border border-surface-line bg-surface-subtle p-3 text-base">
            <p className="font-semibold">A busy day can earn {pts(fullDay)} points.</p>
            {cheap.slice(0, 5).map((p, i) => <p key={i} className="break-words">{p.name}, {pts(p.points)} points: less than one busy day.</p>)}
            {cheap.length > 5 ? <p>And {cheap.length - 5} more.</p> : null}
          </div>
        ) : null}
        <p className="mt-2 text-base">Points are added {data.waitDays} full days after the work. After that nothing is taken back on its own; the owner can adjust a person&apos;s points in Manage store.</p>
        <button type="submit" disabled={saving || !data.ready} className={`${primaryBtn} mt-3 w-full sm:w-auto`}>{saving ? 'Saving…' : 'Save points'}</button>
      </form>

      {data.on && data.ready ? (
        <form className={`${card} text-ink`} aria-label="Focus" onSubmit={(e) => { e.preventDefault(); void send({ action: 'set_focus', metrics, times: Number(times), startsOn, endsOn }, 'Focus saved') }}>
          <h2 className="text-lg font-bold">Focus</h2>
          <p className="text-base">Make something worth more for some days. It ends by itself. You can line up the next one now.</p>
          {data.focuses.length > 0 ? (
            <ul className="mt-2 divide-y divide-surface-line">
              {data.focuses.map((f) => (
                <li key={`${f.startsOn}|${f.endsOn}|${f.metrics.join()}`} className="flex items-center justify-between gap-3 py-2">
                  <p className="min-w-0 break-words text-base"><span className="font-semibold">{f.live ? 'On now' : `Starts ${shortDay(f.startsOn)}`}:</span> {f.text}</p>
                  <button type="button" disabled={saving} className={`${linkBtn} shrink-0`} onClick={() => void send({ action: 'end_focus', metrics: f.metrics, startsOn: f.startsOn, endsOn: f.endsOn }, f.live ? 'Focus ended' : 'Focus removed')}>{f.live ? 'End now' : 'Remove'}</button>
                </li>
              ))}
            </ul>
          ) : null}
          <fieldset className="mt-2">
            <legend className={label}>What to focus on</legend>
            {data.metrics.filter((m) => data.values[m] > 0).map((m) => (
              <label key={m} className="flex min-h-[44px] items-center gap-3 text-base">
                <Checkbox checked={metrics.includes(m)} onChange={(e) => setMetrics(e.target.checked ? [...metrics, m] : metrics.filter((x) => x !== m))} />
                {data.words[m].one}
              </label>
            ))}
          </fieldset>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className={label}>Worth<select className={input} value={times} onChange={(e) => setTimes(e.target.value)}>{FOCUS_TIMES.map((n) => <option key={n} value={n}>{timesWord(n)}</option>)}</select></label>
            <label className={label}>First day<input type="date" className={input} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
            <label className={label}>Last day<input type="date" className={input} min={data.today} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
          </div>
          <p className="mt-2 text-base">If it starts today, it counts from when you save.</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="submit" disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : 'Add focus'}</button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
