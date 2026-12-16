/**
 * Heat (spiff_programs) create / edit input — the ONE validator for POST and PATCH /api/admin/incentives. Pure (no
 * imports of server modules) so it is unit-tested directly.
 *
 * Owner rules (Nathan, 2026-12-15):
 *  - Metrics are the board's counts only: doors, appointments set, appointments sat, sales. Revenue, close rate and
 *    upgrades are not offered (old rows keep their value; they are no longer computed).
 *  - Dates are calendar days in the COMPANY's zone: the start is local midnight, the end is the end of the local day.
 *  - Only owners / admins may put money on a heat (a cash or gift-card reward, or any amount); operations may not.
 *    Everyone else who runs Sisu may create recognition heats.
 */
import { getCustomDateRange } from '@/lib/date-ranges'
import { isCalendarDateString } from '@/lib/time-frames'
import type { HeatRewardType, HeatStatus, HeatTriggerMetric } from '@/lib/types/incentive'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isSuperAdmin, type SuperAdminProfile } from '@/lib/super-admin'

/** Who may put money (cash or gift card) on a heat: owners / admins only — not operations (owner, 2026-12-16). */
export function mayPutMoneyOnHeat(profile: NonNullable<SuperAdminProfile> & { role?: string | null }): boolean {
  return isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile)
}

/** Metrics a heat may be created or edited to use — the same counts as the leaderboard. */
export const HEAT_METRICS = ['doors_knocked', 'inspections_set', 'inspections_sat', 'closed_sales'] as const satisfies readonly HeatTriggerMetric[]
export type HeatMetric = (typeof HEAT_METRICS)[number]
export function isHeatMetric(v: unknown): v is HeatMetric {
  return typeof v === 'string' && (HEAT_METRICS as readonly string[]).includes(v)
}

const REWARD_TYPES: readonly HeatRewardType[] = ['cash', 'gift_card', 'recognition']
const STATUSES: readonly HeatStatus[] = ['draft', 'active', 'completed', 'cancelled']
/** `users.role` enum values (a heat may be limited to some of them). */
export const HEAT_ELIGIBLE_ROLES = [
  'admin', 'regional_manager', 'sales_manager', 'sales_rep', 'canvasser', 'operations', 'owner',
  'regional_setter_manager', 'setter_manager', 'setter', 'custom', 'sub', 'closer', 'field_tech',
] as const

export const HEAT_MAX_THRESHOLD = 1_000_000
export const HEAT_MAX_REWARD = 100_000

/** The stored row (or the part of it a PATCH changes) after validation. */
export type HeatRow = Partial<{
  name: string
  description: string | null
  trigger_metric: HeatMetric
  threshold: number
  reward_type: HeatRewardType
  reward_amount: number | null
  reward_note: string | null
  eligible_roles: string[]
  is_public: boolean
  starts_at: string
  ends_at: string
  status: HeatStatus
}>

export type ExistingHeat = {
  reward_type: HeatRewardType
  reward_amount: number | null
  starts_at: string
  ends_at: string
}

export type HeatInputResult = { ok: true; row: HeatRow } | { ok: false; status: 400 | 403; error: string }

/** A heat that carries money: a cash or gift-card reward, or any amount. */
export function heatCarriesMoney(h: { reward_type?: string | null; reward_amount?: number | null }): boolean {
  return h.reward_type === 'cash' || h.reward_type === 'gift_card' || (h.reward_amount != null && h.reward_amount !== 0)
}

/** A start day's first instant and an end day's last instant in the company zone. */
export function heatWindow(startDay: string, endDay: string, timeZone: string): { starts_at: string; ends_at: string } {
  const start = getCustomDateRange(startDay, startDay, timeZone).start
  const endExclusive = getCustomDateRange(endDay, endDay, timeZone).end
  return { starts_at: start.toISOString(), ends_at: new Date(endExclusive.getTime() - 1).toISOString() }
}

/** The calendar day (YYYY-MM-DD) an instant falls on in the company zone — what the edit form shows. */
export function heatDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
}

const bad = (error: string): HeatInputResult => ({ ok: false, status: 400, error })
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k)

function optText(v: unknown, max: number): string | null | undefined {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t.length > max ? undefined : t || null
}

export function cleanHeatInput(
  raw: Record<string, unknown>,
  ctx: { mode: 'create' | 'patch'; existing?: ExistingHeat | null; canSetMoney: boolean; timeZone: string }
): HeatInputResult {
  const row: HeatRow = {}
  const create = ctx.mode === 'create'

  if (create || has(raw, 'name')) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name || name.length > 120) return bad('Give the heat a name (up to 120 characters).')
    row.name = name
  }
  for (const [key, max] of [['description', 1000], ['reward_note', 200]] as const) {
    if (!has(raw, key)) continue
    const t = optText(raw[key], max)
    if (t === undefined) return bad(`${key === 'description' ? 'Description' : 'Reward note'} is too long.`)
    row[key] = t
  }
  if (create || has(raw, 'trigger_metric')) {
    if (!isHeatMetric(raw.trigger_metric)) return bad('Pick what the heat counts: doors, appointments set, appointments sat or sales.')
    row.trigger_metric = raw.trigger_metric
  }
  if (create || has(raw, 'threshold')) {
    const n = typeof raw.threshold === 'number' ? raw.threshold : typeof raw.threshold === 'string' ? Number(raw.threshold) : NaN
    if (!Number.isFinite(n) || n <= 0 || n > HEAT_MAX_THRESHOLD) return bad('The goal must be a number above 0.')
    row.threshold = n
  }
  if (create || has(raw, 'reward_type')) {
    if (!REWARD_TYPES.includes(raw.reward_type as HeatRewardType)) return bad('Pick a reward type.')
    row.reward_type = raw.reward_type as HeatRewardType
  }
  if (has(raw, 'reward_amount')) {
    if (raw.reward_amount === null || raw.reward_amount === '') row.reward_amount = null
    else {
      const n = typeof raw.reward_amount === 'number' ? raw.reward_amount : typeof raw.reward_amount === 'string' ? Number(raw.reward_amount) : NaN
      if (!Number.isFinite(n) || n <= 0 || n > HEAT_MAX_REWARD) return bad('The reward amount must be between $1 and $100,000.')
      row.reward_amount = Math.round(n * 100) / 100
    }
  } else if (create) row.reward_amount = null
  if (has(raw, 'eligible_roles')) {
    const roles = raw.eligible_roles
    if (!Array.isArray(roles) || roles.length > HEAT_ELIGIBLE_ROLES.length || !roles.every((r) => typeof r === 'string' && (HEAT_ELIGIBLE_ROLES as readonly string[]).includes(r))) {
      return bad('Unknown role in who can take part.')
    }
    row.eligible_roles = Array.from(new Set(roles as string[]))
  } else if (create) row.eligible_roles = []
  if (has(raw, 'is_public')) {
    if (typeof raw.is_public !== 'boolean') return bad('is_public must be true or false.')
    row.is_public = raw.is_public
  }
  if (create || has(raw, 'status')) {
    const st = raw.status ?? (create ? 'draft' : undefined)
    if (!STATUSES.includes(st as HeatStatus)) return bad('Unknown status.')
    row.status = st as HeatStatus
  }

  // Dates: calendar days in the company zone. A PATCH may send one end; the other comes from the stored row.
  if (create || has(raw, 'starts_at') || has(raw, 'ends_at')) {
    const existingStart = ctx.existing ? heatDay(ctx.existing.starts_at, ctx.timeZone) : null
    const existingEnd = ctx.existing ? heatDay(ctx.existing.ends_at, ctx.timeZone) : null
    const startDay = has(raw, 'starts_at') ? raw.starts_at : existingStart
    const endDay = has(raw, 'ends_at') ? raw.ends_at : existingEnd
    if (!isCalendarDateString(startDay) || !isCalendarDateString(endDay)) return bad('Dates must be calendar days (YYYY-MM-DD).')
    if (startDay > endDay) return bad('The start date must be on or before the end date.')
    const w = heatWindow(startDay, endDay, ctx.timeZone)
    if (has(raw, 'starts_at') || create) row.starts_at = w.starts_at
    if (has(raw, 'ends_at') || create) row.ends_at = w.ends_at
  }

  // The heat as it will be stored: money rules apply to the result, not just the fields sent.
  const result = {
    reward_type: row.reward_type ?? ctx.existing?.reward_type ?? null,
    reward_amount: has(row, 'reward_amount') ? row.reward_amount ?? null : ctx.existing?.reward_amount ?? null,
  }
  if (result.reward_type === 'recognition' && result.reward_amount != null) {
    if (has(raw, 'reward_amount') && raw.reward_amount !== null && raw.reward_amount !== '') return bad('A recognition heat has no amount.')
    row.reward_amount = null
    result.reward_amount = null
  }
  if (result.reward_type === 'cash' && result.reward_amount == null) return bad('A cash heat needs an amount.')
  if (heatCarriesMoney(result) && !ctx.canSetMoney) {
    return {
      ok: false,
      status: 403,
      error: 'Only an owner or admin can put a cash or gift-card reward on a heat. Make it a recognition heat, or ask the office.',
    }
  }
  return { ok: true, row }
}
