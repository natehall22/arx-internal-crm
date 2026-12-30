'use client'

import Link from 'next/link'
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { formatDate, formatMoney } from '@/lib/format'
import { HOURLY_1099_NOTE, NOT_SET, PAID_AS, PAID_AS_FROM_START, PAID_AS_LABEL, PAID_AS_SHORT, type PaidAs } from '@/lib/paid-as'
import type { PersonPaidAs, WeekPaidAs } from '@/lib/paid-as-db'

const API = '/api/admin/payroll/paid-as'

async function send(method: 'POST' | 'PATCH' | 'DELETE', body: unknown) {
  const r = await fetch(API, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(b?.error || 'Could not save that. Try again.')
  return b as { changed?: number }
}

/** The small mark beside a name. */
export function PaidAsTag({ paidAs, className }: { paidAs: PaidAs | null | undefined; className?: string }) {
  return paidAs ? <Badge tone="neutral" className={cn('before:hidden', className)}>{PAID_AS_SHORT[paidAs]}</Badge> : null
}

function Choices({ value, onChange, name }: { value: PaidAs | null; onChange: (v: PaidAs) => void; name: string }) {
  return (
    <div role="radiogroup" aria-label={name} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11.5rem),1fr))] gap-2">
      {PAID_AS.map((t) => (
        <button key={t} type="button" role="radio" aria-checked={value === t} onClick={() => onChange(t)} className={cn('min-h-tap rounded-ui border px-3 py-2 text-ui-base font-semibold', value === t ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink')}>{PAID_AS_LABEL[t]}</button>
      ))}
    </div>
  )
}

/** From when: from the start, or a day. '' = from the start. */
function StartDay({ value, onChange, today }: { value: string; onChange: (v: string) => void; today: string }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2">
      <Field label="Starting">{(f) => (
        <Select {...f} value={value === '' ? 'start' : 'day'} onChange={(e) => onChange(e.target.value === 'start' ? '' : today)}>
          <option value="start">From the start (all their pay)</option>
          <option value="day">From a date</option>
        </Select>
      )}</Field>
      {value !== '' ? <Field label="Date" hint="Counts from the pay week this day is in. A check for a week before that keeps its old type, even when it is paid later.">{(f) => <Input {...f} type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />}</Field> : null}
    </div>
  )
}

/**
 * How one person is paid, with its history and their W-9. Shows nothing to someone who may not change pay, and nothing before the
 * database update. A new choice is saved by the WINDOW it sits in (`ref.save`, called by that window's one Save button), so it can never be
 * left behind by pressing the wrong Save. Used on Users and inside `PaidAsDialog`.
 */
export type PaidAsHandle = { /** Saves an unsaved choice. Throws in plain words when it could not; does nothing when there is none. */ save: () => Promise<void> }
export const PaidAsEditor = React.forwardRef<PaidAsHandle, { userId: string; onSaved?: () => void; /** The choice not saved yet, or null. */ onPick?: (v: PaidAs | null) => void }>(function PaidAsEditor({ userId, onSaved, onPick }, ref) {
  const [data, setData] = React.useState<PersonPaidAs | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [pick, setPickOnly] = React.useState<PaidAs | null>(null)
  const onPickRef = React.useRef(onPick)
  onPickRef.current = onPick
  const setPick = React.useCallback((v: PaidAs | null) => { setPickOnly(v); onPickRef.current?.(v) }, [])
  const [startsOn, setStartsOn] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const busyRef = React.useRef(false)

  /** `keep` = a choice not saved yet stays (the W-9 box and Take off save by themselves and must not drop it). */
  const load = React.useCallback(async (keep = false) => {
    setFailed(false)
    try {
      const r = await fetch(`${API}?user=${encodeURIComponent(userId)}`, { cache: 'no-store' })
      // Not theirs to see, or payroll is off: the section is simply not there.
      if (r.status === 401 || r.status === 403 || r.status === 404) return setData(null)
      if (!r.ok) throw new Error()
      const d = (await r.json()) as PersonPaidAs
      setData(d)
      if (keep) return
      setPick(null)
      // The first answer is for all their pay; a change after that has a day.
      setStartsOn(d.lines?.length ? d.today : '')
    } catch {
      setFailed(true)
    }
  }, [userId, setPick])
  React.useEffect(() => { void load() }, [load])

  React.useImperativeHandle(ref, () => ({
    save: async () => {
      if (!pick) return
      await send('POST', { userIds: [userId], paidAs: pick, startsOn: startsOn || null })
      onSaved?.()
      await load()
    },
  }), [pick, startsOn, userId, onSaved, load])

  const run = async (work: () => Promise<unknown>, done: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await work()
      toast.success(done)
      onSaved?.()
      await load(true)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (failed) return <p className="text-ui-base text-ink">Could not load how this person is paid. <button type="button" onClick={() => void load()} className="min-h-tap font-semibold text-brand-700 underline underline-offset-2">Try again</button></p>
  if (!data?.ready) return null
  const shown = pick ?? data.now
  const from = (day: string) => (day === PAID_AS_FROM_START ? 'from the start' : `from ${formatDate(day)}`)
  const remove = async (startsOnDay: string, label: string) => {
    if (!(await confirmDialog({ title: `Take off “${label}, ${from(startsOnDay)}”?`, description: 'No pay amount changes.', confirmLabel: 'Take it off' }))) return
    await run(() => send('DELETE', { userId, startsOn: startsOnDay }), 'Taken off')
  }
  return (
    <section aria-label="Paid as" className="flex flex-col gap-3 rounded-ui border border-surface-line bg-surface p-4 text-ink">
      <h3 className="text-ui-base font-semibold text-ink">Paid as: {data.now ? PAID_AS_LABEL[data.now] : NOT_SET}</h3>
      <Choices name="Paid as" value={shown} onChange={setPick} />
      {pick ? (
        <>
          <StartDay value={startsOn} onChange={setStartsOn} today={data.today} />
          <p className="text-ui-sm text-ink"><b>Not saved yet.</b> It saves with this window. No pay amount changes. <button type="button" onClick={() => setPick(null)} className="min-h-tap font-semibold text-brand-700 underline underline-offset-2">Undo</button></p>
        </>
      ) : null}
      {shown === '1099' && data.hourly ? <p className="text-ui-base text-ink">{HOURLY_1099_NOTE}</p> : null}
      {data.now === '1099' ? (
        data.w9.onCrew ? (
          <p className="text-ui-base text-ink">W-9: {data.w9.onFile ? 'on file' : 'not on file'}. It is kept with <Link href="/admin/subs" className="font-semibold text-brand-700 underline underline-offset-2">their crew’s papers</Link>.</p>
        ) : (
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
            <Checkbox checked={data.w9.onFile} disabled={busy} onChange={(e) => { const onFile = e.target.checked; void run(() => send('PATCH', { userId, w9OnFile: onFile }), 'Saved') }} />
            <span>W-9 on file<span className="block text-ui-sm text-ink">Keep the form itself outside the CRM. Never type a Social Security or tax number here.</span></span>
          </label>
        )
      ) : null}
      {data.lines.length ? (
        <ul className="flex flex-col border-t border-surface-line pt-1">
          {data.lines.map((l) => (
            <li key={l.startsOn} className="flex items-center justify-between gap-3 text-ui-base text-ink">
              <span className="min-w-0">{PAID_AS_LABEL[l.paidAs]}, {from(l.startsOn)}</span>
              <button type="button" disabled={busy} onClick={() => void remove(l.startsOn, PAID_AS_LABEL[l.paidAs])} className="min-h-tap shrink-0 text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Take off</button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
})

export function PaidAsDialog({ person, onClose, onSaved }: { person: { id: string; name: string } | null; onClose: () => void; onSaved: () => void }) {
  const editor = React.useRef<PaidAsHandle>(null)
  const [pick, setPick] = React.useState<PaidAs | null>(null)
  const [saving, setSaving] = React.useState(false)
  const close = () => { setPick(null); onClose() }
  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      await editor.current?.save()
      toast.success('Saved. No pay amount changed.')
      close()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open={!!person} onOpenChange={(o) => { if (!o && !saving) close() }}>
      <DialogContent title={person?.name ?? ''} description="Employee, contractor or owner. For your records and your accountant.">
        {person ? <PaidAsEditor ref={editor} userId={person.id} onSaved={onSaved} onPick={setPick} /> : null}
        <DialogFooter>
          <Button variant="secondary" disabled={saving} onClick={close}>{pick ? 'Cancel' : 'Close'}</Button>
          {pick ? <Button loading={saving} onClick={save}>Save {PAID_AS_SHORT[pick]}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Pay this week: W-2 and 1099 totals that also filter the list. Nothing until somebody is set. The amounts are the server's. */
export function PaidAsTotals({ week, value, onChange }: { week: WeekPaidAs; value: PaidAs | 'none' | null; onChange: (v: PaidAs | 'none' | null) => void }) {
  if (!week.totals.some((t) => t.paidAs)) return null
  return (
    <div role="group" aria-label="Show by how people are paid" className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      {week.totals.map((t) => {
        const key = t.paidAs ?? 'none'
        const on = value === key
        return (
          <button key={key} type="button" aria-pressed={on} onClick={() => onChange(on ? null : key)} className={cn('min-h-tap min-w-0 rounded-ui border px-3 py-1 text-left text-ui-sm text-ink', on ? 'border-accent bg-accent-soft ring-2 ring-accent' : 'border-surface-line bg-surface')}>
            <span className="block font-semibold">{t.paidAs ? PAID_AS_SHORT[t.paidAs] : NOT_SET} · {t.people}</span>
            <span className="block tabular-nums">{formatMoney(t.amount)}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The one quiet question: who earns here with no answer yet. Nobody is guessed; nothing is ticked until a person ticks it. */
export function PaidAsAsk({ ask, today, onSaved }: { ask: WeekPaidAs['ask']; today: string; onSaved: () => void }) {
  const [open, setOpen] = React.useState(false)
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [type, setType] = React.useState<PaidAs | null>(null)
  const [startsOn, setStartsOn] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  if (ask.length === 0) return null
  const reps = ask.filter((p) => p.salesRep)
  const ids = ask.filter((p) => picked.has(p.id)).map((p) => p.id)
  const show = () => { setPicked(new Set()); setType(null); setStartsOn(''); setOpen(true) }
  const save = async () => {
    if (!type || !ids.length || busy) return
    setBusy(true)
    try {
      const { changed = ids.length } = await send('POST', { userIds: ids, paidAs: type, startsOn: startsOn || null, onlyNotSet: true })
      const left = ids.length - changed
      toast.success(left > 0 ? `Saved. ${left} ${left === 1 ? 'person was' : 'people were'} already set and left alone.` : 'Saved. No pay amount changed.')
      setOpen(false)
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 rounded-ui border border-surface-line bg-surface px-3 py-1 text-ui-sm text-ink">
      <p className="min-w-0 flex-1 basis-48 py-1"><b>Not set as W-2 or 1099:</b> {ask.slice(0, 4).map((p) => p.name).join(', ')}{ask.length > 4 ? ` and ${ask.length - 4} more` : ''}</p>
      <button type="button" onClick={show} className="min-h-tap min-w-tap shrink-0 font-semibold text-brand-700 underline underline-offset-2">Set them</button>
      <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o) }}>
        <DialogContent title="How are they paid?" description="Tick people, then choose. This changes no pay amount.">
          <div className="flex flex-wrap gap-2">
            {reps.length ? <Button size="sm" variant="secondary" onClick={() => { setPicked(new Set(reps.map((p) => p.id))); setType('1099') }}>Set all sales reps to 1099</Button> : null}
            <Button size="sm" variant="secondary" onClick={() => setPicked(new Set(ids.length === ask.length ? [] : ask.map((p) => p.id)))}>{ids.length === ask.length ? 'Untick everyone' : 'Tick everyone'}</Button>
          </div>
          <ul className="divide-y divide-surface-line rounded-ui border border-surface-line">
            {ask.map((p) => (
              <li key={p.id}>
                <label className="flex min-h-tap items-center gap-3 px-3 py-1 text-ui-base text-ink">
                  <Checkbox checked={picked.has(p.id)} onChange={(e) => { const on = e.target.checked; setPicked((s) => { const n = new Set(s); if (on) n.add(p.id); else n.delete(p.id); return n }) }} />
                  <span className="min-w-0 break-words">{p.name}{p.roleLabel ? ` · ${p.roleLabel}` : ''}</span>
                </label>
              </li>
            ))}
          </ul>
          <Choices name="Paid as" value={type} onChange={setType} />
          <StartDay value={startsOn} onChange={setStartsOn} today={today} />
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!type || !ids.length} onClick={save}>{type && ids.length ? `Set ${ids.length} ${ids.length === 1 ? 'person' : 'people'} to ${PAID_AS_SHORT[type]}` : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
