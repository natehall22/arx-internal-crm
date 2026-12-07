/**
 * The comp plans screen in one section (Nathan, 2026-12-07): one card per plan, reading the SAME rows payroll reads.
 * Pure — no database, no pay math. Nothing here decides what anyone is paid; it only says, in plain words, what the
 * stored plan pays and who is on it today.
 *
 *  - "Own sales" etc. come from the plan's own columns (comp_plans), exactly the fields
 *    lib/calculate-commission-from-plan.ts, lib/payroll-hourly-rate.ts and lib/comp-plan-period-unit-earnings.ts read.
 *  - "Team override" comes from management_comp_overlay_plan_versions for THIS plan (migration 202612070040 lets a
 *    primary plan carry them; a management_overlay plan is a team-override-only plan).
 *  - "People on this plan" = primary assignments on this plan, overlay assignments on this plan, and people the role
 *    default covers (same rule as lib/comp-plan-defaults.ts defaultWindowsForUser: active, not a test account, the
 *    default has started, and no assignment of their own has started yet).
 *
 * The editor's "pay parts" (planToParts / partsToPlanBody) map a plan to optional parts and back. Parts that payroll
 * reads by plan type are written; everything else is carried over from the stored plan untouched, so opening and saving
 * a plan without changing its pay never creates a new pay version.
 */

import { formatCompPlanUnitRateLabel } from '@/lib/comp-plan-unit-types'
import { formatVolumeBonusTierRange } from '@/lib/volume-bonus-display'

import type { ManagementOverlayLane } from '@/lib/management-comp-overlay'

/** A team override lane — the one definition lives in lib/management-comp-overlay.ts. */
export type Lane = ManagementOverlayLane

export type CardPlan = {
  id: string
  name: string
  is_active: boolean
  plan_purpose: 'primary' | 'management_overlay' | string
  plan_type: string
  base_percentage: number | string | null
  flat_amount: number | string | null
  hourly_rate: number | string | null
  unit_rate: number | string | null
  unit_type: string | null
  tiers: Array<{ min: number; max: number | null; rate: number }> | null
  volume_bonuses: Array<{ min_volume: number; max_volume: number | null; bonus_type: string; bonus_value: number; tier_metric?: string | null }> | null
  hybrid_components: Array<{ type: string; rate: number | string; unit_type?: string | null; description?: string | null }> | null
  weekly_minimum?: { amount: number; needsCheck?: boolean } | null
  recurring_commission?: { mode: string; amount: number; months?: number } | null
  applicable_roles: string[] | null
  readme?: string | null
}

export type CardPrimaryAssignment = {
  id: string
  user_id: string
  comp_plan_id: string
  effective_from: string
  effective_to: string | null
  override_percentage?: number | string | null
  /** Company calendar day the row was made (server-computed); with effective_from = today it can be undone today. */
  created_on?: string | null
}

export type CardOverlayAssignment = {
  id: string
  user_id: string
  comp_plan_id: string
  lane: Lane
  effective_from: string
  effective_to: string | null
  created_on?: string | null
}

export type CardOverlayVersion = { id?: string; comp_plan_id: string; lane: Lane; override_percent: number | string; effective_from: string; created_on?: string | null }

export type CardUser = { id: string; full_name: string | null; role: string; is_test_account?: boolean | null }

export type CardDefault = { role: string; comp_plan_id: string; effective_from: string }

export type PayLine = { label: string; value: string }

export type TeamLane = {
  lane: Lane
  /** Rate in force today; null = none yet. */
  ratePercent: number | null
  /** A different rate that starts later. */
  next: { ratePercent: number; from: string } | null
  /** A rate change that can still be undone: today's (made today) or one scheduled later. */
  change: { versionId: string; ratePercent: number; from: string } | null
}

export type CardPerson = {
  userId: string
  name: string
  /** On this plan's own pay (an assignment, or the role default). */
  own: null | { kind: 'assigned'; assignmentId: string; from: string; to: string | null; scheduled: boolean; undoable: boolean; personalRate: number | null } | { kind: 'default'; role: string }
  /** Team override lanes they hold on this plan. */
  team: Array<{ assignmentId: string; lane: Lane; from: string; to: string | null; scheduled: boolean; undoable: boolean }>
  /** Team lanes this plan pays that they do not have (e.g. the team-override step failed or was skipped). */
  missingTeam: Lane[]
}

export type PlanCard = {
  id: string
  name: string
  isActive: boolean
  teamOnly: boolean
  forRoles: string[]
  lines: PayLine[]
  team: TeamLane[]
  people: CardPerson[]
  /** Roles whose current default is this plan. */
  defaultFor: string[]
}

export type DefaultWarning = { role: string; planId: string; planName: string }

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const money = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
const pct = (n: number): string => `${Number(n.toFixed(2))}%`

/** "Oct 23" (or "Oct 23, 2027" outside this year) for a YYYY-MM-DD date. Pure calendar date: never shifted by a zone. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function shortDate(ymd: string, today: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return ymd
  return `${MONTHS[m - 1]} ${d}${ymd.slice(0, 4) === today.slice(0, 4) ? '' : `, ${y}`}`
}

/** Scheduled, or started today and made today: can still be cancelled (same-day undo, migration 202612070040). */
export const canUndo = (row: { effective_from: string; created_on?: string | null }, today: string): boolean =>
  row.effective_from > today || (row.effective_from === today && row.created_on === today)

const isCurrentOrLater = (row: { effective_from: string; effective_to: string | null }, today: string) =>
  row.effective_to === null || row.effective_to >= today

/** The hourly rate payroll pays on this plan: the plan-level rate when set, else a hybrid's hourly part (payroll-hourly-rate.ts). */
export function paidHourlyRate(plan: CardPlan): number | null {
  const planRate = num(plan.hourly_rate)
  if (planRate !== null && planRate > 0) return planRate
  if (plan.plan_type !== 'hybrid') return planRate
  const c = (plan.hybrid_components ?? []).find((x) => x.type === 'hourly' && (num(x.rate) ?? 0) > 0)
  return c ? num(c.rate) : null
}

/** Plain lines for what a plan pays on its own (not the team override). */
export function describeOwnPay(plan: CardPlan): PayLine[] {
  const lines: PayLine[] = []
  if (plan.plan_purpose === 'management_overlay') return lines
  const t = plan.plan_type
  if (t === 'percentage') {
    const r = num(plan.base_percentage)
    lines.push({ label: 'Own sales', value: r ? `${pct(r)} of each sale` : 'Not set' })
  } else if (t === 'tiered') {
    const tiers = plan.tiers ?? []
    lines.push({
      label: 'Own sales',
      value: tiers.length
        ? tiers.map((x) => `${pct(Number(x.rate))} on ${money(Number(x.min))}${x.max == null ? '+' : `–${money(Number(x.max))}`}`).join(', ')
        : 'Not set',
    })
  } else if (t === 'flat_rate') {
    const a = num(plan.flat_amount)
    lines.push({ label: 'Per sale', value: a ? `${money(a)} each sale` : 'Not set' })
  } else if (t === 'hourly') {
    const h = num(plan.hourly_rate)
    lines.push({ label: 'Hourly', value: h ? `${money(h)} an hour` : 'Not set' })
  } else if (t === 'unit_based') {
    const u = num(plan.unit_rate)
    lines.push({ label: 'Per unit', value: u ? `${money(u)} ${formatCompPlanUnitRateLabel(plan.unit_type).toLowerCase()}` : 'Not set' })
  } else if (t === 'hybrid') {
    const parts = plan.hybrid_components ?? []
    const hourlyRate = num(plan.hourly_rate)
    for (const c of parts) {
      const r = num(c.rate)
      if (r === null) continue
      if (c.type === 'percentage') lines.push({ label: 'Own sales', value: `${pct(r)} of each sale` })
      else if (c.type === 'flat_per_job') lines.push({ label: 'Per sale', value: `${money(r)} each sale` })
      // payroll-hourly-rate.ts: a plan-level hourly rate wins over the component.
      else if (c.type === 'hourly') lines.push({ label: 'Hourly', value: `${money(hourlyRate && hourlyRate > 0 ? hourlyRate : r)} an hour` })
      else if (c.type === 'per_unit') lines.push({ label: 'Per unit', value: `${money(r)} ${formatCompPlanUnitRateLabel(c.unit_type ?? null).toLowerCase()}` })
    }
    if (lines.length === 0) lines.push({ label: 'Pay', value: 'Not set' })
  }
  for (const b of plan.volume_bonuses ?? []) {
    const v = num(b.bonus_value) ?? 0
    lines.push({ label: 'Bonus', value: `${b.bonus_type === 'percentage' ? `+${pct(v)}` : money(v)} at ${formatVolumeBonusTierRange(b)} a month` })
  }
  const wm = plan.weekly_minimum
  if (wm && num(wm.amount)) lines.push({ label: 'Weekly minimum', value: `${money(Number(wm.amount))}${wm.needsCheck !== false ? ' when the office confirms' : ''}` })
  const rc = plan.recurring_commission
  if (rc && num(rc.amount)) {
    const a = Number(rc.amount)
    const what = rc.mode === 'percent' ? `${pct(a)} of each paid service plan bill` : rc.mode === 'flat_per_payment' ? `${money(a)} per paid service plan bill` : `${money(a)} per service plan sold`
    lines.push({ label: 'Service plans', value: rc.months ? `${what}, first ${rc.months} months` : what })
  }
  return lines
}

/** Team override per lane: the version in force today and any later one. */
export function teamLanes(planId: string, versions: readonly CardOverlayVersion[], today: string): TeamLane[] {
  const out: TeamLane[] = []
  for (const lane of ['closer', 'setter'] as const) {
    const mine = versions.filter((v) => v.comp_plan_id === planId && v.lane === lane).sort((a, b) => a.effective_from.localeCompare(b.effective_from))
    if (mine.length === 0) continue
    const now = [...mine].reverse().find((v) => v.effective_from <= today) ?? null
    const later = mine.find((v) => v.effective_from > today) ?? null
    const undoable = [...mine].reverse().find((v) => v.id && canUndo(v, today)) ?? null
    out.push({
      lane,
      ratePercent: now ? Number(now.override_percent) : null,
      next: later && (now === null || Number(later.override_percent) !== Number(now.override_percent)) ? { ratePercent: Number(later.override_percent), from: later.effective_from } : null,
      change: undoable ? { versionId: undoable.id as string, ratePercent: Number(undoable.override_percent), from: undoable.effective_from } : null,
    })
  }
  return out
}

/** The current default per role (latest row that has started). */
export function currentDefaults(defaults: readonly CardDefault[], today: string): Map<string, CardDefault> {
  const out = new Map<string, CardDefault>()
  for (const d of [...defaults].filter((x) => x.effective_from <= today).sort((a, b) => b.effective_from.localeCompare(a.effective_from))) {
    if (!out.has(d.role)) out.set(d.role, d)
  }
  return out
}

/** Defaults that point at a plan nobody can be put on any more: shown in red, never changed by code. */
export function inactiveDefaultWarnings(plans: readonly CardPlan[], defaults: readonly CardDefault[], today: string): DefaultWarning[] {
  const byId = new Map(plans.map((p) => [p.id, p]))
  const out: DefaultWarning[] = []
  for (const d of Array.from(currentDefaults(defaults, today).values())) {
    const p = byId.get(d.comp_plan_id)
    if (p && !p.is_active) out.push({ role: d.role, planId: p.id, planName: p.name })
  }
  return out.sort((a, b) => a.role.localeCompare(b.role))
}

export function buildPlanCards(input: {
  plans: readonly CardPlan[]
  primary: readonly CardPrimaryAssignment[]
  overlays: readonly CardOverlayAssignment[]
  overlayVersions: readonly CardOverlayVersion[]
  /** Active people only. */
  users: readonly CardUser[]
  defaults: readonly CardDefault[]
  today: string
  /** People with at least one active direct report today (a team override needs one). Not given = nobody. */
  managersToday?: ReadonlySet<string>
  /** Team override lanes this company uses (setter only with canvassing). Not given = closer only. */
  lanesInUse?: readonly Lane[]
}): { active: PlanCard[]; old: PlanCard[] } {
  const { today } = input
  const usersById = new Map(input.users.map((u) => [u.id, u]))
  const nameOf = (id: string) => usersById.get(id)?.full_name || 'Unnamed'
  const defaultsNow = currentDefaults(input.defaults, today)
  const startedAssignment = new Set(input.primary.filter((a) => a.effective_from <= today).map((a) => a.user_id))

  const cards = input.plans.map((plan): PlanCard => {
    const people = new Map<string, CardPerson>()
    const person = (userId: string): CardPerson => {
      let p = people.get(userId)
      if (!p) {
        p = { userId, name: nameOf(userId), own: null, team: [], missingTeam: [] }
        people.set(userId, p)
      }
      return p
    }
    for (const a of input.primary) {
      if (a.comp_plan_id !== plan.id || !usersById.has(a.user_id) || !isCurrentOrLater(a, today)) continue
      const p = person(a.user_id)
      const scheduled = a.effective_from > today
      // A current row wins over a scheduled one for the same person (the scheduled one shows on its own plan).
      if (p.own && p.own.kind === 'assigned' && !p.own.scheduled && scheduled) continue
      p.own = { kind: 'assigned', assignmentId: a.id, from: a.effective_from, to: a.effective_to, scheduled, undoable: canUndo(a, today), personalRate: num(a.override_percentage) }
    }
    const defaultRoles = Array.from(defaultsNow.values()).filter((d) => d.comp_plan_id === plan.id).map((d) => d.role)
    for (const u of input.users) {
      if (!defaultRoles.includes(u.role) || u.is_test_account === true || startedAssignment.has(u.id)) continue
      const p = person(u.id)
      if (!p.own) p.own = { kind: 'default', role: u.role }
    }
    for (const o of input.overlays) {
      if (o.comp_plan_id !== plan.id || !usersById.has(o.user_id) || !isCurrentOrLater(o, today)) continue
      person(o.user_id).team.push({ assignmentId: o.id, lane: o.lane, from: o.effective_from, to: o.effective_to, scheduled: o.effective_from > today, undoable: canUndo(o, today) })
    }
    let team = teamLanes(plan.id, input.overlayVersions, today)
    // A team-override-only plan nobody has been put on yet: its starting rate is the plan's own rate.
    if (plan.plan_purpose === 'management_overlay' && team.length === 0 && num(plan.base_percentage) !== null) {
      team = [{ lane: 'closer', ratePercent: num(plan.base_percentage), next: null, change: null }]
    }
    // "Team override not added": only for someone ASSIGNED to this plan (not on it by role default) who has someone
    // reporting to them today, and only lanes this company uses.
    const lanesInUse = input.lanesInUse ?? ['closer']
    const paying = team.filter((t) => (t.ratePercent ?? 0) > 0 && lanesInUse.includes(t.lane)).map((t) => t.lane)
    for (const p of Array.from(people.values())) {
      if (p.own?.kind === 'assigned' && input.managersToday?.has(p.userId)) p.missingTeam = paying.filter((lane) => !p.team.some((t) => t.lane === lane))
    }
    return {
      id: plan.id,
      name: plan.name,
      isActive: plan.is_active,
      teamOnly: plan.plan_purpose === 'management_overlay',
      forRoles: plan.applicable_roles ?? [],
      lines: describeOwnPay(plan),
      team,
      people: Array.from(people.values()).sort((a, b) => a.name.localeCompare(b.name)),
      defaultFor: defaultRoles,
    }
  })
  const byName = (a: PlanCard, b: PlanCard) => a.name.localeCompare(b.name)
  return { active: cards.filter((c) => c.isActive).sort(byName), old: cards.filter((c) => !c.isActive).sort(byName) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pay parts (the New plan / Edit plan form)

export type UnitPart = { rate: string; unitType: string; description?: string | null }

export type PayParts = {
  ownPercent: { on: boolean; rate: string; description?: string | null }
  /** "Bigger sales pay more" — a tiered plan. Cannot be combined with other own-pay parts (the engine has no tier part in a mix). */
  bySize: { on: boolean; tiers: Array<{ min: string; max: string; rate: string }> }
  perSale: { on: boolean; amount: string; description?: string | null }
  hourly: { on: boolean; rate: string; description?: string | null }
  perUnit: { on: boolean; rows: UnitPart[] }
  team: { on: boolean; rate: string; lanes: Lane[] }
}

export const EMPTY_PARTS: PayParts = {
  ownPercent: { on: false, rate: '' },
  bySize: { on: false, tiers: [{ min: '0', max: '', rate: '' }] },
  perSale: { on: false, amount: '' },
  hourly: { on: false, rate: '' },
  perUnit: { on: false, rows: [{ rate: '', unitType: 'sale' }] },
  team: { on: false, rate: '', lanes: ['closer'] },
}

const s = (v: unknown): string => (v === null || v === undefined ? '' : String(Number(v)))

/**
 * A stored plan as parts. `representable: false` when the plan holds a shape the parts cannot show exactly (two % parts,
 * two hourly parts, two $ per sale parts, or an unknown part) — the editor then leaves its pay alone.
 */
export function planToParts(plan: CardPlan, team: readonly TeamLane[]): { parts: PayParts; representable: boolean } {
  const parts: PayParts = JSON.parse(JSON.stringify(EMPTY_PARTS))
  let representable = true
  const t = plan.plan_type
  if (plan.plan_purpose !== 'management_overlay') {
    if (t === 'percentage') parts.ownPercent = { on: true, rate: s(plan.base_percentage) }
    else if (t === 'tiered') parts.bySize = { on: true, tiers: (plan.tiers ?? []).map((x) => ({ min: s(x.min), max: x.max == null ? '' : s(x.max), rate: s(x.rate) })) }
    else if (t === 'flat_rate') parts.perSale = { on: true, amount: s(plan.flat_amount) }
    else if (t === 'hourly') parts.hourly = { on: true, rate: s(plan.hourly_rate) }
    else if (t === 'unit_based') parts.perUnit = { on: true, rows: [{ rate: s(plan.unit_rate), unitType: plan.unit_type || 'sale' }] }
    else if (t === 'hybrid') {
      const rows: UnitPart[] = []
      const seen = new Set<string>()
      for (const c of plan.hybrid_components ?? []) {
        if (c.type === 'per_unit') {
          rows.push({ rate: s(c.rate), unitType: c.unit_type || 'sale', description: c.description ?? null })
          continue
        }
        if (seen.has(c.type)) representable = false
        seen.add(c.type)
        if (c.type === 'percentage') parts.ownPercent = { on: true, rate: s(c.rate), description: c.description ?? null }
        else if (c.type === 'flat_per_job') parts.perSale = { on: true, amount: s(c.rate), description: c.description ?? null }
        else if (c.type === 'hourly') parts.hourly = { on: true, rate: s(paidHourlyRate(plan)), description: c.description ?? null }
        else representable = false
      }
      if (rows.length) parts.perUnit = { on: true, rows }
    } else representable = false
  }
  // A lane at 0% is switched off (lib/management-comp-overlay.ts): not shown as a part.
  const lanes = team.filter((l) => l.ratePercent !== null && l.ratePercent > 0)
  if (lanes.length) {
    const rates = new Set(lanes.map((l) => l.ratePercent))
    parts.team = { on: true, rate: s(lanes[0].ratePercent), lanes: lanes.map((l) => l.lane) }
    if (rates.size > 1) representable = false
  } else if (plan.plan_purpose === 'management_overlay') {
    parts.team = { on: true, rate: s(plan.base_percentage), lanes: ['closer'] }
  }
  return { parts, representable }
}

export type PartsProblem = string

/** What is wrong with the parts, in plain words ([] = fine). */
export function partsProblems(parts: PayParts): PartsProblem[] {
  const out: string[] = []
  const pos = (v: string) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) > 0
  const own = [parts.ownPercent.on, parts.perSale.on, parts.hourly.on, parts.perUnit.on].filter(Boolean).length
  if (!parts.bySize.on && own === 0 && !parts.team.on) out.push('Pick at least one thing this plan pays.')
  if (parts.bySize.on && own > 0) out.push('"Bigger sales pay more" cannot be mixed with other pay yet. Use one or the other.')
  if (parts.ownPercent.on && !pos(parts.ownPercent.rate)) out.push('Enter the own sales %.')
  if (parts.ownPercent.on && Number(parts.ownPercent.rate) > 100) out.push('Own sales % cannot be over 100.')
  if (parts.perSale.on && !pos(parts.perSale.amount)) out.push('Enter the $ per sale.')
  if (parts.hourly.on && !pos(parts.hourly.rate)) out.push('Enter the hourly rate.')
  if (parts.perUnit.on && parts.perUnit.rows.some((r) => !pos(r.rate))) out.push('Enter the $ for each unit.')
  if (parts.bySize.on) {
    if (parts.bySize.tiers.length === 0 || parts.bySize.tiers.some((x) => !pos(x.rate) || x.min.trim() === '' || !Number.isFinite(Number(x.min)))) out.push('Each sale size needs a starting $ and a %.')
  }
  if (parts.team.on) {
    const r = Number(parts.team.rate)
    if (parts.team.rate.trim() === '' || !Number.isFinite(r) || r < 0) out.push('Enter the team override %.')
    else if (r > 25) out.push('Team override cannot be over 25% (check for a typo).')
    else if (Math.round(r * 100) !== r * 100) out.push('Team override can have at most 2 decimals.')
    if (parts.team.lanes.length === 0) out.push('Pick whose sales the team override pays on.')
  }
  return out
}

type Body = Record<string, unknown>

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canon(x)])) : v

/**
 * The stored rows when the new ones say the same thing (key order aside). Plan bodies are compared as JSON text
 * (lib/comp-plan-version.ts), and the database hands rows back in its own key order, so an untouched tier list rebuilt
 * by the form would otherwise look like a pay change.
 */
export function keepStoredIfSame<T>(next: T[] | null, stored: unknown): T[] | null {
  if (!next || !Array.isArray(stored)) return next
  return JSON.stringify(canon(next)) === JSON.stringify(canon(stored)) ? (stored as T[]) : next
}

/**
 * The plan columns for these parts. `previous` = the stored plan when editing: any pay column the new plan type does not
 * read keeps its stored value (so an untouched plan is byte-identical), and legacy manager flags are never rewritten.
 * Team override is NOT a plan column (it is a rate version) — see teamOverrideFromParts.
 */
export function partsToPlanBody(parts: PayParts, previous?: CardPlan | null): Body {
  const n = (v: string) => (v.trim() === '' ? null : Number(v))
  const own = [parts.ownPercent.on, parts.perSale.on, parts.hourly.on, parts.perUnit.on].filter(Boolean).length
  const ownUnitRows = parts.perUnit.on ? parts.perUnit.rows : []
  let body: Body
  if (!parts.bySize.on && own === 0) {
    // Team override only.
    body = { plan_purpose: 'management_overlay', plan_type: 'percentage', base_percentage: n(parts.team.rate) }
  } else if (parts.bySize.on) {
    const tiers = parts.bySize.tiers.map((x) => ({ min: Number(x.min) || 0, max: x.max.trim() === '' ? null : Number(x.max), rate: Number(x.rate) || 0 }))
    body = { plan_type: 'tiered', tiers: keepStoredIfSame(tiers, previous?.tiers) }
  } else if (own === 1 && ownUnitRows.length <= 1 && previous?.plan_type !== 'hybrid') {
    // (A stored hybrid stays a hybrid even with one part left, so an untouched save is never a new pay version.)
    if (parts.ownPercent.on) body = { plan_type: 'percentage', base_percentage: n(parts.ownPercent.rate) }
    else if (parts.perSale.on) body = { plan_type: 'flat_rate', flat_amount: n(parts.perSale.amount) }
    else if (parts.hourly.on) body = { plan_type: 'hourly', hourly_rate: n(parts.hourly.rate) }
    else body = { plan_type: 'unit_based', unit_rate: n(ownUnitRows[0].rate), unit_type: ownUnitRows[0].unitType }
  } else {
    const comps: Array<Record<string, unknown>> = []
    const withDesc = (c: Record<string, unknown>, d?: string | null) => (d !== undefined && d !== null ? { ...c, description: d } : c)
    const prevHybrid = previous?.plan_type === 'hybrid'
    // What payroll pays per hour today (plan-level rate first, lib/payroll-hourly-rate.ts); unchanged = keep both fields.
    const hourlyUnchanged = prevHybrid && parts.hourly.on && Number(parts.hourly.rate) === paidHourlyRate(previous!)
    // Order follows the stored plan when editing so an untouched hybrid compares equal.
    const order = (previous?.hybrid_components ?? []).map((c) => c.type)
    const pushed = new Set<string>()
    const pushType = (type: string) => {
      if (pushed.has(type)) return
      pushed.add(type)
      if (type === 'hourly' && parts.hourly.on) {
        const storedHourly = prevHybrid ? (previous!.hybrid_components ?? []).find((c) => c.type === 'hourly') : undefined
        comps.push(storedHourly && hourlyUnchanged ? (storedHourly as Record<string, unknown>) : withDesc({ type: 'hourly', rate: Number(parts.hourly.rate) }, parts.hourly.description))
      }
      if (type === 'percentage' && parts.ownPercent.on) comps.push(withDesc({ type: 'percentage', rate: Number(parts.ownPercent.rate) }, parts.ownPercent.description))
      if (type === 'flat_per_job' && parts.perSale.on) comps.push(withDesc({ type: 'flat_per_job', rate: Number(parts.perSale.amount) }, parts.perSale.description))
      if (type === 'per_unit') for (const r of ownUnitRows) comps.push(withDesc({ type: 'per_unit', rate: Number(r.rate), unit_type: r.unitType }, r.description))
    }
    for (const t of [...order, 'hourly', 'percentage', 'flat_per_job', 'per_unit']) pushType(t)
    // An unchanged part keeps the stored object exactly (key order included), so the plan compares equal.
    const stored = previous?.hybrid_components ?? []
    const same = (a: Record<string, unknown>, b: Record<string, unknown> | undefined) =>
      Boolean(b) && a.type === b!.type && Number(a.rate) === Number(b!.rate) && (a.unit_type ?? null) === (b!.unit_type ?? null) && (a.description ?? null) === (b!.description ?? null)
    for (let i = 0; i < comps.length; i += 1) if (same(comps[i], stored[i] as Record<string, unknown> | undefined)) comps[i] = stored[i] as Record<string, unknown>
    // payroll-hourly-rate.ts reads a plan-level hourly rate before the component. Unchanged: both stay as stored. Changed:
    // both carry the new rate, except a stored hybrid whose plan-level rate was empty (the component is then the one read).
    const prevPlanHourly = prevHybrid ? num(previous!.hourly_rate) : null
    body = {
      plan_type: 'hybrid',
      hybrid_components: comps,
      hourly_rate: !parts.hourly.on
        ? null
        : hourlyUnchanged
          ? previous!.hourly_rate ?? null
          : prevHybrid && !(prevPlanHourly && prevPlanHourly > 0)
            ? null
            : n(parts.hourly.rate),
    }
  }
  if (body.plan_purpose === undefined) body.plan_purpose = 'primary'

  // Columns the chosen type does not read: keep stored values when the type is unchanged, else clear them.
  const PAY_COLUMNS = ['base_percentage', 'flat_amount', 'hourly_rate', 'unit_rate', 'unit_type', 'tiers', 'hybrid_components'] as const
  const sameType = previous && previous.plan_type === body.plan_type && (previous.plan_purpose ?? 'primary') === body.plan_purpose
  for (const col of PAY_COLUMNS) {
    if (col in body) continue
    body[col] = sameType ? (previous as Record<string, unknown>)[col] ?? null : null
  }
  return body
}

/** The team override the parts ask for (null = none). Lanes the company does not use are dropped by the caller. */
export function teamOverrideFromParts(parts: PayParts): { ratePercent: number; lanes: Lane[] } | null {
  if (!parts.team.on || parts.team.rate.trim() === '') return null
  return { ratePercent: Number(parts.team.rate), lanes: parts.team.lanes }
}

// ---------------------------------------------------------------------------------------------------------------------
// Monthly bonus rows (comp_plans.volume_bonuses) — the form's rows and back, stored rows kept when unchanged.

export type BonusRow = { min: string; max: string; type: 'percentage' | 'flat'; value: string; metric: 'sits' | 'closing_rate' }

export function bonusRowsFromPlan(plan: CardPlan | null | undefined): BonusRow[] {
  return (plan?.volume_bonuses ?? []).map((b) => ({
    min: String(b.min_volume ?? ''),
    max: b.max_volume == null ? '' : String(b.max_volume),
    type: b.bonus_type === 'percentage' ? 'percentage' : 'flat',
    value: String(b.bonus_value ?? ''),
    metric: b.tier_metric === 'closing_rate' ? 'closing_rate' : 'sits',
  }))
}

export function bonusRowsToBody(rows: BonusRow[] | null, stored: unknown): CardPlan['volume_bonuses'] {
  const next = rows && rows.length
    ? rows.map((b) => ({ min_volume: Number(b.min) || 0, max_volume: b.max.trim() === '' ? null : Number(b.max), bonus_type: b.type, bonus_value: Number(b.value) || 0, tier_metric: b.metric }))
    : null
  return keepStoredIfSame(next, stored)
}
