'use client'

/**
 * Add person / End inside a plan card. Every write goes through the existing audited tools:
 *  - own pay: POST /api/admin/data { resource: 'user_comp_plan' } → assign_primary_comp_plan;
 *             DELETE /api/admin/data?resource=user_comp_plan → end_primary_comp_plan / cancel_scheduled_primary_comp_plan
 *  - team override: /api/admin/comp-plan-overlays POST (assign) / PATCH (end) / DELETE (cancel a scheduled one)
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

export function AddPersonSheet({
  card,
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
  const [userId, setUserId] = useState('')
  const [from, setFrom] = useState(today)
  const lanes: Lane[] = card.team.filter((t) => (t.ratePercent ?? 0) > 0 && (setterLane || t.lane === 'closer')).map((t) => t.lane)
  const [withTeam, setWithTeam] = useState(true)
  const [reason, setReason] = useState(`Put on ${card.name}`)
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
  const teamWanted = lanes.length > 0 && (card.teamOnly || withTeam) && hasReports

  // "Already has a sale today" — only a start of TODAY can move a sale that already happened.
  useEffect(() => {
    setSalesNote(null)
    if (!userId || from !== today) return
    const ids = [...(card.teamOnly ? [] : [userId]), ...(teamWanted ? [userId, ...reportsOn(userId, managerLinks, activeIds, from)] : [])]
    if (ids.length === 0) return
    let stop = false
    fetch(`/api/admin/comp-plans/sales-on-date?date=${from}&user_ids=${Array.from(new Set(ids)).join(',')}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { sales?: Array<{ jobNumber: string | null; userId: string }> } | null) => {
        if (stop || !j?.sales?.length) return
        const own = j.sales.filter((s) => s.userId === userId && !card.teamOnly)
        const team = j.sales.filter((s) => s.userId !== userId || card.teamOnly)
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
  }, [userId, from, today, card.teamOnly, teamWanted, managerLinks, activeIds])

  async function save() {
    if (!userId || busy || !reason.trim() || from < today) return
    setBusy(true)
    try {
      if (!card.teamOnly) {
        const res = await fetch('/api/admin/data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resource: 'user_comp_plan', user_id: userId, comp_plan_id: card.id, effective_from: from, override_percentage: null, change_reason: reason.trim() }),
        })
        if (!res.ok) {
          toast.error((await res.json().catch(() => ({}))).error || 'Could not put them on this plan')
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
          if (!r.ok) failed.push((await r.json().catch(() => ({}))).error || 'Team override not started')
        }
      }
      if (failed.length) toast.error(card.teamOnly ? failed[0] : `On the plan, but the team override did not start: ${failed[0]}`)
      else toast.success('Saved')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const person = users.find((u) => u.id === userId)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={`Add person to ${card.name}`}>
        <div className="flex flex-col gap-4">
          <label className={label}>Person
            <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Pick someone…</option>
              {choices.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || 'Unnamed'} · {roleLabel(u.role)}{currentPlanByUser.get(u.id) && !card.teamOnly ? ` · now on ${currentPlanByUser.get(u.id)}` : ''}
                </option>
              ))}
            </Select>
          </label>
          <label className={label}>Starts
            <Input type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          {person && !card.teamOnly && currentPlanByUser.get(person.id) && (
            <p className="text-ui-sm text-ink">Their current plan ({currentPlanByUser.get(person.id)}) ends the day before.</p>
          )}
          {lanes.length > 0 && !card.teamOnly && (
            <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
              <Checkbox checked={withTeam} onChange={(e) => setWithTeam(e.target.checked)} disabled={!hasReports} />
              Team override too ({lanes.map((l) => `${card.team.find((t) => t.lane === l)?.ratePercent}% on ${laneWords(l, setterLane)}`).join('; ')})
            </label>
          )}
          {userId && lanes.length > 0 && !hasReports && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm text-ink">
              Nobody reports to {person?.full_name || 'them'} on that date, so the team override can&apos;t start. Set who reports to them on the Users page, then add it here.
            </p>
          )}
          <label className={label}>Why (kept in payroll history)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {salesNote && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm font-semibold text-ink" role="status">{salesNote}</p>}
        </div>
        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" className="w-full" onClick={save} loading={busy} disabled={!userId || !reason.trim() || from < today || (card.teamOnly && !teamWanted)}>Add person</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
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
  const items = [
    ...(own ? [{ key: 'own', what: 'Their pay from this plan', scheduled: own.scheduled }] : []),
    ...person.team.map((t) => ({ key: t.assignmentId, what: `Team override on ${laneWords(t.lane, setterLane)}`, scheduled: t.scheduled })),
  ]
  const allScheduled = items.every((i) => i.scheduled)
  const [to, setTo] = useState(today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    if (busy || !reason.trim() || to < today) return
    setBusy(true)
    const failed: string[] = []
    try {
      if (own) {
        const r = await fetch(`/api/admin/data?resource=user_comp_plan&id=${own.assignmentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ change_reason: reason.trim(), effective_to: to }),
        })
        if (!r.ok) failed.push((await r.json().catch(() => ({}))).error || 'Could not end their plan')
      }
      for (const t of person.team) {
        const r = await fetch('/api/admin/comp-plan-overlays', {
          method: t.scheduled ? 'DELETE' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(t.scheduled ? { assignment_id: t.assignmentId, change_reason: reason.trim() } : { assignment_id: t.assignmentId, effective_to: to, change_reason: reason.trim() }),
        })
        if (!r.ok) failed.push((await r.json().catch(() => ({}))).error || 'Could not end the team override')
      }
      if (failed.length) toast.error(failed[0])
      else toast.success(allScheduled ? 'Cancelled' : 'Ended')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={`${allScheduled ? 'Cancel' : 'End'} ${person.name} on ${card.name}`}>
        <div className="flex flex-col gap-4">
          <ul className="list-disc pl-5 text-ui-base text-ink">
            {items.map((i) => <li key={i.key}>{i.what}{i.scheduled ? ' (not started yet: cancelled)' : ''}</li>)}
          </ul>
          {!allScheduled && (
            <label className={label}>Last day it pays
              <Input type="date" min={today} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          )}
          {own && !own.scheduled && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-ui-sm text-ink">
              After {shortDate(to, today)} {person.name} has no pay plan unless you put them on another one. Deals they are on will wait in payroll until they have one.
            </p>
          )}
          <label className={label}>Why (kept in payroll history)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Moved to another plan" />
          </label>
        </div>
        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          <Button type="button" variant="secondary" className="w-full" onClick={onClose} disabled={busy}>Back</Button>
          <Button type="button" variant="danger" className="w-full" onClick={save} loading={busy} disabled={!reason.trim() || to < today}>{allScheduled ? 'Cancel it' : 'End'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
