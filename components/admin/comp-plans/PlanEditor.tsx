'use client'

/**
 * New plan / Edit plan: "What does this plan pay?" as optional parts (lib/comp-plan-cards.ts), each showing only its
 * own fields. Saves through the existing tools: POST/PATCH /api/admin/data (resource comp_plan — versioned pay terms via
 * amend_comp_plan_version) and PUT /api/admin/comp-plan-overlays (team override %, an append-only rate version).
 * Nothing about any one company's plans is written here.
 */
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input, Select, Textarea } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import {
  EMPTY_PARTS,
  keepStoredIfSame,
  partsProblems,
  partsToPlanBody,
  planToParts,
  teamOverrideFromParts,
  type CardPlan,
  type Lane,
  type PayParts,
  type TeamLane,
} from '@/lib/comp-plan-cards'
import { getCompPlanPayabilityWarnings, hasBlockingCompPlanWarning } from '@/lib/comp-plan-payability'
import type { CompPlanRoleOption } from '@/lib/comp-plan-roles'
import { COMP_PLAN_UNIT_RATE_LABELS } from '@/lib/comp-plan-unit-types'
import { compPlanBodyChanged } from '@/lib/comp-plan-version'

export type EditorPlan = CardPlan & {
  description?: string | null
  is_default?: boolean | null
  is_manager_plan?: boolean | null
  personal_sales_enabled?: boolean | null
  team_override_enabled?: boolean | null
  team_overrides?: unknown[] | null
  weekly_minimum?: { amount: number; needsCheck?: boolean; prorate?: boolean; basis?: 'gross' | 'commission' } | null
  recurring_commission?: { mode: 'percent' | 'flat_per_payment' | 'flat_per_sale'; amount: number; months?: number; setterAmount?: number | null } | null
}

type BonusRow = { min: string; max: string; type: 'percentage' | 'flat'; value: string; metric: 'sits' | 'closing_rate' }

const box = 'rounded-xl border border-gray-300 p-3'
const optionRow = 'flex min-h-tap items-center gap-3 text-ui-base font-semibold text-ink'

export function laneWords(lane: Lane, setterLane: boolean): string {
  if (!setterLane) return 'their team’s sales'
  return lane === 'closer' ? 'sales their team closes' : 'deals their team sets'
}

export default function PlanEditor({
  open,
  onClose,
  onSaved,
  plan,
  team,
  peopleCount,
  roleOptions,
  setterLane,
  servicePlans,
  unitOptions,
  today,
}: {
  open: boolean
  onClose: () => void
  onSaved: () => void
  /** null = a new plan. */
  plan: EditorPlan | null
  team: TeamLane[]
  peopleCount: number
  roleOptions: CompPlanRoleOption[]
  setterLane: boolean
  servicePlans: boolean
  unitOptions: string[]
  today: string
}) {
  const start = useMemo(() => (plan ? planToParts(plan, team) : { parts: JSON.parse(JSON.stringify(EMPTY_PARTS)) as PayParts, representable: true }), [plan, team])
  const [parts, setParts] = useState<PayParts>(start.parts)
  const [name, setName] = useState(plan?.name ?? '')
  const [roles, setRoles] = useState<string[]>(plan?.applicable_roles ?? [])
  const [readme, setReadme] = useState(plan?.readme ?? '')
  const [bonuses, setBonuses] = useState<BonusRow[]>(
    (plan?.volume_bonuses ?? []).map((b) => ({
      min: String(b.min_volume ?? ''),
      max: b.max_volume == null ? '' : String(b.max_volume),
      type: b.bonus_type === 'percentage' ? 'percentage' : 'flat',
      value: String(b.bonus_value ?? ''),
      metric: b.tier_metric === 'closing_rate' ? 'closing_rate' : 'sits',
    }))
  )
  const [bonusOn, setBonusOn] = useState((plan?.volume_bonuses ?? []).length > 0)
  const wm = plan?.weekly_minimum
  const [minOn, setMinOn] = useState(Boolean(wm && Number(wm.amount) > 0))
  const [minAmount, setMinAmount] = useState(wm?.amount != null ? String(wm.amount) : '')
  const [minCheck, setMinCheck] = useState(wm?.needsCheck !== false)
  const [minProrate, setMinProrate] = useState(wm?.prorate !== false)
  const [minBasis, setMinBasis] = useState<'gross' | 'commission'>(wm?.basis === 'commission' ? 'commission' : 'gross')
  const rc = plan?.recurring_commission
  const [rcMode, setRcMode] = useState<'' | 'percent' | 'flat_per_payment' | 'flat_per_sale'>(rc?.mode ?? '')
  const [rcAmount, setRcAmount] = useState(rc?.amount != null ? String(rc.amount) : '')
  const [rcMonths, setRcMonths] = useState(rc?.months != null ? String(rc.months) : '12')
  const [rcSetter, setRcSetter] = useState(rc?.setterAmount != null ? String(rc.setterAmount) : '')
  const [effectiveFrom, setEffectiveFrom] = useState(today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const editing = Boolean(plan)
  const teamOnly = plan?.plan_purpose === 'management_overlay'
  const ownLocked = teamOnly || (editing && !start.representable)
  const lanesOffered: Lane[] = setterLane ? ['closer', 'setter'] : ['closer']

  const paysPerSale = ownLocked ? ['percentage', 'tiered', 'flat_rate', 'hybrid'].includes(String(plan?.plan_type)) : parts.ownPercent.on || parts.bySize.on || parts.perSale.on
  const hourlyOnly = !ownLocked && parts.hourly.on && !parts.ownPercent.on && !parts.bySize.on && !parts.perSale.on && !parts.perUnit.on

  const set = <K extends keyof PayParts>(key: K, value: Partial<PayParts[K]>) => setParts((p) => ({ ...p, [key]: { ...p[key], ...value } }))

  // ---- what would be saved ------------------------------------------------------------------------------------------
  const bonusBody = keepStoredIfSame(
    bonusOn && bonuses.length
      ? bonuses.map((b) => ({ min_volume: Number(b.min) || 0, max_volume: b.max.trim() === '' ? null : Number(b.max), bonus_type: b.type, bonus_value: Number(b.value) || 0, tier_metric: b.metric }))
      : null,
    plan?.volume_bonuses
  )
  const payBody: Record<string, unknown> = ownLocked && plan
    ? {
        plan_purpose: plan.plan_purpose,
        plan_type: plan.plan_type,
        base_percentage: plan.base_percentage,
        flat_amount: plan.flat_amount,
        hourly_rate: plan.hourly_rate,
        unit_rate: plan.unit_rate,
        unit_type: plan.unit_type,
        tiers: plan.tiers,
        hybrid_components: plan.hybrid_components,
      }
    : partsToPlanBody(parts, plan)
  // A team-override-only plan (stored, or what the ticked parts make) carries no own-pay extras.
  const teamOnlyNow = teamOnly || payBody.plan_purpose === 'management_overlay'
  const fullBody: Record<string, unknown> = {
    ...payBody,
    volume_bonuses: teamOnlyNow ? plan?.volume_bonuses ?? null : bonusBody,
    // Legacy manager flags are never rewritten by this screen (payroll does not read them).
    is_manager_plan: plan ? plan.is_manager_plan ?? false : parts.team.on,
    personal_sales_enabled: plan ? plan.personal_sales_enabled ?? true : true,
    team_override_enabled: plan ? plan.team_override_enabled ?? false : false,
    team_overrides: plan ? plan.team_overrides ?? null : null,
  }
  const payChanged = editing && plan ? compPlanBodyChanged(plan as unknown as Record<string, unknown>, fullBody) : false
  const wanted = teamOverrideFromParts(parts)
  const teamChanges: Array<{ lane: Lane; rate: number }> = []
  for (const lane of lanesOffered) {
    const now = team.find((t) => t.lane === lane)?.ratePercent ?? null
    const want = wanted && wanted.lanes.includes(lane) ? wanted.ratePercent : null
    if (want !== null && want !== now) teamChanges.push({ lane, rate: want })
    // Turning a lane off = 0% from the date (rate history is never deleted).
    if (want === null && now !== null && now !== 0) teamChanges.push({ lane, rate: 0 })
  }
  const needsDate = editing && (payChanged || teamChanges.length > 0)

  const problems = [
    ...(name.trim() ? [] : ['Give the plan a name.']),
    ...(ownLocked ? (parts.team.on || teamOnly ? partsProblems({ ...EMPTY_PARTS, team: parts.team }) : []) : partsProblems(parts)),
    ...(editing && !teamOnly && !ownLocked && !parts.ownPercent.on && !parts.bySize.on && !parts.perSale.on && !parts.hourly.on && !parts.perUnit.on
      ? ['This plan pays people on it for their own work. Keep at least one own pay part, or make a new team-override-only plan.']
      : []),
    ...(needsDate && !reason.trim() ? ['Say why the pay is changing (kept in payroll history).'] : []),
    ...(needsDate && effectiveFrom < today ? ['Pick today or a later start date.'] : []),
    ...(minOn && !(Number(minAmount) > 0) ? ['Enter the weekly minimum, or untick it.'] : []),
    ...(rcMode !== '' && !(Number(rcAmount) > 0) ? ['Enter the service plan amount, or choose "Pays nothing".'] : []),
    ...(bonusOn && bonuses.some((b) => b.min.trim() === '' || !(Number(b.value) > 0)) ? ['Each bonus needs a starting number and an amount.'] : []),
  ]
  const warnings = (payBody.plan_purpose ?? 'primary') === 'primary'
    ? getCompPlanPayabilityWarnings({
        plan_type: String(payBody.plan_type),
        base_percentage: payBody.base_percentage as number | null,
        flat_amount: payBody.flat_amount as number | null,
        hourly_rate: (payBody.hourly_rate as number | null) ?? (parts.hourly.on ? Number(parts.hourly.rate) : null),
        tiers: payBody.tiers as Array<{ rate: number }> | null,
        volume_bonuses: bonusBody,
      }).filter((w) => w.level === 'blocking')
    : []

  async function save() {
    if (problems.length || busy) return
    if (warnings.length && hasBlockingCompPlanWarning(warnings)) {
      if (!(await confirmDialog({ title: `This plan will not pay: ${warnings.map((w) => w.title).join(', ')}. Save it anyway?` }))) return
    }
    setBusy(true)
    try {
      const payload: Record<string, unknown> = {
        resource: 'comp_plan',
        id: plan?.id,
        name: name.trim(),
        description: plan?.description ?? null,
        ...fullBody,
        applicable_roles: roles,
        is_active: plan ? plan.is_active : true,
        is_default: plan ? plan.is_default ?? false : false,
        readme: readme.trim() || null,
        weekly_minimum: teamOnlyNow ? plan?.weekly_minimum ?? null : minOn ? { amount: Number(minAmount), needsCheck: minCheck, prorate: minProrate, basis: minBasis } : null,
        effective_from: effectiveFrom,
        change_reason: reason.trim(),
      }
      if (!teamOnlyNow && (servicePlans || rc)) {
        payload.recurring_commission = rcMode !== '' ? { mode: rcMode, amount: Number(rcAmount), months: parseInt(rcMonths, 10) || 12, setterAmount: rcSetter.trim() !== '' ? Number(rcSetter) : null } : null
      }

      // Editing pay: show what the last 4 weeks would have paid, old vs new, before saving (existing preview tool).
      if (editing && payChanged) {
        const pr = await fetch('/api/admin/comp-plans/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        const pv = pr.ok ? await pr.json().catch(() => null) : null
        if (pv?.changed) {
          const m = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
          const rows = (pv.people as Array<{ name: string; before: number; after: number }>).slice(0, 8).map((x) => `${x.name}: ${m(x.before)} to ${m(x.after)}`)
          if (!(await confirmDialog({ title: `Last 4 weeks, old plan vs new plan:\n\n${rows.join('\n')}\n\nSave this change?` }))) return
        }
      }

      const res = await fetch('/api/admin/data', { method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (json.code === 'confirm_backdate_required') toast.error('Pick today or a later date.')
        else toast.error(json.error || 'Could not save the plan')
        return
      }
      const planId = (plan?.id ?? json.id) as string | undefined
      const teamToSave = editing ? teamChanges : wanted ? wanted.lanes.filter((l) => lanesOffered.includes(l)).map((lane) => ({ lane, rate: wanted.ratePercent })) : []
      const failed: string[] = []
      for (const t of teamToSave) {
        if (!planId) break
        const r = await fetch('/api/admin/comp-plan-overlays', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ comp_plan_id: planId, lane: t.lane, override_percent: t.rate, effective_from: editing ? effectiveFrom : today, change_reason: editing ? reason.trim() : 'Set when the plan was made' }),
        })
        if (!r.ok) failed.push((await r.json().catch(() => ({}))).error || 'Team override not saved')
      }
      if (failed.length) toast.error(`Plan saved, but the team override was not: ${failed[0]}`)
      else toast.success(editing ? 'Plan saved' : 'Plan made')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  async function setActive(active: boolean) {
    if (!plan || busy) return
    if (!active) {
      const msg = peopleCount > 0
        ? `Turn off "${plan.name}"? ${peopleCount} ${peopleCount === 1 ? 'person is' : 'people are'} still on it and keep being paid on it until you move them. It moves to Old plans.`
        : `Turn off "${plan.name}"? It moves to Old plans.`
      if (!(await confirmDialog({ title: msg, destructive: true }))) return
    }
    setBusy(true)
    try {
      const res = active
        ? await fetch('/api/admin/data', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resource: 'comp_plan', id: plan.id, name: plan.name, description: plan.description ?? null, ...fullBody, ...pickStoredPay(plan), applicable_roles: plan.applicable_roles ?? [], is_active: true, is_default: plan.is_default ?? false, readme: plan.readme ?? null }) })
        : await fetch(`/api/admin/data?resource=comp_plan&id=${plan.id}`, { method: 'DELETE' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(json.error || 'Could not change the plan')
        return
      }
      toast.success(active ? 'Plan turned back on' : 'Plan turned off')
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const unitLabel = (u: string) => (COMP_PLAN_UNIT_RATE_LABELS[u] ?? `per ${u}`).replace(/^per /, 'Per ')

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={editing ? `Edit ${plan?.name}` : 'New plan'} className="sm:max-w-xl">
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">
            Plan name
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sales Manager" />
          </label>

          <fieldset className="flex flex-col gap-1">
            <legend className="text-ui-sm font-semibold text-ink">Who it&apos;s for</legend>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              {roleOptions.map((o) => (
                <label key={o.role} className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                  <Checkbox checked={roles.includes(o.role)} onChange={(e) => setRoles((r) => (e.target.checked ? [...r, o.role] : r.filter((x) => x !== o.role)))} />
                  {o.label}
                </label>
              ))}
            </div>
            {roles.filter((r) => !roleOptions.some((o) => o.role === r)).length > 0 && (
              <p className="text-ui-sm text-ink">Also saved: {roles.filter((r) => !roleOptions.some((o) => o.role === r)).join(', ')}</p>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-ui-sm font-semibold text-ink">What it pays (pick any)</legend>
            {ownLocked && (
              <p className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-2 text-ui-sm text-ink">
                {teamOnly
                  ? 'This plan pays a team override only. To pay their own sales too, make a new plan.'
                  : 'This plan’s pay was set up a way this screen can’t show part by part, so its own pay stays as it is. To change it, make a new plan.'}
              </p>
            )}

            {!ownLocked && (
              <>
                <div className={box}>
                  <label className={optionRow}><Checkbox checked={parts.ownPercent.on} onChange={(e) => set('ownPercent', { on: e.target.checked })} />Own sales %</label>
                  {parts.ownPercent.on && (
                    <label className="mt-2 flex flex-col gap-1 text-ui-sm text-ink">% of each sale they make
                      <Input inputMode="decimal" value={parts.ownPercent.rate} onChange={(e) => set('ownPercent', { rate: e.target.value })} placeholder="e.g. 7" />
                    </label>
                  )}
                </div>

                <div className={box}>
                  <label className={optionRow}><Checkbox checked={parts.bySize.on} onChange={(e) => set('bySize', { on: e.target.checked })} />Bigger sales pay a higher %</label>
                  {parts.bySize.on && (
                    <div className="mt-2 flex flex-col gap-2">
                      {parts.bySize.tiers.map((t, i) => (
                        <div key={i} className="grid grid-cols-3 gap-2">
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">From $<Input inputMode="decimal" value={t.min} onChange={(e) => set('bySize', { tiers: parts.bySize.tiers.map((x, j) => (j === i ? { ...x, min: e.target.value } : x)) })} /></label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">To $ (blank = up)<Input inputMode="decimal" value={t.max} onChange={(e) => set('bySize', { tiers: parts.bySize.tiers.map((x, j) => (j === i ? { ...x, max: e.target.value } : x)) })} /></label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">%<Input inputMode="decimal" value={t.rate} onChange={(e) => set('bySize', { tiers: parts.bySize.tiers.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) })} /></label>
                        </div>
                      ))}
                      <div className="grid grid-cols-2 gap-2">
                        <Button type="button" variant="secondary" onClick={() => set('bySize', { tiers: [...parts.bySize.tiers, { min: '', max: '', rate: '' }] })}>Add size</Button>
                        <Button type="button" variant="secondary" disabled={parts.bySize.tiers.length <= 1} onClick={() => set('bySize', { tiers: parts.bySize.tiers.slice(0, -1) })}>Remove last</Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className={box}>
                  <label className={optionRow}><Checkbox checked={parts.perSale.on} onChange={(e) => set('perSale', { on: e.target.checked })} />$ per sale</label>
                  {parts.perSale.on && (
                    <label className="mt-2 flex flex-col gap-1 text-ui-sm text-ink">Dollars for each sale they make
                      <Input inputMode="decimal" value={parts.perSale.amount} onChange={(e) => set('perSale', { amount: e.target.value })} placeholder="e.g. 250" />
                    </label>
                  )}
                </div>

                <div className={box}>
                  <label className={optionRow}><Checkbox checked={parts.hourly.on} onChange={(e) => set('hourly', { on: e.target.checked })} />Hourly pay</label>
                  {parts.hourly.on && (
                    <label className="mt-2 flex flex-col gap-1 text-ui-sm text-ink">Dollars an hour (clock or typed hours)
                      <Input inputMode="decimal" value={parts.hourly.rate} onChange={(e) => set('hourly', { rate: e.target.value })} placeholder="e.g. 18.50" />
                    </label>
                  )}
                </div>

                <div className={box}>
                  <label className={optionRow}><Checkbox checked={parts.perUnit.on} onChange={(e) => set('perUnit', { on: e.target.checked })} />$ per unit</label>
                  {parts.perUnit.on && (
                    <div className="mt-2 flex flex-col gap-2">
                      {parts.perUnit.rows.map((r, i) => (
                        <div key={i} className="grid grid-cols-2 gap-2">
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">Unit
                            <Select value={r.unitType} onChange={(e) => set('perUnit', { rows: parts.perUnit.rows.map((x, j) => (j === i ? { ...x, unitType: e.target.value } : x)) })}>
                              {Array.from(new Set([...unitOptions, r.unitType])).map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                            </Select>
                          </label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">Dollars
                            <Input inputMode="decimal" value={r.rate} onChange={(e) => set('perUnit', { rows: parts.perUnit.rows.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) })} />
                          </label>
                        </div>
                      ))}
                      <div className="grid grid-cols-2 gap-2">
                        <Button type="button" variant="secondary" onClick={() => set('perUnit', { rows: [...parts.perUnit.rows, { rate: '', unitType: unitOptions[0] ?? 'sale' }] })}>Add unit</Button>
                        <Button type="button" variant="secondary" disabled={parts.perUnit.rows.length <= 1} onClick={() => set('perUnit', { rows: parts.perUnit.rows.slice(0, -1) })}>Remove last</Button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            <div className={box}>
              <label className={optionRow}>
                <Checkbox checked={parts.team.on} disabled={teamOnly} onChange={(e) => set('team', { on: e.target.checked })} />Team override %
              </label>
              {parts.team.on && (
                <div className="mt-2 flex flex-col gap-2">
                  <label className="flex flex-col gap-1 text-ui-sm text-ink">% of sales by people who report to them
                    <Input inputMode="decimal" value={parts.team.rate} onChange={(e) => set('team', { rate: e.target.value })} placeholder="e.g. 1" />
                  </label>
                  {setterLane && (
                    <div className="flex flex-col">
                      {lanesOffered.map((lane) => (
                        <label key={lane} className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                          <Checkbox checked={parts.team.lanes.includes(lane)} onChange={(e) => set('team', { lanes: e.target.checked ? [...parts.team.lanes, lane] : parts.team.lanes.filter((l) => l !== lane) })} />
                          On {laneWords(lane, setterLane)}
                        </label>
                      ))}
                    </div>
                  )}
                  <p className="text-ui-sm text-ink">Also pays on their own sales while someone reports to them. Only direct reports count.</p>
                </div>
              )}
            </div>

            {!teamOnlyNow && (
              <>
                {/* Bonuses ride on per-sale pay (an hourly-only plan pays no per-sale lines to add them to). */}
                {(paysPerSale || bonusOn) && (
                <div className={box}>
                  <label className={optionRow}><Checkbox checked={bonusOn} onChange={(e) => { setBonusOn(e.target.checked); if (e.target.checked && bonuses.length === 0) setBonuses([{ min: '', max: '', type: 'flat', value: '', metric: setterLane ? 'sits' : 'closing_rate' }]) }} />Monthly bonus</label>
                  {bonusOn && (
                    <div className="mt-2 flex flex-col gap-3">
                      {bonuses.map((b, i) => (
                        <div key={i} className="grid grid-cols-2 gap-2">
                          <label className="col-span-2 flex flex-col gap-1 text-ui-sm text-ink">Measured by
                            <Select value={b.metric} onChange={(e) => setBonuses((all) => all.map((x, j) => (j === i ? { ...x, metric: e.target.value === 'sits' ? 'sits' : 'closing_rate' } : x)))}>
                              <option value="closing_rate">Close rate (%)</option>
                              {(setterLane || b.metric === 'sits') && <option value="sits">Sits in the month</option>}
                            </Select>
                          </label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">From<Input inputMode="decimal" value={b.min} onChange={(e) => setBonuses((all) => all.map((x, j) => (j === i ? { ...x, min: e.target.value } : x)))} /></label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">To (blank = up)<Input inputMode="decimal" value={b.max} onChange={(e) => setBonuses((all) => all.map((x, j) => (j === i ? { ...x, max: e.target.value } : x)))} /></label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">Pays
                            <Select value={b.type} onChange={(e) => setBonuses((all) => all.map((x, j) => (j === i ? { ...x, type: e.target.value === 'percentage' ? 'percentage' : 'flat' } : x)))}>
                              <option value="flat">$ once a month</option>
                              <option value="percentage">+% on each sale</option>
                            </Select>
                          </label>
                          <label className="flex flex-col gap-1 text-ui-sm text-ink">Amount<Input inputMode="decimal" value={b.value} onChange={(e) => setBonuses((all) => all.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} /></label>
                        </div>
                      ))}
                      <div className="grid grid-cols-2 gap-2">
                        <Button type="button" variant="secondary" onClick={() => setBonuses((all) => [...all, { min: '', max: '', type: 'flat', value: '', metric: setterLane ? 'sits' : 'closing_rate' }])}>Add bonus</Button>
                        <Button type="button" variant="secondary" disabled={bonuses.length <= 1} onClick={() => setBonuses((all) => all.slice(0, -1))}>Remove last</Button>
                      </div>
                    </div>
                  )}
                </div>
                )}

                {/* Weekly minimum = greater of a fixed amount or the pay (hourly-only plans have no commission to compare). */}
                {(!hourlyOnly || minOn) && (
                <div className={box}>
                  <label className={optionRow}><Checkbox checked={minOn} onChange={(e) => setMinOn(e.target.checked)} />Weekly minimum</label>
                  {minOn && (
                    <div className="mt-2 flex flex-col gap-1">
                      <label className="flex flex-col gap-1 text-ui-sm text-ink">Dollars a week (they get this or their pay, whichever is more)
                        <Input inputMode="decimal" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} placeholder="e.g. 500" />
                      </label>
                      <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink"><Checkbox checked={minCheck} onChange={(e) => setMinCheck(e.target.checked)} />Only when the office confirms they met the week</label>
                      <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink"><Checkbox checked={minProrate} onChange={(e) => setMinProrate(e.target.checked)} />Scale it for a short or long pay week</label>
                      <label className="flex flex-col gap-1 text-ui-sm text-ink">Compare it with
                        <Select value={minBasis} onChange={(e) => setMinBasis(e.target.value === 'commission' ? 'commission' : 'gross')}>
                          <option value="gross">Everything earned that week</option>
                          <option value="commission">Commission only</option>
                        </Select>
                      </label>
                    </div>
                  )}
                </div>
                )}

                {(servicePlans || rc) && (
                  <div className={box}>
                    <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">Service plans they sell
                      <Select value={rcMode} onChange={(e) => setRcMode(e.target.value as typeof rcMode)}>
                        <option value="">Pays nothing</option>
                        <option value="percent">% of each paid bill</option>
                        <option value="flat_per_payment">$ for each paid bill</option>
                        <option value="flat_per_sale">$ once per plan sold</option>
                      </Select>
                    </label>
                    {rcMode !== '' && (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-1 text-ui-sm text-ink">{rcMode === 'percent' ? '%' : 'Dollars'}<Input inputMode="decimal" value={rcAmount} onChange={(e) => setRcAmount(e.target.value)} /></label>
                        <label className="flex flex-col gap-1 text-ui-sm text-ink">For the first months<Input inputMode="numeric" value={rcMonths} onChange={(e) => setRcMonths(e.target.value)} /></label>
                        <label className="col-span-2 flex flex-col gap-1 text-ui-sm text-ink">Setter share (optional){/* roofing-ok: setter is a sales role in every industry */}<Input inputMode="decimal" value={rcSetter} onChange={(e) => setRcSetter(e.target.value)} placeholder="blank = none" /></label>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </fieldset>

          {needsDate && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">New pay starts
                <Input type="date" min={today} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">Why
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Raised after review" />
              </label>
              <p className="text-ui-sm text-ink sm:col-span-2">Sales before this date keep the old pay.</p>
            </div>
          )}

          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">
            Notes for people on this plan (they see this)
            <Textarea value={readme} onChange={(e) => setReadme(e.target.value)} rows={3} />
          </label>

          {warnings.length > 0 && (
            <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-ui-sm font-semibold text-red-900" role="alert">
              Will not pay: {warnings.map((w) => w.title).join(', ')}
            </p>
          )}
          {problems.length > 0 && (
            <ul className="list-disc pl-5 text-ui-sm text-ink" aria-live="polite">
              {problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
        </div>

        <DialogFooter className="sm:grid sm:grid-cols-2 sm:gap-2">
          {editing && plan && (
            <Button type="button" variant="secondary" className="w-full" disabled={busy} onClick={() => setActive(!plan.is_active)}>
              {plan.is_active ? 'Turn plan off' : 'Turn plan back on'}
            </Button>
          )}
          <Button type="button" variant="secondary" className="w-full" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" className="w-full sm:col-span-2" disabled={problems.length > 0} loading={busy} onClick={save}>
            {editing ? 'Save plan' : 'Make plan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The stored pay columns of a plan, unchanged (turning a plan back on never touches its pay). */
function pickStoredPay(plan: EditorPlan): Record<string, unknown> {
  return {
    plan_purpose: plan.plan_purpose,
    plan_type: plan.plan_type,
    base_percentage: plan.base_percentage,
    flat_amount: plan.flat_amount,
    hourly_rate: plan.hourly_rate,
    unit_rate: plan.unit_rate,
    unit_type: plan.unit_type,
    tiers: plan.tiers,
    hybrid_components: plan.hybrid_components,
    volume_bonuses: plan.volume_bonuses,
    is_manager_plan: plan.is_manager_plan ?? false,
    personal_sales_enabled: plan.personal_sales_enabled ?? true,
    team_override_enabled: plan.team_override_enabled ?? false,
    team_overrides: plan.team_overrides ?? null,
  }
}
