'use client'

/**
 * Add person / Add team override / End / Undo inside a plan card. Every write goes through the existing audited tools:
 *  - own pay: POST /api/admin/data { resource: 'user_comp_plan' } → assign_primary_comp_plan;
 *             DELETE /api/admin/data?resource=user_comp_plan → end_primary_comp_plan, or cancel_scheduled_primary_comp_plan
 *             for a plan that starts later / one made today that starts today ({ undo: true })
 *  - team override: /api/admin/comp-plan-overlays POST (assign) / PATCH (end) / DELETE (cancel or undo; { version_id }
 *             undoes a rate change)
 * The sale-today warning reads /api/admin/comp-plans/sales-on-date.
 */
import { useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input, Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { shortDate, type CardPerson, type Lane, type PlanCard } from '@/lib/comp-plan-cards'
import { eligibleOverrideManagerIds } from '@/lib/management-override-admin'

import { laneWords } from './PlanEditor'

export type SheetUser = { id: string; full_name: string | null; role: string }
export type SheetManagerLink = { id: string; user_id: string; manager_user_id: string; effective_from: string; effective_to: string | null }

const label = 'flex flex-col gap-1 text-ui-sm font-semibold text-ink'

/** Direct reports of a manager on a date (the same links payroll uses). */
function reportsOn(managerId: string, links: readonly SheetManagerLink[], activeIds: ReadonlySet<string>, date: string): string[] {
  return links
    .filter((l) => l.manager_user_id === managerId && activeIds.has(l.user_id) && l.effective_from <= date && (l.effective_to === null || l.effective_to >= date))
    .map((l) => l.user_id)
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  return (await res.json().catch(() => ({}))).error || fallback
}

/**
 * Add person (own pay, plus the team override when the plan has one), or — with `person` — add just the team override
 * lanes that person is missing (the step was skipped, refused, or failed before the database update).
 */
export function AddPersonSheet({
  card,
  person,
  users,
  managerLinks,
  currentPlanByUser,
  roleLabel,
  setterLane,
  today,
  onClose,
  onSaved,
}: {
  card: PlanCard
  /** Set = "Add team override" for someone already on this plan. */
  person?: CardPerson
  users: SheetUser[]
  managerLinks: SheetManagerLink[]
  /** userId → name of the plan they are on today (own pay), for the picker. */
  currentPlanByUser: Map<string, string>
  roleLabel: (role: string) => string
  setterLane: boolean
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const teamOnlyAdd = Boolean(person)
  const [userId, setUserId] = useState(person?.userId ?? '')
  const [from, setFrom] = useState(today)
  const payingLanes: Lane[] = card.team.filter((t) => (t.ratePercent ?? 0) > 0 && (setterLane || t.lane === 'closer')).map((t) => t.lane)
  const lanes = person ? payingLanes.filter((l) => person.missingTeam.includes(l)) : payingLanes
  const [withTeam, setWithTeam] = useState(true)
  const [personalRate, setPersonalRate] = useState('')
  const [reason, setReason] = useState(person ? `Team override on ${card.name}` : `Put on ${card.name}`)
  const [busy, setBusy] = useState(false)
  const [salesNote, setSalesNote] = useState<string | null>(null)
  const activeIds = useMemo(() => new Set(users.map((u) => u.id)), [users])

  const onAlready = new Set(card.people.filter((p) => (card.teamOnly ? p.team.length > 0 : p.own?.kind === 'assigned')).map((p) => p.userId))
  // Everyone active can be picked ("Who it's for" is only a label); people whose role the plan is for come first.
  const fits = (role: string) => (card.forRoles.length === 0 || card.forRoles.includes(role) ? 0 : 1)
  const choices = users
    .filter((u) => !onAlready.has(u.id))
    .sort((a, b) => fits(a.role) - fits(b.role) || (a.full_name ?? '').localeCompare(b.full_name ?? ''))
  const hasReports = userId ? eligibleOverrideManagerIds({ managerAssignments: managerLinks, activeUserIds: activeIds, onDate: from }).has(userId) : false
  const ownPay = !card.teamOnly && !teamOnlyAdd
  const teamWanted = lanes.length > 0 && (card.teamOnly || teamOnlyAdd || withTeam) && hasReports
  const rateNum = personalRate.trim() === '' ? null : Number(personalRate)
  const rateBad = rateNum !== null && (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 100)

  // "Already has a sale today" — only a start of TODAY can move a sale that already happened.
  useEffect(() => {
    setSalesNote(null)
    if (!userId || from !== today) return
    const ids = [...(ownPay ? [userId] : []), ...(teamWanted ? [userId, ...reportsOn(userId, managerLinks, activeIds, from)] : [])]
    if (ids.length === 0) return
    let stop = false
    fetch(`/api/admin/comp-plans/sales-on-date?date=${from}&user_ids=${Array.from(new Set(ids)).join(',')}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { sales?: Array<{ jobNumber: string | null; userId: string }> } | null) => {
        if (stop || !j?.sales?.length) return
        const own = j.sales.filter((s) => s.userId === userId && ownPay)
        const team = j.sales.filter((s) => !(s.userId === userId && ownPay))
        const n = (list: typeof own) => Array.from(new Set(list.map((s) => (s.jobNumber ? `#${s.jobNumber}` : 'a job')))).join(', ')
        const parts: string[] = []
        if (own.length) parts.push(`They already have a sale today (${n(own)}). It will be paid on this plan.`)
        if (team.length && teamWanted) parts.push(`Their team already sold today (${n(team)}). The team override will pay on it.`)
        setSalesNote(parts.join(' ') || null)
      })
      .catch(() => {})
    return () => {
      stop = true
    }
  }, [userId, from, today, ownPay, teamWanted, managerLinks, activeIds])

  async function save() {
    if (!userId || busy || !reason.trim() || from < today || rateBad) return
    setBusy(true)
    try {
      if (ownPay) {
        const res = await fetch('/api/admin/data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resource: 'user_comp_plan', user_id: userId, comp_plan_id: card.id, effective_from: from, override_percentage: rateNum, change_reason: reason.trim() }),
        })
        if (!res.ok) {
          toast.error(await errorOf(res, 'Could not put them on this plan'))
          return
        }
      }
      const failed: string[] = []
      if (teamWanted) {
        for (const lane of lanes) {
          const r = await fetch('/api/admin/comp-plan-overlays', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id: userId, comp_plan_id: card.id, lane, effective_from: from, change_reason: reason.trim() }),
          })
          if (!r.ok) failed.push(await errorOf(r, 'Team override not started'))
        }
      }
      // The card then shows "Team override not added" with a retry button for that person.
      if (failed.length) toast.error(ownPay ? `On the plan, but the team override was not added: ${failed[0]}` : failed[0])
      else toast.success('Saved')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const picked = users.find((u) => u.id === userId)
  const title = person ? `Add team override for ${person.name}` : `Add person to ${card.name}`
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={title}>
        <div className="flex flex-col gap-4">
          {!person && (
            <label className={label}>Person
              <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Pick someone…</option>
                {choices.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name || 'Unnamed'} · {roleLabel(u.role)}{currentPlanByUser.get(u.id) && ownPay ? ` · now on ${currentPlanByUser.get(u.id)}` : ''}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label className={label}>Starts
            <Input type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          {picked && ownPay && currentPlanByUser.get(picked.id) && (
            <p className="text-ui-sm text-ink">Their current plan ({currentPlanByUser.get(picked.id)}) ends the day before.</p>
          )}
          {ownPay && (
            <label className={label}>Their own % (optional; blank = the plan&apos;s rate)
              <Input inputMode="decimal" value={personalRate} onChange={(e) => setPersonalRate(e.target.value)} placeholder="Plan rate" aria-invalid={rateBad || undefined} />
            </label>
          )}
          {lanes.length > 0 && ownPay && (
            <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
              <Checkbox checked={withTeam} onChange={(e) => setWithTeam(e.target.checked)} disabled={!hasReports} />
              Team override too ({lanes.map((l) => `${card.team.find((t) => t.lane === l)?.ratePercent}% on ${laneWords(l, setterLane)}`).join('; ')})
            </label>
          )}
          {teamOnlyAdd && (
            <p className="text-ui-base text-ink">{lanes.map((l) => `${card.team.find((t) => t.lane === l)?.ratePercent}% on ${laneWords(l, setterLane)}`).join('; ')}</p>
          )}
          {userId && lanes.length > 0 && !hasReports && (
            <p className="rounded-ui border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm text-ink">
              Nobody reports to {picked?.full_name || person?.name || 'them'} on that date, so the team override can&apos;t start. Set who reports to them on the Users page, then add it here.
            </p>
          )}
          <label className={label}>Why (kept in payroll history)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {salesNote && <p className="rounded-ui border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm font-semibold text-ink" role="status">{salesNote}</p>}
        </div>
        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button
            type="button"
            className="w-full"
            onClick={save}
            loading={busy}
            disabled={!userId || !reason.trim() || from < today || rateBad || ((card.teamOnly || teamOnlyAdd) && !teamWanted)}
          >
            {person ? 'Add team override' : 'Add person'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Every part of this person's place on the card can still be undone (scheduled, or made today and starting today). */
export function allUndoable(person: CardPerson): boolean {
  const own = person.own?.kind === 'assigned' ? person.own : null
  return (own !== null || person.team.length > 0) && (!own || own.undoable) && person.team.every((t) => t.undoable)
}

export function EndPersonSheet({
  card,
  person,
  setterLane,
  today,
  onClose,
  onSaved,
}: {
  card: PlanCard
  person: CardPerson
  setterLane: boolean
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const own = person.own?.kind === 'assigned' ? person.own : null
  const undo = allUndoable(person)
  const startsToday = Boolean((own && own.from === today) || person.team.some((t) => t.from === today))
  const items = [
    ...(own ? [{ key: 'own', what: 'Their pay from this plan', cancel: undo || own.scheduled }] : []),
    ...person.team.map((t) => ({ key: t.assignmentId, what: `Team override on ${laneWords(t.lane, setterLane)}`, cancel: undo || t.scheduled })),
  ]
  const [to, setTo] = useState(today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    if (busy || !reason.trim() || to < today) return
    setBusy(true)
    const failed: string[] = []
    try {
      // Team override first: undoing a plan never leaves a team override behind it.
      for (const t of person.team) {
        const cancel = undo || t.scheduled
        const r = await fetch('/api/admin/comp-plan-overlays', {
          method: cancel ? 'DELETE' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cancel ? { assignment_id: t.assignmentId, change_reason: reason.trim(), undo: !t.scheduled } : { assignment_id: t.assignmentId, effective_to: to, change_reason: reason.trim() }),
        })
        if (!r.ok) failed.push(await errorOf(r, 'Could not change the team override'))
      }
      if (own) {
        const r = await fetch(`/api/admin/data?resource=user_comp_plan&id=${own.assignmentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ change_reason: reason.trim(), effective_to: to, undo: undo && !own.scheduled }),
        })
        if (!r.ok) failed.push(await errorOf(r, 'Could not change their plan'))
      }
      if (failed.length) toast.error(failed[0])
      else toast.success(undo ? 'Undone' : 'Ended')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const verb = undo ? (startsToday ? 'Undo' : 'Cancel') : 'End'
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={`${verb} ${person.name} on ${card.name}`}>
        <div className="flex flex-col gap-4">
          <ul className="list-disc pl-5 text-ui-base text-ink">
            {items.map((i) => <li key={i.key}>{i.what}{i.cancel ? (undo && startsToday ? ' (undone, as if it never started)' : ' (not started yet: cancelled)') : ''}</li>)}
          </ul>
          {undo && own?.from === today && (
            <p className="rounded-ui border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm text-ink">The plan they were on before today comes back exactly as it was.</p>
          )}
          {!undo && (
            <label className={label}>Last day it pays
              <Input type="date" min={today} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          )}
          {!undo && own && !own.scheduled && (
            <p className="rounded-ui border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm text-ink">
              After {shortDate(to, today)} {person.name} has no pay plan unless you put them on another one. Deals they are on will wait in payroll until they have one.
            </p>
          )}
          <label className={label}>Why (kept in payroll history)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={undo ? 'e.g. Picked the wrong person' : 'e.g. Moved to another plan'} />
          </label>
        </div>
        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={onClose} disabled={busy}>Back</Button>
          <Button type="button" variant="danger" className="w-full" onClick={save} loading={busy} disabled={!reason.trim() || to < today}>{verb}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Undo a team override rate change that has not paid anything yet (today's, made today, or one scheduled later). */
export function UndoRateSheet({
  card,
  change,
  lane,
  setterLane,
  today,
  onClose,
  onSaved,
}: {
  card: PlanCard
  change: { versionId: string; ratePercent: number; from: string }
  lane: Lane
  setterLane: boolean
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function save() {
    if (busy || !reason.trim()) return
    setBusy(true)
    try {
      const r = await fetch('/api/admin/comp-plan-overlays', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version_id: change.versionId, change_reason: reason.trim() }),
      })
      if (!r.ok) toast.error(await errorOf(r, 'Could not undo the change'))
      else toast.success('Change undone')
      onSaved()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={`Undo team override change on ${card.name}`}>
        <div className="flex flex-col gap-4">
          <p className="text-ui-base text-ink">
            {change.ratePercent}% on {laneWords(lane, setterLane)}, {change.from === today ? 'from today' : `from ${shortDate(change.from, today)}`}. The rate before it stays in place.
          </p>
          <label className={label}>Why (kept in payroll history)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Typed the wrong %" />
          </label>
        </div>
        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={onClose} disabled={busy}>Back</Button>
          <Button type="button" variant="danger" className="w-full" onClick={save} loading={busy} disabled={!reason.trim()}>Undo change</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
