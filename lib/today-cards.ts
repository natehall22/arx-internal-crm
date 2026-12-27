/**
 * Today's cards by role (owner decision, 2026-12-22): the role sets the number cards on Today; the owner may change each role's
 * cards in Settings → Dashboard settings. Pure and client-safe.
 *
 * Built ON the one card catalog (lib/dashboard-cards.ts) and the role presets' role names (lib/dashboard-roles.ts): this file only
 * says which catalog cards each role starts with on Today and how a loaded card is drawn as a number tile. Every number comes
 * from the catalog card's own loader / report (lib/dashboard-cards-server.ts `loadDashboardCardData`), never from here.
 *
 * Stored (flat keys beside the company card list, written only by `saveTodaySettings`, lib/today-cards-server.ts):
 *   orgs.settings.dashboardCards.{todayCardsOwner, todayCardsOps, todayCardsSales}  string[]  (nothing saved = the preset)
 *   orgs.settings.dashboardCards.todayMarginTarget  number 1..99 (percent) | absent = no target
 *   orgs.settings.dashboardCards.teamStatus         boolean (absent = on): "Team right now" and the Team page
 * There is no per-person Today layout: the owner sets the cards per role.
 */
import type { StatTile } from '@/components/ui/stat-tiles'
import {
  DASHBOARD_CARDS,
  cardsOfferedTo,
  dashboardCardByKey,
  formatCardValue,
  isClassicCard,
  isDashboardCard,
  isDrawableCard,
  type CardData,
  type DashboardAudience,
  type DashboardCard,
  savedSinceMove,
  type ResolvedDashboard,
} from '@/lib/dashboard-cards'
import { emptyFor } from '@/lib/home-actions'
import { DASHBOARD_ROLES, type DashboardRole } from '@/lib/dashboard-roles'
import type { OrgFeature, OrgFeatures } from '@/lib/org-features'

export type TodayRole = DashboardRole
export const TODAY_ROLE_LABELS: Record<TodayRole, string> = { owner: 'Owners', ops: 'Office / operations', sales: 'Sales' }
export const MAX_TODAY_CARDS = 10

/** Today's panels (drawn whole, not as a number tile): lib/dashboard-cards.ts `todayPanel`. */
export const TODAY_PANEL_KEYS = ['financial-performance', 'operations-pulse'] as const
/**
 * The cards each role starts with on Today (2026-12-22, design critique): FOUR hero numbers, then the panels. Today answers
 * "how are we doing and what needs me"; the other numbers each role had are on its Dashboard (lib/dashboard-roles.ts presets).
 *   - A service company (industry profile `today.ownerTiles`) keeps its day-to-day tiles among the four.
 *   - A viewer who may not see one of the four (money, a feature off) gets the next of `TODAY_BACKUP_CARDS` instead.
 * The owner's own saved list per role is drawn as saved (up to ten). Crew keep My day, setters their door numbers.
 */
export const TODAY_HERO_COUNT = 4
export const TODAY_NEW_CARDS: Record<TodayRole, readonly string[]> = {
  owner: ['revenue-month', 'profit-month', 'open-pipeline', 'projects-active'],
  ops: ['sales-week', 'jobs-today', 'office-not-assigned', 'unpaid-overdue'],
  sales: ['sits-week', 'sales-week', 'open-pipeline', 'win-rate'],
}
const SERVICE_HERO: Record<TodayRole, readonly string[]> = {
  owner: ['revenue-month', 'profit-month', 'visits-left-today', 'unpaid-count'],
  ops: ['visits-left-today', 'unpaid-count', 'billed-7d', 'office-not-assigned'],
  sales: ['visits-left-today', 'billed-7d', 'open-pipeline', 'win-rate'],
}
/** Stand-ins, in order, for a hero number this viewer does not get. */
export const TODAY_BACKUP_CARDS: Record<TodayRole, readonly string[]> = {
  owner: ['dollars-sold-month', 'jobs-today', 'sales-week', 'sits-week'],
  ops: ['jobs-today', 'unpaid-count', 'projects-active'],
  sales: ['deals-by-stage', 'appointments-week'],
}
/** The profile's old tile keys (lib/industry-profiles.ts TodayTileKey) → the catalog card that draws the same number. */
export const PROFILE_TILE_CARD: Readonly<Record<string, string>> = { 'visits-left-today': 'visits-left-today', 'unpaid-invoices': 'unpaid-count', 'billed-week': 'billed-7d' }
/** A role's standard Today: its four numbers, then the panels (drawn whole, sales have none). `ownerTiles` = the company profile's `today.ownerTiles`. */
export function todayPreset(role: TodayRole, ownerTiles: readonly string[] | null | undefined): string[] {
  const service = !!ownerTiles?.some((k) => PROFILE_TILE_CARD[k])
  return [...(service ? SERVICE_HERO : TODAY_NEW_CARDS)[role], ...(role === 'sales' ? [] : TODAY_PANEL_KEYS)]
}

/**
 * The numbers Today showed each role before it went to four. A number never disappears: one that is neither among the four nor on
 * the person's role Dashboard (role dashboards off, no preset for them, their own saved layout) stays on Today
 * (lib/today-cards-server.ts). `ownerTiles` = the company profile's `today.ownerTiles`.
 */
const EARLIER_NEW_CARDS: Record<TodayRole, readonly string[]> = {
  owner: ['revenue-month', 'profit-month', 'open-pipeline', 'projects-active'],
  ops: ['jobs-today', 'office-not-assigned', 'unpaid-overdue'],
  sales: ['deals-by-stage', 'open-pipeline', 'win-rate'],
}
export function earlierTodayCards(role: TodayRole, ownerTiles: readonly string[] | null | undefined): string[] {
  // The unpaid tile was drawn for owners and office only.
  const old = ownerTiles
    ? ownerTiles.flatMap((k) => (PROFILE_TILE_CARD[k] && !(k === 'unpaid-invoices' && role === 'sales') ? [PROFILE_TILE_CARD[k]] : []))
    : role === 'ops' ? ['sales-week'] : ['sits-week', 'sales-week', 'inspections-set-week', 'appointments-week']
  return Array.from(new Set([...old, ...EARLIER_NEW_CARDS[role]]))
}

/** The cockpit's charts, for the roles that see the job board. */
const COCKPIT_CHARTS: Record<TodayRole, readonly string[]> = { owner: ['production-progress', 'work-distribution'], ops: ['production-progress', 'work-distribution'], sales: [] }
/** A card whose number another card already says (never drawn twice): the total line of the quotes list, the count under what is owed. */
const SAID_BY: Readonly<Record<string, string>> = { 'open-pipeline': 'my-quotes-out', 'unpaid-count': 'unpaid-overdue' }

/** Every number Today showed this role before it moved to the Dashboard (Nathan 2026-12-23), the owner's own Today list included. */
export function movedToDashboard(role: TodayRole, orgSettings: unknown, ownerTiles: readonly string[] | null | undefined): string[] {
  const moved = [...todayCardKeys(role, readTodaySettings(orgSettings), ownerTiles), ...earlierTodayCards(role, ownerTiles)]
  return Array.from(new Set(moved)).filter((k) => k !== 'operations-pulse')
}

/**
 * The cards a Dashboard still lacks: the charts and what moved off Today, cut to what this viewer may see (`allowed`) and without a
 * number another card on the page already says. Added when the page is drawn, never written over a saved layout. Pure.
 */
export function dashboardExtras(role: TodayRole, orgSettings: unknown, ownerTiles: readonly string[] | null | undefined, base: readonly string[], allowed: ReadonlySet<string>): string[] {
  const moved = movedToDashboard(role, orgSettings, ownerTiles)
  const panel = moved.filter((k) => k === 'financial-performance')
  const wanted = [...COCKPIT_CHARTS[role], ...panel, ...moved.filter((k) => k !== 'financial-performance')].filter((k) => allowed.has(k) && !base.includes(k))
  const page = new Set([...base, ...wanted])
  return wanted.filter((k) => !(SAID_BY[k] && page.has(SAID_BY[k]) && allowed.has(SAID_BY[k])))
}

/** The company's card list with what it lacks, for every role (each person still sees only their role's cards). A list saved since the move is drawn as saved. */
export function withDashboardExtras(resolved: ResolvedDashboard, orgSettings: unknown, ownerTiles: readonly string[] | null | undefined, features: Pick<OrgFeatures, OrgFeature> | null | undefined): ResolvedDashboard {
  if (resolved.mode !== 'cards' || (resolved.custom && savedSinceMove(orgSettings))) return resolved
  const offered = new Set(cardsOfferedTo(features, 'cards').map((c) => c.key))
  let keys = resolved.cards.map((c) => c.key)
  for (const role of DASHBOARD_ROLES) keys = [...keys, ...dashboardExtras(role, orgSettings, ownerTiles, keys, offered)]
  const extra = keys.slice(resolved.cards.length).map((key) => ({ key, goal: null }))
  // The standard list leads with the charts and the panel; a list the company arranged keeps its order and gets them after it.
  const first = (k: string) => k === 'production-progress' || k === 'work-distribution' || k === 'financial-performance'
  return { ...resolved, cards: resolved.custom ? [...resolved.cards, ...extra] : [...extra.filter((c) => first(c.key)), ...resolved.cards, ...extra.filter((c) => !first(c.key))] }
}

const ROLE_AUDIENCES: Record<TodayRole, readonly DashboardAudience[]> = { owner: ['owner'], ops: ['office', 'billing'], sales: ['sales'] }
const SETTING_KEY: Record<TodayRole, string> = { owner: 'todayCardsOwner', ops: 'todayCardsOps', sales: 'todayCardsSales' }
export const TODAY_MARGIN_TARGET_KEY = 'todayMarginTarget'
export const TEAM_STATUS_KEY = 'teamStatus'

/** A catalog card that can stand on Today: ONE number (a number tile, a table's first column added up, a list's count) or a panel. */
export function isTodayCard(c: DashboardCard): boolean {
  // A panel (Financial performance, Operations pulse) is Today-only and drawn whole.
  if (c.dashboardOnly) return false
  if (c.todayPanel) return isDrawableCard(c)
  if (!isDashboardCard(c) || isClassicCard(c) || c.source.kind === 'widget') return false
  // The monthly goal is a ring with two measures, not one number.
  if (c.source.kind === 'loader' && c.source.loader === 'goals') return false
  return true
}

/** The cards the owner may put on a role's Today: built for that role's audience, features on. Catalog order. */
export function todayCardsOffered(role: TodayRole, features: Pick<OrgFeatures, OrgFeature> | null | undefined): DashboardCard[] {
  return DASHBOARD_CARDS.filter((c) => isTodayCard(c) && c.audience.some((a) => ROLE_AUDIENCES[role].includes(a)) && (!c.requires || !features || features[c.requires] !== false))
}

export type TodaySettings = { cards: Partial<Record<TodayRole, string[]>>; marginTarget: number | null; teamStatus: boolean }

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
const marginTargetOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 100 ? v : null)

/** Tolerant read: unknown keys, wrong types and cards no longer in the catalog are dropped, never thrown on. */
export function readTodaySettings(settings: unknown): TodaySettings {
  const o = asObject(asObject(settings).dashboardCards)
  const cards: Partial<Record<TodayRole, string[]>> = {}
  for (const role of DASHBOARD_ROLES) {
    const raw = o[SETTING_KEY[role]]
    if (!Array.isArray(raw)) continue
    const seen = new Set<string>()
    cards[role] = raw.filter((k): k is string => typeof k === 'string' && !seen.has(k) && !!seen.add(k) && !!dashboardCardByKey(k) && isTodayCard(dashboardCardByKey(k)!)).slice(0, MAX_TODAY_CARDS)
  }
  return { cards, marginTarget: marginTargetOf(o[TODAY_MARGIN_TARGET_KEY]), teamStatus: o[TEAM_STATUS_KEY] !== false }
}

/** The card keys a role gets on Today: the owner's saved list, else the preset. Not yet cut to what the viewer may see. */
export function todayCardKeys(role: TodayRole, settings: TodaySettings, ownerTiles?: readonly string[] | null): string[] {
  return settings.cards[role] ?? todayPreset(role, ownerTiles)
}

/**
 * What the settings screen may send: `{ cards?: { owner?, ops?, sales? }, marginTarget?, teamStatus? }`. Returns the flat keys to
 * merge (only what was sent). A card outside the role's offered list, a duplicate or too many is refused, never silently stored.
 * `null` for a role's cards = back to the preset; `null` margin target = no target.
 */
export function parseTodaySettingsInput(input: unknown, features: Pick<OrgFeatures, OrgFeature> | null | undefined): { ok: true; set: Record<string, unknown> } | { ok: false; error: string } {
  const o = asObject(input)
  const set: Record<string, unknown> = {}
  if ('cards' in o) {
    const cards = asObject(o.cards)
    for (const role of DASHBOARD_ROLES) {
      if (!(role in cards)) continue
      const raw = cards[role]
      if (raw === null) { set[SETTING_KEY[role]] = null; continue }
      if (!Array.isArray(raw)) return { ok: false, error: 'Send the list of cards' }
      if (raw.length === 0) return { ok: false, error: `Keep at least one card for ${TODAY_ROLE_LABELS[role]}` }
      if (raw.length > MAX_TODAY_CARDS) return { ok: false, error: `At most ${MAX_TODAY_CARDS} cards` }
      const offered = new Set(todayCardsOffered(role, features).map((c) => c.key))
      const seen = new Set<string>()
      for (const k of raw) {
        if (typeof k !== 'string' || !offered.has(k)) return { ok: false, error: `That card is not offered for ${TODAY_ROLE_LABELS[role]}` }
        if (seen.has(k)) return { ok: false, error: 'A card is listed twice' }
        seen.add(k)
      }
      set[SETTING_KEY[role]] = raw
    }
  }
  if ('marginTarget' in o) {
    if (o.marginTarget === null || o.marginTarget === '') set[TODAY_MARGIN_TARGET_KEY] = null
    else {
      const n = typeof o.marginTarget === 'number' ? o.marginTarget : Number(o.marginTarget)
      if (marginTargetOf(n) === null) return { ok: false, error: 'The margin target is a percent between 1 and 99' }
      set[TODAY_MARGIN_TARGET_KEY] = Math.round(n * 10) / 10
    }
  }
  if ('teamStatus' in o) {
    if (typeof o.teamStatus !== 'boolean') return { ok: false, error: 'Team status must be on or off' }
    set[TEAM_STATUS_KEY] = o.teamStatus
  }
  if (Object.keys(set).length === 0) return { ok: false, error: 'Nothing to save' }
  return { ok: true, set }
}

/* ------------------------------------------------------------------------ *
 * Drawing a loaded card as one Today number tile.
 * ------------------------------------------------------------------------ */

const TREND_MAX = 64
const short = (s: string | undefined): string | undefined => (s && s.length > TREND_MAX ? `${s.slice(0, TREND_MAX - 1)}…` : s)

/** A percent with at most one decimal (32.4%). */
export function formatPercent(share: number): string {
  return `${Math.round(share * 1000) / 10}%`
}

/**
 * The margin line under "Gross margin": the owner's target against the card's own margin (the Jobs report's ratio, as a share of 1).
 * No target = says so (the owner sets one in Settings). Pure.
 */
export function marginTargetLine(share: number | null | undefined, target: number | null): { text: string; tone: 'good' | 'warn' | 'neutral' } {
  if (target === null) return { text: 'No target set', tone: 'neutral' }
  // "Goal 35%" fits one line on a phone; under or over is the colour and the bar.
  return { text: `Goal ${target}%`, tone: share === null || share === undefined ? 'neutral' : share * 100 >= target ? 'good' : 'warn' }
}

/**
 * One loaded catalog card → one Today number tile. The number is the card's own (never recomputed): a tile's value, a table's first
 * column added up, a list's count. The line under it is code-made from the same card: the change against the same span one period
 * earlier (when the card carries `previous`), the margin target, or the card's own second line. Pure.
 */
export function todayTile(card: CardData, opts: { marginTarget: number | null; href?: string }): StatTile | null {
  const t = plainTile(card, opts)
  if (!t) return null
  // The home screen's dressing: the icon, the month's line, and words instead of "$0" when there is nothing yet.
  const count = card.kind === 'tile' ? card.value : card.kind === 'list' ? (card.failed ? null : card.count) : t.value === null ? null : card.kind === 'leaderboard' ? card.rows.reduce((n, r) => n + (r.values[0] ?? 0), 0) : null
  // "Nothing to measure yet" (a win rate with no closed deals) is said in words too, never a lone dash.
  const nothing = card.kind === 'tile' && card.dialShare === undefined && card.value === null && card.unavailable ? { text: card.unavailable } : undefined
  const empty = nothing ?? emptyFor(card.key, count, card.kind === 'tile' ? card.previous : undefined)
  const icon = TILE_ICON[card.key] ?? (t.money ? 'money' : 'count')
  return { ...t, ...(TODAY_LABELS[card.key] ? { label: TODAY_LABELS[card.key] } : {}), icon, ...(SHORT_LABELS[card.key] ? { shortLabel: SHORT_LABELS[card.key] } : {}), ...(card.key === 'open-pipeline' && t.hint?.includes(' out, not signed') ? { shortHint: t.hint.replace(/ quotes? out, not signed/, ' not signed') } : {}), ...(card.kind === 'tile' && card.spark ? { spark: card.spark } : {}), ...(empty ? { empty } : {}) }
}

function plainTile(card: CardData, opts: { marginTarget: number | null; href?: string }): StatTile | null {
  const href = card.kind === 'tile' && card.noLink ? undefined : opts.href
  if (card.kind === 'tile') {
    // Profit and margin: Today shows the margin itself (the card's dial, the report's ratio) against the owner's target.
    if (card.dialShare !== undefined) {
      const line = marginTargetLine(card.dialShare, opts.marginTarget)
      const bullet = card.dialShare === null || opts.marginTarget === null ? undefined : { share: card.dialShare, target: opts.marginTarget / 100 }
      return { key: card.key, label: 'Gross margin', value: card.dialShare === null ? null : formatPercent(card.dialShare), hint: line.text, tone: line.tone === 'warn' ? 'warn' : 'neutral', ...(bullet ? { bullet } : {}), href }
    }
    const compare = card.previous !== undefined && card.value !== null ? { current: card.value, previous: card.previous, vs: card.vs ?? '' } : undefined
    const hint = compare && card.previous !== null ? undefined : short(card.unavailable ?? card.sub)
    if (card.display === 'money') return { key: card.key, label: card.label, money: true, value: card.value === null ? null : formatCardValue('money', card.value), compare, hint, href }
    if (card.display === 'percent') return { key: card.key, label: card.label, value: card.value === null ? null : formatCardValue('percent', card.value), compare, hint, href }
    return { key: card.key, label: card.label, value: card.value, compare, hint, href }
  }
  if (card.kind === 'list') {
    return { key: card.key, label: card.label, value: card.failed ? null : card.count, hint: short(card.sub), href }
  }
  if (card.kind === 'leaderboard') {
    card = { ...card, label: TODAY_LABELS[card.key] ?? card.label }
    const col = card.columns[0]
    if (card.failed || !col) return { key: card.key, label: card.label, value: null, href }
    const total = card.rows.reduce((t, r) => t + (r.values[0] ?? 0), 0)
    const parts = card.rows.filter((r) => (r.values[0] ?? 0) > 0).slice(0, 2).map((r) => `${r.name} ${col.format === 'money' ? formatCardValue('money', r.values[0] ?? 0) : r.values[0]}`)
    if (col.format === 'money') return { key: card.key, label: card.label, money: true, value: formatCardValue('money', total), hint: short(parts.join(' · ')) || undefined, href }
    return { key: card.key, label: card.label, value: Math.round(total * 10) / 10, hint: short(parts.join(' · ')) || undefined, href }
  }
  return null
}

/** Today's own short name for a card where the owner's word differs from the dashboard's ("Pipeline" for the open deals). */
export const TODAY_LABELS: Readonly<Record<string, string>> = { 'deals-by-stage': 'Pipeline · open deals', 'open-pipeline': 'Quotes out' }

/** The icon by what the number is about (components/home/HomeIcon.tsx): money is gold, people and crews are sage. */
export const TILE_ICON: Readonly<Record<string, string>> = {
  'profit-month': 'margin', 'open-pipeline': 'quotes', 'deals-by-stage': 'pipeline', 'projects-active': 'jobs', 'jobs-today': 'schedule', 'visits-left-today': 'schedule',
  'office-not-assigned': 'team', 'unpaid-count': 'invoices', 'unpaid-overdue': 'invoices', 'sits-week': 'customers', 'sales-week': 'sisu', 'win-rate': 'sisu',
  'appointments-week': 'appointments', 'inspections-set-week': 'canvass',
}
/** Phone names, short enough for half a small phone without wrapping. */
export const SHORT_LABELS: Readonly<Record<string, string>> = {
  'revenue-month': 'Billed · mo', 'profit-month': 'Margin', 'open-pipeline': 'Quotes out', 'projects-active': 'In progress', 'sits-week': 'Sits · wk', 'sales-week': 'Sales · wk',
  'inspections-set-week': 'Sets · wk', 'appointments-week': 'Appts · wk', 'jobs-today': 'Today', 'visits-left-today': 'Visits left', 'unpaid-count': 'Unpaid',
  'unpaid-overdue': 'Overdue', 'office-not-assigned': 'No crew', 'dollars-sold-month': 'Sold · mo', 'collected-month': 'Collected', 'billed-7d': 'Billed · 7d', 'deals-by-stage': 'Pipeline', 'win-rate': 'Win rate',
  'jobs-done-week': 'Done · wk', 'quotes-sent-week': 'Sent · wk', 'visits-done-week': 'Visits done', 'job-hours': 'Job hours',
}

/** Where a Today number leads (the list behind it), when there is one page for it. Field roles never get here (no role preset). */
export const TODAY_CARD_HREF: Readonly<Record<string, string>> = {
  'revenue-month': '/reports/explore?template=revenue-by-month',
  'profit-month': '/reports/explore?template=profit-by-job',
  'open-pipeline': '/proposals',
  'projects-active': '/ops',
  'jobs-today': '/ops/schedule',
  'office-not-assigned': '/ops/schedule?view=visits',
  'unpaid-overdue': '/billing',
  'unbilled-visits': '/billing?view=ready',
  'deals-by-stage': '/opportunities',
  'my-quotes-out': '/proposals',
}
