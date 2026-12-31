/**
 * Role dashboards (Nathan, 2026-12-15): each role starts on a STANDARD PRESET (owner / admin, operations, sales rep) and each
 * person may then arrange their own copy (reorder, hide, add from the ready-made cards, "Reset to standard"). Pure and
 * client-safe. The cards are the ONE catalog in lib/dashboard-cards.ts; this file only says which of them each role starts with.
 *
 * Stored:
 *   - the company switch and the goal type per role: `orgs.settings.dashboardCards.{roleDashboards, ownerGoalType, salesGoalType}`
 *     (flat keys next to the company's card list, written only by `saveDashboardRoleSettings`, lib/dashboard-cards-server.ts);
 *   - a person's own layout: `users.ui_prefs.dashboardLayout = { role, cards }` (written only through `setUserPref`, lib/user-prefs.ts).
 *     A layout saved for another role (the person changed jobs) is ignored: they get the new role's preset.
 * Nothing stored = the preset. The company monthly goal is NOT stored here: it is the owner's `org_monthly_goals` row
 * (Settings → Goals, lib/goals-scorecard.ts); reps' goals are `user_incentive_goals` (Sisu). This file only does the proration.
 */
import type { OrgFeature, OrgFeatures } from '@/lib/org-features'
import { isSuperAdmin } from '@/lib/super-admin'

export type DashboardRole = 'owner' | 'ops' | 'sales'
export const DASHBOARD_ROLES: readonly DashboardRole[] = ['owner', 'ops', 'sales']
export const DASHBOARD_ROLE_LABELS: Record<DashboardRole, string> = { owner: 'Owner and admin', ops: 'Operations', sales: 'Sales rep' }

/** The team scoreboard: kept as a card (owner decision, 2026-12-15). On in the owner and sales presets, off in ops, always re-addable. */
export const SCOREBOARD_CARD_KEY = 'classic-team-scoreboard'
export const USER_LAYOUT_PREF_KEY = 'dashboardLayout'
export const MAX_LAYOUT_CARDS = 40

/** Who gets the commission widget on the dashboard (the classic dashboard's own list, unchanged). Pure: server and client. */
const COMMISSION_WIDGET_ROLES = ['sales_rep', 'canvasser', 'rep', 'admin', 'manager', 'setter', 'setter_manager', 'regional_setter_manager', 'operations', 'sales_manager', 'regional_manager']
export const showsCommissionWidget = (role: string | null | undefined): boolean => COMMISSION_WIDGET_ROLES.includes(role || '')

/**
 * The commission widget on a role dashboard: only for people who had it on the classic dashboard. An operations person (sent to
 * /ops/dashboard before, unless they are the owner) or someone on the Ops view (`dashboard_view = 'ops'`) never saw it, and the
 * ops preset shows no money. Pure.
 */
export function roleFrameShowsCommission(p: { role?: string | null; dashboard_view?: string | null; is_super_admin?: boolean | null; active?: boolean | null }): boolean {
  const owner = isSuperAdmin(p)
  const sawClassic = p.dashboard_view !== 'ops' && !(p.role === 'operations' && !owner)
  return sawClassic && showsCommissionWidget(p.role)
}

/** Off until the owner turns it on in Settings → Dashboard settings: the company keeps the dashboard it has today. */
export const ROLE_DASHBOARDS_DEFAULT = false

export type GoalType = 'dollars' | 'sales' | 'both'
export const GOAL_TYPES: readonly GoalType[] = ['dollars', 'sales', 'both']
export const GOAL_TYPE_LABELS: Record<GoalType, string> = { dollars: 'Dollars', sales: 'Number of sales', both: 'Both' }

export type DashboardRoleSettings = { roleDashboards: boolean; ownerGoalType: GoalType; salesGoalType: GoalType }

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
const goalTypeOf = (v: unknown): GoalType => (GOAL_TYPES.includes(v as GoalType) ? (v as GoalType) : 'both')

/** Tolerant read of the company's role-dashboard settings (anything malformed = the default). */
export function readDashboardRoleSettings(settings: unknown): DashboardRoleSettings {
  const o = asObject(asObject(settings).dashboardCards)
  return {
    roleDashboards: typeof o.roleDashboards === 'boolean' ? o.roleDashboards : ROLE_DASHBOARDS_DEFAULT,
    ownerGoalType: goalTypeOf(o.ownerGoalType),
    salesGoalType: goalTypeOf(o.salesGoalType),
  }
}

/** What the settings screen may send; only the keys present are changed. */
export function parseRoleSettingsInput(input: unknown): { ok: true; set: Partial<DashboardRoleSettings> } | { ok: false; error: string } {
  const o = asObject(input)
  const set: Partial<DashboardRoleSettings> = {}
  if ('roleDashboards' in o) {
    if (typeof o.roleDashboards !== 'boolean') return { ok: false, error: 'Role dashboards must be on or off' }
    set.roleDashboards = o.roleDashboards
  }
  for (const k of ['ownerGoalType', 'salesGoalType'] as const) {
    if (!(k in o)) continue
    if (!GOAL_TYPES.includes(o[k] as GoalType)) return { ok: false, error: 'Pick dollars, number of sales, or both' }
    set[k] = o[k] as GoalType
  }
  if (Object.keys(set).length === 0) return { ok: false, error: 'Nothing to save' }
  return { ok: true, set }
}

/**
 * Which preset a viewer starts on, from the audiences the dashboard already resolves (lib/dashboard-cards-server.ts
 * resolveDashboardViewer): owner → owner, office (job board) → ops, sales → sales. Anyone else (a crew member, a bookkeeper only,
 * field roles, who resolve to no audience) has no role preset and keeps the dashboard they have today.
 */
export function roleForAudiences(audiences: ReadonlySet<string>): DashboardRole | null {
  if (audiences.has('owner')) return 'owner'
  if (audiences.has('office')) return 'ops'
  if (audiences.has('sales')) return 'sales'
  return null
}

type PresetEntry = { key: string; when?: (f: Pick<OrgFeatures, OrgFeature> | null | undefined) => boolean }
const servicePlans = (f: Pick<OrgFeatures, OrgFeature> | null | undefined) => f?.servicePlans === true
const noServicePlans = (f: Pick<OrgFeatures, OrgFeature> | null | undefined) => f?.servicePlans !== true

/**
 * The standard presets, in order. The first four number cards become the number strip on top (splitTickers). A card the viewer may
 * not see (money, features, audience) is dropped by the same filter as every other card, so a preset never shows more than allowed.
 */
const PRESETS: Record<DashboardRole, readonly PresetEntry[]> = {
  owner: [
    { key: 'dollars-sold-month' }, { key: 'open-pipeline' }, { key: 'win-rate' }, { key: 'collected-month' },
    // The cockpit's charts (2026-12-23, Evan's analytics cockpit): the job board as a ring and a donut, right under the numbers.
    { key: 'production-progress' }, { key: 'work-distribution' },
    // Moved off Today (Nathan 2026-12-23): Financial performance and Today's owner numbers live here now.
    { key: 'financial-performance' }, { key: 'revenue-month' }, { key: 'profit-month' },
    { key: 'visits-left-today', when: servicePlans }, { key: 'unpaid-count', when: servicePlans }, { key: 'billed-7d', when: servicePlans },
    // "Needs you" lives on Today; the dashboard is the deeper charts.
    { key: 'monthly-goal' }, { key: 'sold-by-rep-month' }, { key: 'ar-aging' }, { key: SCOREBOARD_CARD_KEY },
    // The numbers Today no longer repeats beside its four (2026-12-22).
    { key: 'projects-active' }, { key: 'sits-week', when: noServicePlans }, { key: 'sales-week', when: noServicePlans },
    { key: 'inspections-set-week', when: noServicePlans }, { key: 'appointments-week', when: noServicePlans },
  ],
  ops: [
    // A service company's day is visits and crews; a job company's day is the job board.
    { key: 'office-crews-today', when: servicePlans }, { key: 'visits-left-today', when: servicePlans }, { key: 'visits-done-week', when: servicePlans },
    { key: 'jobs-today' }, { key: 'jobs-done-week', when: noServicePlans }, { key: 'projects-active' }, { key: 'office-not-assigned' },
    { key: 'production-progress' }, { key: 'work-distribution' },
    // Moved off Today (2026-12-23): unpaid invoices (count, or owed and overdue for the books), billed, Financial performance.
    { key: 'unpaid-overdue' }, { key: 'unpaid-count', when: servicePlans }, { key: 'billed-7d', when: servicePlans }, { key: 'financial-performance' },
    // Jobs by stage is Production progress as plain bars: the same counts, so not both.
    { key: 'job-hours' }, { key: 'sales-week', when: noServicePlans },
    // The operations dashboard ops staff opened before (Ops view), whole.
    { key: 'ops-overview' },
  ],
  sales: [
    { key: 'dollars-sold-month' }, { key: 'win-rate' }, { key: 'quotes-sent-week' }, { key: 'won-vs-lost' },
    // The rep's own pay this week (the classic "Estimated pay" with My Comp Plan): on by default where the company has it.
    { key: 'monthly-goal' }, { key: 'classic-pay' }, { key: 'my-appointments-today' }, { key: 'deals-by-stage' }, { key: 'my-quotes-out' }, { key: SCOREBOARD_CARD_KEY },
    // Moved off Today (2026-12-23). "Quotes out" is the total of "Quotes waiting on a customer" above (one source), so it is not added twice.
    { key: 'sits-week', when: noServicePlans }, { key: 'sales-week', when: noServicePlans },
    { key: 'inspections-set-week', when: noServicePlans }, { key: 'appointments-week', when: noServicePlans },
    { key: 'visits-left-today', when: servicePlans }, { key: 'billed-7d', when: servicePlans },
  ],
}

/** The preset's card keys for a company (feature-dependent entries resolved). Not yet filtered to what the viewer may see. */
export type PresetOptions = { /** The person chose the Ops view (users.dashboard_view = 'ops'): the operations dashboard comes first. */ opsView?: boolean }
export function presetCardKeys(role: DashboardRole, features: Pick<OrgFeatures, OrgFeature> | null | undefined, opts: PresetOptions = {}): string[] {
  const keys = PRESETS[role].filter((e) => !e.when || e.when(features)).map((e) => e.key)
  return opts.opsView ? ['ops-overview', ...keys.filter((k) => k !== 'ops-overview')] : keys
}

export type UserLayout = { role: DashboardRole; cards: string[]; /** Saved after Today's numbers moved here (2026-12-23): drawn exactly as saved. */ movedIn?: true }

/** Tolerant read of `users.ui_prefs.dashboardLayout`; null = nothing saved (or not for this role). */
export function readUserLayout(uiPrefs: unknown, role: DashboardRole): UserLayout | null {
  const o = asObject(asObject(uiPrefs)[USER_LAYOUT_PREF_KEY])
  if (o.role !== role || !Array.isArray(o.cards)) return null
  const seen = new Set<string>()
  const cards: string[] = []
  for (const k of o.cards.slice(0, MAX_LAYOUT_CARDS)) if (typeof k === 'string' && !seen.has(k)) { seen.add(k); cards.push(k) }
  return { role, cards, ...(o.movedIn === true ? { movedIn: true as const } : {}) }
}

/**
 * The cards a person sees, in their order: their saved layout if it is for this role, else the preset — ALWAYS cut to `allowed`
 * (what this viewer may see today). A saved key that is forbidden, unknown or switched off is dropped here, on the server.
 * An empty saved list is honoured (a person may hide every card; "Reset to standard" brings them back).
 */
export function resolveLayout(role: DashboardRole, saved: UserLayout | null, allowed: ReadonlySet<string>, features: Pick<OrgFeatures, OrgFeature> | null | undefined, opts: PresetOptions = {}): { cards: string[]; custom: boolean } {
  const keys = saved && saved.role === role ? saved.cards : presetCardKeys(role, features, opts)
  return { cards: keys.filter((k) => allowed.has(k)), custom: !!saved && saved.role === role }
}

/** What a person may save: their role's keys, each one they may see. Anything else is refused (never silently stored). */
export function parseLayoutInput(input: unknown, allowed: ReadonlySet<string>): { ok: true; cards: string[] } | { ok: false; error: string } {
  const raw = asObject(input).cards
  if (!Array.isArray(raw)) return { ok: false, error: 'Send the list of cards' }
  if (raw.length > MAX_LAYOUT_CARDS) return { ok: false, error: `At most ${MAX_LAYOUT_CARDS} cards` }
  const seen = new Set<string>()
  const cards: string[] = []
  for (const k of raw) {
    if (typeof k !== 'string' || !allowed.has(k)) return { ok: false, error: 'That card is not available to you' }
    if (seen.has(k)) return { ok: false, error: 'A card is listed twice' }
    seen.add(k)
    cards.push(k)
  }
  return { ok: true, cards }
}

/**
 * What to store when a person saves: the cards they sent, plus every card from their previous layout they could not see on that
 * screen (`before` = the previous layout cut to what they may KEEP; a key missing from `shown` is one the screen never had, e.g. an
 * in-season card while the company is off-season). Each kept card goes back after the card it followed before. Pure.
 */
export function keepHidden(before: readonly string[], sent: readonly string[], shown: ReadonlySet<string>): string[] {
  const out = [...sent]
  before.forEach((k, i) => {
    if (shown.has(k) || out.includes(k)) return
    const prev = before.slice(0, i).reverse().find((p) => out.includes(p))
    out.splice(prev ? out.indexOf(prev) + 1 : 0, 0, k)
  })
  return out
}

/* ------------------------------------------------------------------------ *
 * Goals: the month's share of weekly goals (Sisu goals are weekly).
 * ------------------------------------------------------------------------ */

export type IncentiveGoalRow = {
  user_id: string
  weekly_sales_target: number | string | null
  weekly_revenue_target: number | string | null
  weekly_inspections_target?: number | string | null
  effective_from: string
  effective_to: string | null
}

const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}
function daysOf(monthStart: string): string[] {
  const [y, m] = monthStart.split('-').map(Number)
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: n }, (_, i) => `${monthStart.slice(0, 8)}${String(i + 1).padStart(2, '0')}`)
}

/**
 * The month's goal from weekly goals, day by day: on each day of the month a person's goal is the row in effect that day (the
 * latest `effective_from` on or before it, not past its `effective_to`), worth one seventh of the weekly target. A goal that
 * starts or ends mid-month counts only for its days. Only the given people count (active reps). Pure.
 * Returns null for a measure nobody has a goal for (blank is not zero).
 */
export function monthGoalsFromWeekly(rows: readonly IncentiveGoalRow[], monthStart: string, onlyUsers: ReadonlySet<string>): { dollars: number | null; sales: number | null; people: number } {
  const byUser = new Map<string, IncentiveGoalRow[]>()
  for (const r of rows) {
    if (!onlyUsers.has(r.user_id)) continue
    byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r])
  }
  let dollars = 0
  let sales = 0
  let anyDollars = false
  let anySales = false
  let people = 0
  const days = daysOf(monthStart)
  for (const list of Array.from(byUser.values())) {
    const sorted = [...list].sort((a, b) => b.effective_from.localeCompare(a.effective_from))
    let counted = false
    for (const day of days) {
      const row = sorted.find((r) => r.effective_from.slice(0, 10) <= day)
      if (!row || (row.effective_to && row.effective_to.slice(0, 10) < day)) continue
      const d = numOrNull(row.weekly_revenue_target)
      const s = numOrNull(row.weekly_sales_target)
      if (d !== null) { dollars += d / 7; anyDollars = true; counted = true }
      if (s !== null) { sales += s / 7; anySales = true; counted = true }
    }
    if (counted) people += 1
  }
  // A sales goal is a whole number of sales: a part-sale is rounded UP (6.4 → 7), so the goal is never set below the reps' own.
  return { dollars: anyDollars ? Math.round(dollars) : null, sales: anySales ? Math.ceil(Math.round(sales * 1000) / 1000) : null, people }
}

/** A person's weekly inspections goal in effect on a day (the same row the month's goals would use that day). null = none. */
export function weeklyInspectionsGoal(rows: readonly IncentiveGoalRow[], userId: string, day: string): number | null {
  const row = rows.filter((r) => r.user_id === userId && r.effective_from.slice(0, 10) <= day).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0]
  const n = row && !(row.effective_to && row.effective_to.slice(0, 10) < day) ? numOrNull(row.weekly_inspections_target) : null
  return n !== null && n > 0 ? n : null
}

export type GoalMeasure = { value: number | null; goal: number | null }

/** The owner's check of reps' goals against the company goal: "Reps' goals add up to $X of your $Y goal", and how far short. */
export function repGoalGap(company: number | null, reps: number | null): { short: number | null } {
  if (company === null || reps === null) return { short: null }
  const short = Math.round((company - reps) * 10) / 10
  return { short: short > 0 ? short : null }
}

/** Share of a goal reached, 0..1 (a ring never overfills); null when there is no goal or no number. */
export function goalShare(m: GoalMeasure): number | null {
  if (m.value === null || m.goal === null || m.goal <= 0) return null
  return Math.max(0, Math.min(1, m.value / m.goal))
}
