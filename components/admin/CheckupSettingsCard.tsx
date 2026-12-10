'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { NumberChips } from '@/components/ui/number-chips'
import { INSPECTION_CHIP_RULES, INSPECTION_PRESET_MONTHS, checkupExample, touchOptions } from '@/lib/checkups-settings-ui'
import { BOOKING_HORIZON_MAX, BOOKING_SLOT_MINUTES, DEFAULT_BOOKING_RULES, parseBookingRules, parseTouchEveryMonths, type BookingRules } from '@/lib/checkups-settings'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { ymdInZone } from '@/lib/service-plans'

type Settings = { enabled: boolean; inspectionMonths: number[]; touchEveryMonths: number; assigneeUserId: string | null; booking?: BookingRules; canEdit: boolean }
type Draft = { enabled: boolean; inspectionMonths: number[]; touchEveryMonths: number; assignee: string; booking: BookingRules }

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const BUFFER_CHOICES = [0, 15, 30, 45, 60, 90, 120]
const NOTICE_CHOICES = [
  { value: 0, label: 'Later today' },
  { value: 1, label: 'Tomorrow' },
  { value: 2, label: '2 days ahead' },
  { value: 3, label: '3 days ahead' },
  { value: 7, label: 'A week ahead' },
]
const LINK_DAY_CHOICES = [30, 60, 90, 180]
const HORIZON_CHOICES = [14, 21, 30, 45, 60].filter((n) => n <= BOOKING_HORIZON_MAX)
const withCurrent = (list: number[], v: number) => (list.includes(v) ? list : [...list, v].sort((a, b) => a - b))
const bookingKey = (b: BookingRules) => JSON.stringify(b)

const field = 'min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-base text-[#2c2c2a]'

function toDraft(s: Settings): Draft {
  return { enabled: s.enabled, inspectionMonths: [...s.inspectionMonths], touchEveryMonths: s.touchEveryMonths, assignee: s.assigneeUserId ?? '', booking: { ...(s.booking ?? DEFAULT_BOOKING_RULES), days: [...(s.booking ?? DEFAULT_BOOKING_RULES).days] } }
}

/**
 * Settings → Customer checkups card: on/off, when inspections fall due, how often to check in after that, and who handles them.
 * Only admins / owners can change it (PATCH /api/admin/settings `checkups`, sending only the keys that changed).
 */
export default function CheckupSettingsCard({ initial, users, timeZone = DEFAULT_TIMEZONE, terms = { job: 'Job', jobs: 'Jobs' } }: { initial: Settings; users: Array<{ id: string; name: string }>; timeZone?: string; terms?: { job: string; jobs: string } }) {
  const jobWord = terms.job.toLowerCase()
  const canEdit = initial.canEdit
  const [saved, setSaved] = useState<Draft>(toDraft(initial))
  const [draft, setDraft] = useState<Draft>(toDraft(initial))
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  function change(patch: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...patch }))
    setJustSaved(false)
  }

  const monthsChanged = draft.inspectionMonths.join(',') !== saved.inspectionMonths.join(',')
  const bookingChanged = bookingKey(draft.booking) !== bookingKey(saved.booking)
  const bookingCheck = parseBookingRules(draft.booking)
  const bookingError = 'error' in bookingCheck ? bookingCheck.error : null
  const dirty = draft.enabled !== saved.enabled || monthsChanged || draft.touchEveryMonths !== saved.touchEveryMonths || draft.assignee !== saved.assignee || bookingChanged
  // Turned on, it needs a person and at least one inspection (same as before); turned off, nothing else matters.
  const complete = draft.inspectionMonths.length > 0 && draft.assignee !== ''
  const canSave = canEdit && dirty && (!draft.enabled || complete) && !(bookingChanged && bookingError)

  async function save() {
    const patch: Record<string, unknown> = {}
    if (draft.enabled !== saved.enabled) patch.enabled = draft.enabled
    if (monthsChanged && draft.inspectionMonths.length > 0) patch.inspectionMonths = draft.inspectionMonths
    if (draft.touchEveryMonths !== saved.touchEveryMonths && parseTouchEveryMonths(draft.touchEveryMonths) != null) patch.touchEveryMonths = draft.touchEveryMonths
    if (draft.assignee !== saved.assignee && draft.assignee !== '') patch.assigneeUserId = draft.assignee
    if (bookingChanged && !bookingError) patch.booking = draft.booking
    if (Object.keys(patch).length === 0) return
    setSaving(true)
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'checkups', ...patch }) })
    setSaving(false)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(data.error || 'Could not save')
    // Only the keys sent were stored; anything held back (e.g. a blank person while turning off) keeps its stored value.
    setSaved((prev) => ({
      enabled: 'enabled' in patch ? draft.enabled : prev.enabled,
      inspectionMonths: 'inspectionMonths' in patch ? [...draft.inspectionMonths] : prev.inspectionMonths,
      touchEveryMonths: 'touchEveryMonths' in patch ? draft.touchEveryMonths : prev.touchEveryMonths,
      assignee: 'assigneeUserId' in patch ? draft.assignee : prev.assignee,
      booking: 'booking' in patch ? { ...draft.booking, days: [...draft.booking.days] } : prev.booking,
    }))
    setJustSaved(true)
  }

  const example = checkupExample(draft, ymdInZone(new Date(), timeZone), terms.job)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Customer checkups</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4 text-[#2c2c2a]">
          <label className="flex min-h-tap items-center justify-between gap-3">
            <span className="text-ui-lg font-bold">Customer checkups</span>
            <span className="flex items-center gap-2 text-ui-base font-semibold">
              {draft.enabled ? 'On' : 'Off'}
              <input type="checkbox" role="switch" aria-label="Customer checkups" className="h-7 w-7 shrink-0" checked={draft.enabled} disabled={!canEdit || saving} onChange={(e) => change({ enabled: e.target.checked })} />
            </span>
          </label>

          {!draft.enabled ? (
            <p className="text-ui-base">When on, every finished {jobWord} gets inspections at set months, then a call or text check-in. They show on {terms.jobs} → Checkups and in the morning email.</p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <p className="text-ui-sm font-semibold">Inspections, after the {jobWord} is finished</p>
                <NumberChips
                  values={draft.inspectionMonths}
                  onChange={(inspectionMonths) => change({ inspectionMonths })}
                  rules={INSPECTION_CHIP_RULES}
                  presets={INSPECTION_PRESET_MONTHS}
                  addLabel="+ Add inspection"
                  pickTitle="How many months after the install?"
                  listLabel="Inspections"
                  disabled={saving}
                  readOnly={!canEdit}
                />
              </div>

              <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                Then check in by call or text
                <select value={draft.touchEveryMonths} onChange={(e) => change({ touchEveryMonths: Number(e.target.value) })} disabled={!canEdit || saving} className={`${field} max-w-xs`}>
                  {touchOptions(draft.touchEveryMonths).map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                Who handles them
                <select value={draft.assignee} onChange={(e) => change({ assignee: e.target.value })} disabled={!canEdit || saving} className={`${field} max-w-xs`}>
                  <option value="">Pick a person</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
              </label>

              <p className="rounded-ui bg-surface-subtle p-3 text-ui-base" data-testid="checkup-example">{example}</p>

              <fieldset className="flex flex-col gap-3 rounded-ui border border-surface-line p-3" data-testid="checkup-booking-hours">
                <legend className="px-1 text-ui-base font-bold">Online booking hours</legend>
                <p className="text-ui-sm">Customers who get a booking link pick a time inside these hours. Busy times on the inspector’s calendar are never offered.</p>
                <div className="flex flex-col gap-1">
                  <span className="text-ui-sm font-semibold">Days</span>
                  <div className="flex flex-wrap gap-2">
                    {WEEKDAYS.map((w, i) => {
                      const on = draft.booking.days.includes(i)
                      return (
                        <button
                          key={w}
                          type="button"
                          aria-pressed={on}
                          disabled={!canEdit || saving}
                          onClick={() => change({ booking: { ...draft.booking, days: on ? draft.booking.days.filter((d) => d !== i) : [...draft.booking.days, i].sort((a, b) => a - b) } })}
                          className={`min-h-tap min-w-[3rem] rounded-ui border px-2 text-ui-base font-semibold ${on ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-surface-line bg-surface text-[#2c2c2a]'}`}
                        >
                          {w}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    First visit starts
                    <input type="time" step={900} value={draft.booking.start} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, start: e.target.value.slice(0, 5) } })} className={field} />
                  </label>
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    Last visit ends by
                    <input type="time" step={900} value={draft.booking.end} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, end: e.target.value.slice(0, 5) } })} className={field} />
                  </label>
                </div>
                <div className="flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    Visit length
                    <select value={draft.booking.slotMinutes} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, slotMinutes: Number(e.target.value) } })} className={field}>
                      {BOOKING_SLOT_MINUTES.map((m) => <option key={m} value={m}>{m} minutes</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    Free time before and after
                    <select value={draft.booking.bufferMinutes} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, bufferMinutes: Number(e.target.value) } })} className={field}>
                      {withCurrent(BUFFER_CHOICES, draft.booking.bufferMinutes).map((m) => <option key={m} value={m}>{m === 0 ? 'None' : `${m} minutes`}</option>)}
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    Earliest booking
                    <select value={draft.booking.noticeDays} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, noticeDays: Number(e.target.value) } })} className={field}>
                      {withCurrent(NOTICE_CHOICES.map((n) => n.value), draft.booking.noticeDays).map((v) => <option key={v} value={v}>{NOTICE_CHOICES.find((n) => n.value === v)?.label ?? `${v} days ahead`}</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    How far out
                    <select value={draft.booking.horizonDays} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, horizonDays: Number(e.target.value) } })} className={field}>
                      {withCurrent(HORIZON_CHOICES, draft.booking.horizonDays).map((v) => <option key={v} value={v}>{v} days</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-ui-sm font-semibold">
                    Emailed links work for
                    <select value={draft.booking.linkDays} disabled={!canEdit || saving} onChange={(e) => change({ booking: { ...draft.booking, linkDays: Number(e.target.value) } })} className={field}>
                      {withCurrent(LINK_DAY_CHOICES, draft.booking.linkDays).map((v) => <option key={v} value={v}>{v} days</option>)}
                    </select>
                  </label>
                </div>
                {canEdit && bookingChanged && bookingError && <p className="text-ui-sm font-semibold text-danger">{bookingError}</p>}
              </fieldset>
              {canEdit && !complete && <p className="text-ui-sm font-semibold text-danger">Pick a person and keep at least one inspection.</p>}
            </>
          )}

          {canEdit ? (
            <div className="flex items-center gap-3">
              <Button type="button" variant="primary" className="min-h-tap" disabled={!canSave} loading={saving} onClick={() => void save()}>Save changes</Button>
              {dirty ? <span role="status" className="text-ui-base font-semibold">Not saved yet</span> : justSaved ? <span role="status" className="text-ui-base font-semibold">Saved</span> : null}
            </div>
          ) : (
            <p className="text-ui-sm">Only an admin can change these.</p>
          )}
          <p className="text-ui-sm">Changes apply to new checkups. Ones already on the list stay as they are.</p>
        </div>
      </CardContent>
    </Card>
  )
}
