'use client'

import * as React from 'react'

import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Field, Input, Select, toast } from '@/components/ui'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import OneOffVisit from '@/components/service-plans/OneOffVisit'
import { addDaysYmd, reminderCanBecomeVisit, visitDateForReminder, weekdayOfYmd } from '@/lib/service-plans'
import { formatDateWeekday } from '@/lib/format'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { TASK_DURATIONS, durationLabel, taskTimeLabel } from '@/lib/reminder-time'

type Target = { jobId?: string; customerId?: string; partnerId?: string }
type Item = { id: string; body: string; dueOn: string; assigneeId: string; assigneeName: string | null; createdById: string | null; createdByName: string | null; jobId?: string | null; customerId?: string | null; partnerId?: string | null; propertyId?: string | null; isPrivate?: boolean; visibleUserIds?: string[]; visibleNames?: string[]; dueTime?: string | null; durationMinutes?: number | null }
/** `timesReady`: task times exist (migration 202612190060); until then the composer has no time fields. */
type Load = { reminders: Item[]; today: string; seesAll: boolean; meId: string; canMakeVisit?: boolean; timesReady?: boolean }

/** Next Monday after `today` (the "Next week" chip). */
export function nextWeekYmd(today: string): string {
  const dow = weekdayOfYmd(today)
  return addDaysYmd(today, ((8 - dow) % 7) || 7)
}

type Person = { id: string; full_name: string | null }

/**
 * "Private" toggle + "Who else can see it" (active people of the company; the maker and the assignee always see it, so they are
 * not offered). Used by the composer and by "Who sees it" on a reminder you made.
 */
function PrivacyFields({ isPrivate, onPrivate, viewers, onViewers, people, meId, assigneeId, assigneeName, disabled }: { isPrivate: boolean; onPrivate: (v: boolean) => void; viewers: string[]; onViewers: (v: string[]) => void; people: Person[]; meId: string; assigneeId: string; assigneeName: string; disabled?: boolean }) {
  const offered = people.filter((p) => p.id !== meId && p.id !== assigneeId)
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-tap cursor-pointer items-center gap-3 text-ui-base font-semibold text-ink">
        <Checkbox checked={isPrivate} disabled={disabled} onChange={(e) => onPrivate(e.target.checked)} aria-describedby="reminder-private-help" />
        Private
      </label>
      <p id="reminder-private-help" className="text-ui-sm text-ink">
        {isPrivate ? `Only you${assigneeId && assigneeId !== meId ? `, ${assigneeName}` : ''} and the people you pick see it. Owners and office don’t.` : 'Owners and office can see it.'}
      </p>
      {isPrivate ? (
        <fieldset className="flex flex-col gap-1 rounded-ui border border-surface-line p-2">
          <legend className="px-1 text-ui-base font-semibold text-ink">Who else can see it</legend>
          {offered.length === 0 ? <p className="text-ui-sm text-ink">No one else to add.</p> : null}
          <ul className="flex max-h-56 flex-col overflow-y-auto">
            {offered.map((p) => (
              <li key={p.id}>
                <label className="flex min-h-tap cursor-pointer items-center gap-3 text-ui-base text-ink">
                  <Checkbox checked={viewers.includes(p.id)} disabled={disabled} onChange={(e) => onViewers(e.target.checked ? [...viewers, p.id] : viewers.filter((x) => x !== p.id))} />
                  <span className="min-w-0 break-words">{p.full_name ?? 'Unnamed'}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}
    </div>
  )
}

/**
 * "Remind…" on a job, customer or partner: pick anyone in the company, a day (Today / Tomorrow / Next week / Pick) and what to
 * remember. Also lists the open reminders on this record (mine, or everyone's for owner / office) with a Done button.
 * Shows only when the company has turned reminders on. Saves through POST /api/reminders (lib/reminders.ts).
 */
export default function RemindButton({ target, className }: { target: Target; className?: string }) {
  const features = useOrgFeatures()
  const [open, setOpen] = React.useState(false)
  const [data, setData] = React.useState<Load | null>(null)
  const [people, setPeople] = React.useState<Person[]>([])
  const [assignee, setAssignee] = React.useState('')
  const [due, setDue] = React.useState('')
  const [pick, setPick] = React.useState(false)
  const [body, setBody] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [isPrivate, setIsPrivate] = React.useState(false)
  const [viewers, setViewers] = React.useState<string[]>([])
  /** Optional time ('HH:MM', '' = any time that day) and length in minutes ('' = none). */
  const [dueTime, setDueTime] = React.useState('')
  const [duration, setDuration] = React.useState('')
  /** "Who sees it" open on one reminder you made: its draft privacy. */
  const [editing, setEditing] = React.useState<{ id: string; isPrivate: boolean; viewers: string[]; assigneeId: string; assigneeName: string } | null>(null)
  const qs = new URLSearchParams(target as Record<string, string>).toString()

  const load = React.useCallback(async () => {
    const res = await fetch(`/api/reminders?${qs}`, { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return
    const next = (await res.json()) as Load
    setData(next)
    setAssignee((a) => a || next.meId)
    setDue((d) => d || next.today)
  }, [qs])

  React.useEffect(() => {
    if (features.reminders) void load()
  }, [features.reminders, load])

  if (!features.reminders) return null
  const today = data?.today ?? ''
  const open_ = data?.reminders ?? []

  async function openSheet() {
    setOpen(true)
    setBody('')
    setPick(false)
    setIsPrivate(false)
    setViewers([])
    setDueTime('')
    setDuration('')
    setEditing(null)
    if (data) setDue(data.today)
    if (people.length === 0) {
      const res = await fetch('/api/users', { cache: 'no-store' }).catch(() => null)
      const out = (res && res.ok ? await res.json().catch(() => ({})) : {}) as { users?: Person[] }
      setPeople(out.users ?? [])
    }
  }

  async function save() {
    if (!body.trim()) return toast.error('Say what to be reminded about')
    if (!assignee || !due) return toast.error('Pick who and when')
    if (saving) return
    setSaving(true)
    const privacy = isPrivate ? { isPrivate: true, visibleUserIds: viewers.filter((id) => id !== assignee && id !== data?.meId) } : {}
    // No time = an unscheduled task: the request is exactly what it was before times existed.
    const time = data?.timesReady && dueTime ? { dueTime, ...(duration ? { durationMinutes: Number(duration) } : {}) } : {}
    const res = await fetch('/api/reminders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, assigneeId: assignee, dueOn: due, body, ...privacy, ...time }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
    setSaving(false)
    if (!res || !res.ok) return toast.error(out.error || 'Could not save the reminder')
    toast.success(isPrivate ? 'Private reminder set' : 'Reminder set')
    setBody('')
    setIsPrivate(false)
    setViewers([])
    setDueTime('')
    setDuration('')
    await load()
  }

  async function savePrivacy() {
    if (!editing || saving) return
    setSaving(true)
    const res = await fetch(`/api/reminders/${editing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPrivate: editing.isPrivate, visibleUserIds: editing.isPrivate ? editing.viewers : [] }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
    setSaving(false)
    if (!res || !res.ok) return toast.error(out.error || 'Could not save')
    toast.success('Saved')
    setEditing(null)
    await load()
  }

  async function done(id: string) {
    const res = await fetch(`/api/reminders/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) }).catch(() => null)
    if (!res || !res.ok) return toast.error('Could not save')
    await load()
  }

  const chips: Array<{ key: string; label: string; day: string }> = today
    ? [
        { key: 'today', label: 'Today', day: today },
        { key: 'tomorrow', label: 'Tomorrow', day: addDaysYmd(today, 1) },
        { key: 'next', label: 'Next week', day: nextWeekYmd(today) },
      ]
    : []
  const chipHit = chips.find((c) => c.day === due && !pick)

  return (
    <>
      <Button variant="secondary" size="md" className={cn(ACTION_COLORS.remind, className)} onClick={() => void openSheet()}>
        Remind…{open_.length > 0 ? ` (${open_.length})` : ''}
      </Button>
      {open ? (
        <Dialog open onOpenChange={(o) => !o && !saving && setOpen(false)}>
          <DialogContent title="Remind" description="Pick who, when, and what to remember. They get a bell now and another that morning.">
            <div className="flex flex-col gap-3">
              {open_.length > 0 ? (
                <ul className="flex flex-col gap-1" aria-label="Open reminders on this record">
                  {open_.map((r) => (
                    <li key={r.id} className="flex flex-col gap-2 rounded-ui border border-surface-line p-2">
                      <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words text-ui-base text-ink">
                          <span className="font-semibold">{formatDateWeekday(r.dueOn)}{r.dueTime ? ` · ${taskTimeLabel(r.dueTime, r.durationMinutes)}` : ''}</span> · {r.assigneeName ?? 'Someone'} — {r.body}
                        </p>
                        {r.isPrivate ? (
                          <p className="break-words text-ui-sm font-semibold text-ink" data-testid="reminder-private-badge">
                            Private — {[r.createdById === data?.meId ? 'you' : (r.createdByName ?? 'maker'), r.assigneeId !== r.createdById ? (r.assigneeId === data?.meId ? 'you' : (r.assigneeName ?? 'assignee')) : null, ...(r.visibleNames ?? [])].filter(Boolean).join(', ')}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {r.customerId && reminderCanBecomeVisit({ jobId: r.jobId ?? null, partnerId: r.partnerId ?? null, customerId: r.customerId, propertyId: r.propertyId ?? null }, data?.canMakeVisit === true) ? (
                          <OneOffVisit prefill={{ reminderId: r.id, customerId: r.customerId, propertyId: r.propertyId ?? null, date: visitDateForReminder(r.dueOn, today), today, text: r.body }} label="Make a visit" className="min-h-tap" onCreated={() => void load()} />
                        ) : null}
                        {r.createdById === data?.meId ? (
                          <Button size="sm" variant="secondary" className="min-h-tap" aria-expanded={editing?.id === r.id} onClick={() => setEditing(editing?.id === r.id ? null : { id: r.id, isPrivate: !!r.isPrivate, viewers: r.visibleUserIds ?? [], assigneeId: r.assigneeId, assigneeName: r.assigneeName ?? 'them' })}>Who sees it</Button>
                        ) : null}
                        {r.assigneeId === data?.meId || r.createdById === data?.meId || data?.seesAll ? <Button size="sm" variant="secondary" className="min-h-tap" onClick={() => void done(r.id)}>Done</Button> : null}
                      </div>
                      </div>
                      {editing?.id === r.id && data ? (
                        <div className="flex flex-col gap-2 border-t border-surface-line pt-2">
                          <PrivacyFields isPrivate={editing.isPrivate} onPrivate={(v) => setEditing({ ...editing, isPrivate: v })} viewers={editing.viewers} onViewers={(v) => setEditing({ ...editing, viewers: v })} people={people} meId={data.meId} assigneeId={editing.assigneeId} assigneeName={editing.assigneeName} disabled={saving} />
                          <div className="flex justify-end gap-2">
                            <Button size="sm" variant="secondary" className="min-h-tap" disabled={saving} onClick={() => setEditing(null)}>Cancel</Button>
                            <Button size="sm" className="min-h-tap" disabled={saving} onClick={() => void savePrivacy()}>{saving ? 'Saving…' : 'Save'}</Button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <Field label="Remind">
                {(a) => (
                  <Select {...a} className="min-h-tap text-base" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                    {people.length === 0 && data ? <option value={data.meId}>Me</option> : null}
                    {people.map((p) => (
                      <option key={p.id} value={p.id}>{p.id === data?.meId ? 'Me' : p.full_name ?? 'Unnamed'}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <div role="group" aria-label="Day" className="flex flex-wrap gap-2">
                {chips.map((c) => (
                  <Button key={c.key} size="sm" variant={chipHit?.key === c.key ? 'primary' : 'secondary'} aria-pressed={chipHit?.key === c.key} onClick={() => { setDue(c.day); setPick(false) }}>{c.label}</Button>
                ))}
                <Button size="sm" variant={pick || (!chipHit && due) ? 'primary' : 'secondary'} aria-pressed={pick || !chipHit} onClick={() => setPick(true)}>Pick</Button>
              </div>
              {pick || !chipHit ? <Field label="Day">{(a) => <Input {...a} type="date" className="text-base" min={today} value={due} onChange={(e) => setDue(e.target.value)} />}</Field> : null}
              {data?.timesReady ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Time (optional)" hint="No time = any time that day">
                    {(a) => (
                      <div className="flex items-center gap-2">
                        <Input {...a} type="time" step={300} className="min-h-tap text-base" value={dueTime} onChange={(e) => { setDueTime(e.target.value); if (!e.target.value) setDuration('') }} />
                        {dueTime ? <Button size="sm" variant="secondary" className="min-h-tap" onClick={() => { setDueTime(''); setDuration('') }}>Clear</Button> : null}
                      </div>
                    )}
                  </Field>
                  <Field label="How long (optional)">
                    {(a) => (
                      <Select {...a} className="min-h-tap text-base" value={duration} disabled={!dueTime} onChange={(e) => setDuration(e.target.value)}>
                        <option value="">{dueTime ? 'Not set' : 'Pick a time first'}</option>
                        {TASK_DURATIONS.map((m) => (
                          <option key={m} value={String(m)}>{durationLabel(m)}</option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>
              ) : null}
              <Field label="About">{(a) => <Input {...a} className="text-base" maxLength={500} placeholder="Call back about the sprinkler quote" value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
              {data ? <PrivacyFields isPrivate={isPrivate} onPrivate={setIsPrivate} viewers={viewers} onViewers={setViewers} people={people} meId={data.meId} assigneeId={assignee} assigneeName={people.find((p) => p.id === assignee)?.full_name ?? 'them'} disabled={saving} /> : null}
            </div>
            <DialogFooter className="sticky bottom-0 bg-surface pt-2">
              <Button variant="secondary" disabled={saving} onClick={() => setOpen(false)}>Close</Button>
              <Button disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Set reminder'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
