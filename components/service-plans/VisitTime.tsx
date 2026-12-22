'use client'

import * as React from 'react'

import { Button, Dialog, DialogContent, DialogFooter, Field, Input, toast } from '@/components/ui'

export type VisitTimeDraft = { start: string; end: string; emergency: boolean }

export const EMPTY_VISIT_TIME: VisitTimeDraft = { start: '', end: '', emergency: false }

/** Shown instead of the fields until the database update is in (migration 202612220210). */
export const VISIT_TIMES_OFF_NOTE = 'Arrival times and Emergency turn on once a database update is applied.'

/**
 * The arrival window + Emergency fields: ONE set, used by the one-off visit sheet and the visit's own "Arrival time" sheet. Times are
 * the company's clock (the server checks the day, the clocks changing and "already over"). `ready: false` = a plain note, no fields.
 */
export function VisitTimeFields({ value, onChange, ready, disabled }: { value: VisitTimeDraft; onChange: (v: VisitTimeDraft) => void; ready: boolean; disabled?: boolean }) {
  if (!ready) return <p className="text-ui-base text-ink">{VISIT_TIMES_OFF_NOTE}</p>
  const half = !!value.start !== !!value.end
  const backwards = !!value.start && !!value.end && value.end <= value.start
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="text-ui-base font-semibold text-ink">Arrival window (optional)</legend>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From">{(a) => <Input {...a} type="time" step={900} className="text-base" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} />}</Field>
        <Field label="To">{(a) => <Input {...a} type="time" step={900} className="text-base" value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} />}</Field>
      </div>
      {half ? <p className="text-ui-sm text-ink">Pick both times, or leave both empty for any time that day.</p> : null}
      {backwards ? <p className="text-ui-sm font-semibold text-red-900">The window must end after it starts.</p> : null}
      {value.start || value.end ? (
        <Button type="button" size="sm" variant="ghost" className="self-start underline" onClick={() => onChange({ ...value, start: '', end: '' })}>
          Clear the window
        </Button>
      ) : null}
      <label className="flex min-h-tap items-center gap-3 text-ui-base font-semibold text-ink">
        <input type="checkbox" className="h-6 w-6" checked={value.emergency} onChange={(e) => onChange({ ...value, emergency: e.target.checked })} />
        Emergency
      </label>
      {value.emergency ? <p className="text-ui-sm text-ink">Shows first and in red on the schedule. Booked for today on a crew, its crew lead is alerted now.</p> : null}
    </fieldset>
  )
}

/** Client-side check before sending (the server checks again, with the day and the company zone). */
export function visitTimeDraftOk(v: VisitTimeDraft): boolean {
  if (!v.start && !v.end) return true
  return !!v.start && !!v.end && v.end > v.start
}

/**
 * Visits board → a visit's "More" → "Arrival time": the window + Emergency of THIS visit, saved through the one visit writer
 * (POST /api/ops/visits/<id> action 'time': permission, history row, emergency alert).
 */
export default function VisitTime({ visitId, initial, ready, onSaved }: { visitId: string; initial: { arriveStart: string | null; arriveEnd: string | null; emergency: boolean }; ready: boolean; onSaved: () => void }) {
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState<VisitTimeDraft>(EMPTY_VISIT_TIME)
  const [saving, setSaving] = React.useState(false)
  // Armed at the tap (before any await): a double tap sends one save.
  const inFlight = React.useRef(false)

  function start() {
    setDraft({ start: initial.arriveStart ?? '', end: initial.arriveEnd ?? '', emergency: initial.emergency })
    setOpen(true)
  }

  async function save() {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      const res = await fetch(`/api/ops/visits/${visitId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'time', arriveStart: draft.start || null, arriveEnd: draft.end || null, emergency: draft.emergency }),
      }).catch(() => null)
      const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
      if (!res || !res.ok) return void toast.error(out.error || 'Could not save the arrival time')
      toast.success('Arrival time saved')
      setOpen(false)
      onSaved()
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <Button size="sm" variant="secondary" className="self-start" onClick={start}>Arrival time</Button>
      {open ? (
        <Dialog open onOpenChange={(o) => !o && !saving && setOpen(false)}>
          <DialogContent title="Arrival time" description="When the crew should get there. The customer’s reminder and “on the way” message say it.">
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                if (ready && visitTimeDraftOk(draft)) void save()
              }}
            >
              <VisitTimeFields value={draft} onChange={setDraft} ready={ready} disabled={saving} />
              <DialogFooter className="sticky bottom-0 bg-surface pt-2">
                <Button type="button" variant="secondary" className="min-h-tap" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
                {ready ? <Button type="submit" className="min-h-tap" loading={saving} disabled={!visitTimeDraftOk(draft)}>Save</Button> : null}
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
