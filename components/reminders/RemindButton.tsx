'use client'

import { useRouter } from 'next/navigation'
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
/**
 * `timesReady`: task times exist (migration 202612190060); until then there are no time fields.
 * `mayPrivate`: admin / owner — the Private toggle, and Edit on anyone's task they can read.
 */
type Load = { reminders: Item[]; today: string; seesAll: boolean; meId: string; canMakeVisit?: boolean; timesReady?: boolean; mayPrivate?: boolean }

/** Next Monday after `today` (the "Next week" chip). */
export function nextWeekYmd(today: string): string {
  const dow = weekdayOfYmd(today)
  return addDaysYmd(today, ((8 - dow) % 7) || 7)
}

type Person = { id: string; full_name: string | null }

/** What the sheet starts with when something else opens it (a note turned into a task). */
export type TaskPrefill = { body?: string; assigneeId?: string }
/**
 * The task comes from a conversation note. `prepare` runs on Save with the task's fields and returns that note's id (the composer posts the note then,
 * and the server refuses the note if it would refuse the task);
 * the server links the task to the note's customer and job (lib/note-task.ts). `onSaved` runs after the task exists.
 */
export type NoteSource = { /** Save also sends what is typed in the composer: the sheet says so. */ sends?: boolean; prepare: (task: Record<string, unknown>) => Promise<{ id: string } | { error: string }>; onSaved?: () => void; onClose?: () => void }

/** The PATCH body for an edit: only the fields that changed ('' time = remove it). Pure, exported for tests. */
export function taskEditBody(before: Pick<Item, 'body' | 'dueOn' | 'assigneeId' | 'dueTime' | 'durationMinutes'>, after: { body: string; dueOn: string; assigneeId: string; dueTime: string; duration: string }): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (after.body.trim() !== before.body) out.body = after.body.trim()
  if (after.dueOn !== before.dueOn) out.dueOn = after.dueOn
  if (after.assigneeId !== before.assigneeId) out.assigneeId = after.assigneeId
  const t = after.dueTime || null
  const d = t && after.duration ? Number(after.duration) : null
  if (t !== (before.dueTime ?? null)) out.dueTime = t
  if (t !== (before.dueTime ?? null) || d !== (before.durationMinutes ?? null)) out.durationMinutes = d
  return out
}

/** Today · Tomorrow · Next week · Pick a day — big chips, two per row on a phone. */
function DayChips({ today, due, onDue, label }: { today: string; due: string; onDue: (d: string) => void; label: string }) {
  const [pick, setPick] = React.useState(false)
  const chips = today
    ? [
        { key: 'today', label: 'Today', day: today },
        { key: 'tomorrow', label: 'Tomorrow', day: addDaysYmd(today, 1) },
        { key: 'next', label: 'Next week', day: nextWeekYmd(today) },
      ]
    : []
  const hit = pick ? undefined : chips.find((c) => c.day === due)
  const showPicker = pick || (!hit && !!due)
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {chips.map((c) => (
          <Button key={c.key} type="button" size="md" variant={hit?.key === c.key ? 'primary' : 'secondary'} aria-pressed={hit?.key === c.key} onClick={() => { onDue(c.day); setPick(false) }}>{c.label}</Button>
        ))}
        <Button type="button" size="md" variant={showPicker ? 'primary' : 'secondary'} aria-pressed={showPicker} onClick={() => setPick(true)}>Pick a day</Button>
      </div>
      {showPicker ? <Field label="Day">{(a) => <Input {...a} type="date" className="min-h-tap text-base" min={today} value={due} onChange={(e) => onDue(e.target.value)} />}</Field> : null}
    </div>
  )
}

/** Optional time + length (only once task times exist). No time = any time that day. */
function TimeFields({ dueTime, onTime, duration, onDuration }: { dueTime: string; onTime: (v: string) => void; duration: string; onDuration: (v: string) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label="Time (optional)" hint="No time = any time that day">
        {(a) => (
          <div className="flex items-center gap-2">
            <Input {...a} type="time" step={300} className="min-h-tap text-base" value={dueTime} onChange={(e) => { onTime(e.target.value); if (!e.target.value) onDuration('') }} />
            {dueTime ? <Button type="button" size="sm" variant="secondary" onClick={() => { onTime(''); onDuration('') }}>Clear</Button> : null}
          </div>
        )}
      </Field>
      <Field label="How long (optional)">
        {(a) => (
          <Select {...a} className="min-h-tap text-base" value={duration} disabled={!dueTime} onChange={(e) => onDuration(e.target.value)}>
            <option value="">{dueTime ? 'Not set' : 'Pick a time first'}</option>
            {TASK_DURATIONS.map((m) => (
              <option key={m} value={String(m)}>{durationLabel(m)}</option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  )
}

/** "For" — anyone active in the company; me first. */
function WhoSelect({ value, onChange, people, meId, label = 'For' }: { value: string; onChange: (v: string) => void; people: Person[]; meId: string; label?: string }) {
  const sorted = [...people].sort((a, b) => Number(b.id === meId) - Number(a.id === meId))
  return (
    <Field label={label}>
      {(a) => (
        <Select {...a} className="min-h-tap text-base" value={value} onChange={(e) => onChange(e.target.value)}>
          {people.length === 0 ? <option value={meId}>Me</option> : null}
          {sorted.map((p) => (
            <option key={p.id} value={p.id}>{p.id === meId ? 'Me' : p.full_name ?? 'Unnamed'}</option>
          ))}
        </Select>
      )}
    </Field>
  )
}

/**
 * "Private" toggle + "Who else can see it" (active people of the company; the maker and the assignee always see it, so they are
 * not offered). Admin / owner only. Used by the composer and by "Who sees it" on a task you made.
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

type EditDraft = { id: string; body: string; assigneeId: string; dueOn: string; dueTime: string; duration: string }

/**
 * New task — on a job, customer or partner (`target`), or a plain task from Today (no target). The default view is ONE text box
 * ("What needs doing?"), For (me), a day chip (Today) and Save; Enter saves with those defaults. Time, length, Private (admin /
 * owner) and the linked record sit behind "More options". Below: the open tasks here (on Today, yours, folded) with Edit, Done,
 * Who sees it and Make a visit. Shows only when the company has turned reminders on. Saves through /api/reminders (lib/reminders.ts).
 */
/**
 * `refreshPage`: re-render the server page after a change (Today, whose list is server-rendered). Record pages keep their old
 * behavior (the sheet's own list reloads; no page refresh).
 */
export default function RemindButton({ target, className, refreshPage = false, hideTrigger = false, startRef, note, autoOpen = false, onClose }: { target?: Target; className?: string; refreshPage?: boolean; /** A menu owns the button: render only the sheet and hand it `open` through startRef. */ hideTrigger?: boolean; startRef?: React.MutableRefObject<((prefill?: TaskPrefill) => void) | null>; note?: NoteSource; /** Rendered on demand (a long list's row): open at once; `onClose` lets the owner drop it. */ autoOpen?: boolean; onClose?: () => void }) {
  const features = useOrgFeatures()
  const router = useRouter()
  const t: Target = React.useMemo(() => target ?? {}, [target])
  const onRecord = !!(t.jobId || t.customerId || t.partnerId)
  const [open, setOpen] = React.useState(false)
  const [data, setData] = React.useState<Load | null>(null)
  const [people, setPeople] = React.useState<Person[]>([])
  const [assignee, setAssignee] = React.useState('')
  const [due, setDue] = React.useState('')
  const [body, setBody] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [more, setMore] = React.useState(false)
  /** Bumped on reset so the day chips forget an open date picker. */
  const [formKey, setFormKey] = React.useState(0)
  const [isPrivate, setIsPrivate] = React.useState(false)
  const [viewers, setViewers] = React.useState<string[]>([])
  /** Optional time ('HH:MM', '' = any time that day) and length in minutes ('' = none). */
  const [dueTime, setDueTime] = React.useState('')
  const [duration, setDuration] = React.useState('')
  /** "Who sees it" open on one task you made: its draft privacy. */
  const [editing, setEditing] = React.useState<{ id: string; isPrivate: boolean; viewers: string[]; assigneeId: string; assigneeName: string } | null>(null)
  /** Edit open on one task. */
  const [draft, setDraft] = React.useState<EditDraft | null>(null)
  /** State lags a double tap by a render; the ref does not. */
  const inFlight = React.useRef(false)
  /** One id per composed task, kept until it saves: a retry after a lost answer cannot make a second one. */
  const clientId = React.useRef('')
  const openRef = React.useRef<(prefill?: TaskPrefill) => void>(() => {})
  const qs = new URLSearchParams(t as Record<string, string>).toString()

  const load = React.useCallback(async () => {
    const res = await fetch(`/api/reminders${qs ? `?${qs}` : ''}`, { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return
    const next = (await res.json()) as Load
    setData(next)
    setAssignee((a) => a || next.meId)
    setDue((d) => d || next.today)
  }, [qs])

  // A sheet with no button of its own reads nothing until it is opened.
  React.useEffect(() => {
    if (features.reminders && !hideTrigger && !autoOpen) void load()
  }, [features.reminders, hideTrigger, autoOpen, load])
  React.useEffect(() => {
    if (features.reminders && autoOpen) openRef.current()
  }, [features.reminders, autoOpen])

  if (!features.reminders) return null
  const today = data?.today ?? ''
  const tasks = data?.reminders ?? []
  const meId = data?.meId ?? ''
  const nameOf = (id: string) => (id === meId ? 'you' : people.find((p) => p.id === id)?.full_name ?? 'them')

  function reset() {
    setFormKey((k) => k + 1)
    setBody('')
    setMore(false)
    setIsPrivate(false)
    setViewers([])
    setDueTime('')
    setDuration('')
    if (data) {
      setDue(data.today)
      setAssignee(data.meId)
    }
  }

  async function openSheet(prefill?: TaskPrefill) {
    setOpen(true)
    reset()
    clientId.current = crypto.randomUUID()
    if (prefill?.body) setBody(prefill.body.slice(0, 500))
    // '' = me: `load` fills it when the list is not here yet.
    if (prefill) setAssignee(prefill.assigneeId || data?.meId || '')
    setEditing(null)
    setDraft(null)
    void load()
    if (people.length === 0) {
      const res = await fetch('/api/users', { cache: 'no-store' }).catch(() => null)
      const out = (res && res.ok ? await res.json().catch(() => ({})) : {}) as { users?: Person[] }
      setPeople(out.users ?? [])
    }
  }

  openRef.current = (prefill) => void openSheet(prefill)
  if (startRef) startRef.current = (prefill) => void openSheet(prefill)

  function close() {
    setOpen(false)
    note?.onClose?.()
    onClose?.()
  }

  /** Undo removes the task as if never saved (it is not "done"): the server's `cancelReminder`. */
  async function undo(id: string, fromMessageId?: string) {
    const res = await fetch(`/api/reminders/${id}${fromMessageId ? `?fromMessageId=${fromMessageId}` : ''}`, { method: 'DELETE' }).catch(() => null)
    if (!res?.ok) {
      const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
      return toast.error(out.error || 'Could not undo')
    }
    toast.success('Task removed')
    await load()
    if (refreshPage) router.refresh()
  }

  async function save() {
    if (!body.trim()) return toast.error('Say what needs doing')
    if (!assignee || !due) return toast.error('Pick who and when')
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    const failed = (message: string) => {
      inFlight.current = false
      setSaving(false)
      toast.error(message)
    }
    const privacy = data?.mayPrivate && isPrivate ? { isPrivate: true, visibleUserIds: viewers.filter((id) => id !== assignee && id !== meId) } : {}
    // No time = an unscheduled task.
    const time = data?.timesReady && dueTime ? { dueTime, ...(duration ? { durationMinutes: Number(duration) } : {}) } : {}
    const fields = { assigneeId: assignee, dueOn: due, body, ...privacy, ...time }
    let fromMessageId: string | undefined
    if (note) {
      const made = await note.prepare(fields)
      if ('error' in made) return failed(made.error)
      fromMessageId = made.id
    }
    const res = await fetch('/api/reminders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(note ? { fromMessageId } : t), ...fields, ...(clientId.current ? { clientId: clientId.current } : {}) }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; reminder?: { id: string } }
    if (!res || !res.ok) return failed(note ? `Note sent. Task not saved: ${out.error || 'try again'}` : out.error || 'Could not save the task')
    inFlight.current = false
    setSaving(false)
    note?.onSaved?.()
    const day = due === today ? 'today' : due === addDaysYmd(today, 1) ? 'tomorrow' : formatDateWeekday(due)
    const id = out.reminder?.id
    reset()
    close()
    if (id) toast.undo(`Task saved for ${day}`, () => void undo(id, fromMessageId), 10_000, onClose || note ? undefined : { label: 'View', onClick: () => openRef.current() })
    else toast.success(`Task saved for ${day}`)
    await load()
    // Today is server-rendered: show the new task there too.
    if (refreshPage) router.refresh()
  }

  async function patch(id: string, payload: Record<string, unknown>): Promise<boolean> {
    if (saving) return false
    setSaving(true)
    const res = await fetch(`/api/reminders/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
    setSaving(false)
    if (!res || !res.ok) {
      toast.error(out.error || 'Could not save')
      return false
    }
    await load()
    if (refreshPage) router.refresh()
    return true
  }

  async function savePrivacy() {
    if (!editing) return
    if (await patch(editing.id, { isPrivate: editing.isPrivate, visibleUserIds: editing.isPrivate ? editing.viewers : [] })) {
      toast.success('Saved')
      setEditing(null)
    }
  }

  async function saveEdit(r: Item) {
    if (!draft) return
    if (!draft.body.trim()) return toast.error('Say what needs doing')
    const payload = taskEditBody(r, draft)
    if (Object.keys(payload).length === 0) return setDraft(null)
    if (await patch(r.id, payload)) {
      toast.success('Task updated')
      setDraft(null)
    }
  }

  const mayEdit = (r: Item) => r.assigneeId === meId || r.createdById === meId || data?.mayPrivate === true
  const linked = note ? 'Linked to the job or customer of the note' : t.jobId ? 'Linked to this job' : t.customerId ? 'Linked to this customer' : t.partnerId ? 'Linked to this partner' : 'Not linked to a job or customer'

  const list = (
    <ul className="flex flex-col gap-2" aria-label={onRecord ? 'Open tasks here' : 'Your open tasks'}>
      {tasks.map((r) => (
        <li key={r.id} className="flex flex-col gap-2 rounded-ui border border-surface-line p-2">
          <div className="min-w-0">
            <p className="break-words text-ui-base text-ink">
              <span className="font-semibold">{formatDateWeekday(r.dueOn)}{r.dueTime ? ` · ${taskTimeLabel(r.dueTime, r.durationMinutes)}` : ''}</span> · {r.assigneeId === meId ? 'You' : r.assigneeName ?? 'Someone'} — {r.body}
            </p>
            {r.isPrivate ? (
              <p className="break-words text-ui-sm font-semibold text-ink" data-testid="reminder-private-badge">
                Private — {[r.createdById === meId ? 'you' : (r.createdByName ?? 'maker'), r.assigneeId !== r.createdById ? (r.assigneeId === meId ? 'you' : (r.assigneeName ?? 'assignee')) : null, ...(r.visibleNames ?? [])].filter(Boolean).join(', ')}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {r.customerId && reminderCanBecomeVisit({ jobId: r.jobId ?? null, partnerId: r.partnerId ?? null, customerId: r.customerId, propertyId: r.propertyId ?? null }, data?.canMakeVisit === true) ? (
              <OneOffVisit prefill={{ reminderId: r.id, customerId: r.customerId, propertyId: r.propertyId ?? null, date: visitDateForReminder(r.dueOn, today), today, text: r.body }} label="Make a visit" className="min-h-tap" onCreated={() => void load()} />
            ) : null}
            {mayEdit(r) ? (
              <Button type="button" size="sm" variant="secondary" aria-expanded={draft?.id === r.id} onClick={() => { setEditing(null); setDraft(draft?.id === r.id ? null : { id: r.id, body: r.body, assigneeId: r.assigneeId, dueOn: r.dueOn, dueTime: r.dueTime ?? '', duration: r.durationMinutes ? String(r.durationMinutes) : '' }) }}>Edit</Button>
            ) : null}
            {r.createdById === meId && data?.mayPrivate ? (
              <Button type="button" size="sm" variant="secondary" aria-expanded={editing?.id === r.id} onClick={() => { setDraft(null); setEditing(editing?.id === r.id ? null : { id: r.id, isPrivate: !!r.isPrivate, viewers: r.visibleUserIds ?? [], assigneeId: r.assigneeId, assigneeName: r.assigneeName ?? 'them' }) }}>Who sees it</Button>
            ) : null}
            {/* Not an admin: a private task you made can only be made public again. */}
            {r.createdById === meId && !data?.mayPrivate && r.isPrivate ? (
              <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void patch(r.id, { isPrivate: false })}>Make public</Button>
            ) : null}
            {r.assigneeId === meId || r.createdById === meId || data?.seesAll ? <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void patch(r.id, { done: true })}>Done</Button> : null}
          </div>
          {draft?.id === r.id && data ? (
            <div className="flex flex-col gap-3 border-t border-surface-line pt-2" aria-label="Edit task">
              <Field label="What needs doing?">{(a) => <Input {...a} className="min-h-tap text-base" maxLength={500} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />}</Field>
              <WhoSelect value={draft.assigneeId} onChange={(v) => setDraft({ ...draft, assigneeId: v })} people={people} meId={meId} />
              <DayChips label="Day" today={today} due={draft.dueOn} onDue={(d) => setDraft({ ...draft, dueOn: d })} />
              {data.timesReady ? <TimeFields dueTime={draft.dueTime} onTime={(v) => setDraft((x) => (x ? { ...x, dueTime: v } : x))} duration={draft.duration} onDuration={(v) => setDraft((x) => (x ? { ...x, duration: v } : x))} /> : null}
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="button" size="sm" disabled={saving} onClick={() => void saveEdit(r)}>{saving ? 'Saving…' : 'Save changes'}</Button>
              </div>
            </div>
          ) : null}
          {editing?.id === r.id && data ? (
            <div className="flex flex-col gap-2 border-t border-surface-line pt-2">
              <PrivacyFields isPrivate={editing.isPrivate} onPrivate={(v) => setEditing({ ...editing, isPrivate: v })} viewers={editing.viewers} onViewers={(v) => setEditing({ ...editing, viewers: v })} people={people} meId={meId} assigneeId={editing.assigneeId} assigneeName={editing.assigneeName} disabled={saving} />
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="button" size="sm" disabled={saving} onClick={() => void savePrivacy()}>{saving ? 'Saving…' : 'Save'}</Button>
              </div>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  )

  return (
    <>
      {hideTrigger || autoOpen ? null : (
        <Button variant="secondary" size="md" className={cn(ACTION_COLORS.remind, className)} onClick={() => void openSheet()}>
          {onRecord ? `+ Task${tasks.length > 0 ? ` · ${tasks.length} open` : ''}` : 'New task'}
        </Button>
      )}
      {open ? (
        <Dialog open onOpenChange={(o) => !o && !saving && close()}>
          <DialogContent title="New task" description={note?.sends ? 'Save sends your note and adds the task.' : 'Type it, pick a day, save.'}>
            <div className="flex flex-col gap-4">
              <Field label="What needs doing?">
                {(a) => (
                  <Input
                    {...a}
                    autoFocus
                    enterKeyHint="done"
                    className="min-h-tap text-base"
                    maxLength={500}
                    placeholder="Call back about the quote"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void save() } }}
                  />
                )}
              </Field>
              {data ? <WhoSelect value={assignee} onChange={setAssignee} people={people} meId={meId} /> : null}
              <DayChips key={formKey} label="When" today={today} due={due} onDue={setDue} />
              <Button type="button" variant="ghost" className="self-start px-0 font-semibold text-ink underline" aria-expanded={more} onClick={() => setMore(!more)}>
                {more ? 'Fewer options' : 'More options'}
              </Button>
              {more ? (
                <div className="flex flex-col gap-3 rounded-ui border border-surface-line p-3">
                  {data?.timesReady ? <TimeFields dueTime={dueTime} onTime={setDueTime} duration={duration} onDuration={setDuration} /> : null}
                  {data?.mayPrivate ? <PrivacyFields isPrivate={isPrivate} onPrivate={setIsPrivate} viewers={viewers} onViewers={setViewers} people={people} meId={meId} assigneeId={assignee} assigneeName={nameOf(assignee)} disabled={saving} /> : null}
                  <p className="text-ui-sm text-ink">{linked}</p>
                </div>
              ) : null}
              {tasks.length > 0 ? (
                onRecord ? (
                  <section className="flex flex-col gap-2 border-t border-surface-line pt-3">
                    <h3 className="text-ui-base font-semibold text-ink">Open tasks here ({tasks.length})</h3>
                    {list}
                  </section>
                ) : (
                  <details className="border-t border-surface-line pt-2">
                    <summary className="min-h-tap cursor-pointer py-2 text-ui-base font-semibold text-ink">Your open tasks ({tasks.length})</summary>
                    {list}
                  </details>
                )
              ) : null}
            </div>
            <DialogFooter className="sticky bottom-0 bg-surface pt-2">
              <Button type="button" variant="secondary" disabled={saving} onClick={close}>Close</Button>
              <Button type="button" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save task'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
