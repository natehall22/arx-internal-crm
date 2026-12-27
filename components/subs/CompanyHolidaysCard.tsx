'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { FEDERAL_HOLIDAY_KEYS, MAX_EXTRA_HOLIDAYS, type CompanyHolidaySettings } from '@/lib/company-holidays'

/**
 * Company holidays (lib/company-holidays.ts): every US federal holiday to start with; owners turn any off and add their own days.
 * The Schedule shades these days and asks before a job is booked on one. Everyone who sees Crews & subcontractors can read it.
 */
export default function CompanyHolidaysCard() {
  const [state, setState] = useState<{ holidays: CompanyHolidaySettings; canChange: boolean } | null>(null)
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/admin/crew-day', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { holidays?: CompanyHolidaySettings; canChange?: boolean } | null) => {
        if (!d) return
        setState({ holidays: d.holidays ?? { off: [], extra: [] }, canChange: d.canChange === true })
      })
      .catch(() => undefined)
  }, [])

  if (!state) return null
  const { holidays, canChange } = state

  const save = async (next: CompanyHolidaySettings): Promise<boolean> => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/crew-day', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ holidays: next }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Could not save. Try again.')
        return false
      }
      setState({ ...state, holidays: next })
      toast.success('Saved')
      return true
    } catch {
      toast.error('Could not save. Try again.')
      return false
    } finally {
      setSaving(false)
    }
  }
  const toggle = (key: string, on: boolean) => void save({ ...holidays, off: on ? holidays.off.filter((k) => k !== key) : [...holidays.off, key] })
  const add = async () => {
    if (!date || !name.trim()) return
    if (await save({ ...holidays, extra: [...holidays.extra.filter((e) => e.date !== date), { date, name: name.trim() }].sort((a, b) => a.date.localeCompare(b.date)) })) {
      setDate('')
      setName('')
    }
  }
  const dateWords = (ymd: string) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))

  return (
    <section className="mb-6 rounded-ui border border-surface-line bg-surface p-4 text-ink" aria-labelledby="company-holidays-heading">
      <h2 id="company-holidays-heading" className="text-ui-lg font-semibold text-ink">Company holidays</h2>
      <p className="mt-1 text-ui-sm text-ink">The Schedule shades these days and asks before a job is booked on one.</p>
      <fieldset className="mt-3">
        <legend className="text-ui-base font-semibold text-ink">US federal holidays</legend>
        <ul className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
          {FEDERAL_HOLIDAY_KEYS.map((h) => {
            const on = !holidays.off.includes(h.key)
            return (
              <li key={h.key}>
                <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                  <input type="checkbox" checked={on} disabled={!canChange || saving} onChange={(e) => toggle(h.key, e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-700" />
                  {h.name}
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>
      <h3 className="mt-4 text-ui-base font-semibold text-ink">Your own days off</h3>
      {holidays.extra.length === 0 ? <p className="mt-1 text-ui-sm text-ink">None yet.</p> : null}
      <ul className="mt-1 flex flex-col gap-1">
        {holidays.extra.map((e) => (
          <li key={e.date} className="flex flex-wrap items-center justify-between gap-2 text-ui-base text-ink">
            <span className="min-w-0 break-words">
              <span className="font-semibold">{e.name}</span> · {dateWords(e.date)}
            </span>
            {canChange ? (
              <Button variant="secondary" disabled={saving} onClick={() => void save({ ...holidays, extra: holidays.extra.filter((x) => x.date !== e.date) })}>
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canChange && holidays.extra.length < MAX_EXTRA_HOLIDAYS ? (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="flex flex-col text-ui-sm font-semibold text-ink">
            Day
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 min-h-tap rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink" />
          </label>
          <label className="flex min-w-0 flex-1 flex-col text-ui-sm font-semibold text-ink">
            Name
            <input type="text" value={name} maxLength={60} placeholder="Company picnic" onChange={(e) => setName(e.target.value)} className="mt-1 min-h-tap min-w-0 rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink" />
          </label>
          <Button onClick={() => void add()} disabled={saving || !date || !name.trim()}>Add day</Button>
        </div>
      ) : null}
      {!canChange ? <p className="mt-2 text-ui-sm text-ink">Only an owner can change these.</p> : null}
    </section>
  )
}
