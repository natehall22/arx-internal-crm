/**
 * Server side of the dashboard cards (lib/dashboard-cards.ts has the catalog and the rules):
 *   - who is looking (`resolveDashboardViewer`): owners see every card, a salesperson sees sales cards and their own row,
 *     a crew lead their crew's work with no money, field roles nothing (CLAUDE.md "Field roles never see production or money");
 *   - the owner's list (`saveDashboardCards`, the ONE writer: validation, then mergeOrgSettings path ['dashboardCards']);
 *   - the numbers (`loadDashboardCardData`): every card calls an EXISTING source — the report runner, or the loader a Today
 *     queue / screen already uses — and a failed read is a dash, never a false 0.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'

import { zonedInstant } from '@/lib/timezone'

import {
  DASHBOARD_CARDS,
  DASHBOARD_CARDS_SETTINGS_KEY,
  MOVED_IN_KEY,
  resolveDashboard,
  type ClassicSection,
  isDashboardCard,
  isClassicCard,
  cardFeatureOff,
  dashboardCardByKey,
  parseCardsInput,
  cardsForViewer,
  type DashboardMode,
  type CardData,
  type DashboardAudience,
  OFF_SEASON_MAX_VISITS,
  type DashboardCard,
  type CardSource,
  type DashboardViewer,
  type LeaderboardData,
  type SavedCard,
  type TileData,
} from '@/lib/dashboard-cards'
import { SPARK_WEEKS, weeklySeries } from '@/lib/home-actions'
import { cardFilterSupport, filterNoteFor, filterSpan, parseDashboardFilters, periodFreeLabel, type DashboardFilters, type FilterSpan } from '@/lib/dashboard-filters'
import { activeTrades, loadOrgTrades, orderedTrades } from '@/lib/org-trades'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { TODAY_CARD_HREF } from '@/lib/today-cards'
import { resolveEffectivePermissionNames, resolveIsFieldRole } from '@/lib/effective-permissions'
import { isCrewFieldRole } from '@/lib/permissions'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { loadDoneJobs, loadOpenJobs, loadRoleCard, type RoleCtx } from '@/lib/dashboard-role-loaders'
import {
  SCOREBOARD_CARD_KEY,
  keepHidden,
  USER_LAYOUT_PREF_KEY,
  parseLayoutInput,
  parseRoleSettingsInput,
  readDashboardRoleSettings,
  readUserLayout,
  resolveLayout,
  roleForAudiences,
  type DashboardRole,
  type DashboardRoleSettings,
} from '@/lib/dashboard-roles'
import { dashboardExtras, readTodaySettings } from '@/lib/today-cards'
import { canSeeTeamScoreboard } from '@/lib/dashboard-member-scope'
import { setUserPref } from '@/lib/user-prefs'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { resolveOrgProfile } from '@/lib/org-profile'
import { hasFinancials, hasMoneyRecord } from '@/lib/financials-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import type { OrgFeatures } from '@/lib/org-features'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { DATASETS } from '@/lib/reporting/catalog'
import { zonedDayBounds, type ReportSpec } from '@/lib/reporting/report-spec'
import { ReportAccessError, buildReportContext, runReport, type ReportContext, type ReportResult } from '@/lib/reporting/run'
import { SKIP_REASON_LABELS, addDaysYmd, isOneOffPlan, ymdInZone } from '@/lib/service-plans'
import { loadServicePlans, loadVisits, loadVisitsPage, type VisitView } from '@/lib/service-plans-db'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { unpaidTotals } from '@/lib/billing-tiles'
import { isSuperAdmin } from '@/lib/super-admin'
import { loadCrewSubIds, loadWorkSecondsByStop } from '@/lib/time-tracking-db'
import { orgDb } from '@/lib/supabase/org-db'
import { todayKindFor } from '@/lib/today'

type Profile = { id: string; org_id: string; role: string; custom_role_id?: string | null; team_id?: string | null; region_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

export type DashboardViewerInfo = DashboardViewer & {
  userId: string
  /** The crews this person works on — leads and techs alike (null = not narrowed to crews: owners and office staff see every crew). */
  ledSubIds: string[] | null
}

const SALES_ROLES = ['sales_rep', 'closer', 'sales_manager', 'regional_manager']

/**
 * Who is looking at the dashboard, and which role cards that means: owner (health), office (job board), sales, crew (a lead or
 * a member of a crew: "My day", never money), billing (money:record). A person can hold several. Field roles get no audience and
 * never money — except a field tech, whose only audience is crew (the money fence is the role's own: nothing is resolved for them).
 */
export async function resolveDashboardViewer(admin: SupabaseClient, profile: Profile, opts: { perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>> } = {}): Promise<DashboardViewerInfo> {
  const none: DashboardViewerInfo = { userId: profile.id, audiences: new Set<DashboardAudience>(), financials: false, books: false, ledSubIds: null }
  // A Field Tech by role slug OR custom-role name (isCrewFieldRole, the same answer Today uses). A failed role-name lookup is "not a tech" (the field-role check below still fences money).
  const customRoleId = (profile as { custom_role_id?: string | null }).custom_role_id
  const customRole = customRoleId ? (await admin.from('custom_roles').select('name, display_name').eq('id', customRoleId).eq('org_id', profile.org_id).maybeSingle().then((r) => r.data, (): null => null)) : null
  const tech = !isOrgSuperuserRoleSlug(profile.role) && !isSuperAdmin(profile) && isCrewFieldRole({ role: profile.role, customRoleName: (customRole?.name as string | null) ?? null, customRoleDisplayName: (customRole?.display_name as string | null) ?? null })
  if (!tech && (await resolveIsFieldRole(admin, profile))) return none
  if (tech) {
    // Crew only, no money, whatever was granted. A failed crew lookup is "no crew" (fail closed).
    try { return { ...none, audiences: new Set<DashboardAudience>(['crew']), ledSubIds: (await loadCrewSubIds(admin, profile.org_id, profile.id)).all } } catch (e) { console.error('dashboard: crew lookup failed', e); return none }
  }
  // A closer sees only their own records, whatever they were granted (owner rule 2026-12-22): the sales cards, plus their crew's day.
  // Never the office or billing audience, never company money. The base role decides, custom role or not (isCloserScoped), as on Jobs and Visits.
  if (recordScopeOf(profile).own) {
    const crewIds = await loadCrewSubIds(admin, profile.org_id, profile.id).then((c) => c.all, (e): string[] => { console.error('dashboard: crew lookup failed', e); return [] })
    return { ...none, audiences: new Set<DashboardAudience>(crewIds.length ? ['sales', 'crew'] : ['sales']), ledSubIds: crewIds.length ? crewIds : null }
  }
  const perms = opts.perms ?? (await resolveEffectivePermissionNames(admin, profile.id, profile))
  const financials = hasFinancials(perms)
  if (isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile)) return { userId: profile.id, audiences: new Set<DashboardAudience>(['owner']), financials, books: financials || hasMoneyRecord(perms), opensBilling: !perms.denied?.has('money:record') && hasMoneyRecord(perms), ledSubIds: null }
  // The resolver reads are independent: run them together.
  const [ops, crews, billing] = await Promise.all([
    resolveOpsAccess(admin, profile.id, profile),
    loadCrewSubIds(admin, profile.org_id, profile.id).catch((e): null => { console.error('dashboard: crew lookup failed', e); return null }),
    callerCanAccessJobBilling(admin, profile).catch(() => false),
  ])
  // Crews this person is on, tracked or not. A failed lookup (null) is "no crew access" (fail closed): the crew view is never the fallback.
  const kind = todayKindFor({ role: profile.role, isSuperuser: false, canJobBoard: ops.canJobBoard })
  const audiences = new Set<DashboardAudience>()
  const salesRole = SALES_ROLES.includes(profile.role)
  if (salesRole && kind !== 'ops') audiences.add('sales')
  if (kind === 'ops') audiences.add('office')
  if (crews !== null) {
    if (crews.all.length > 0) audiences.add('crew')
    // an unknown role that is on no crew, is not office and is not billing keeps what it had: the closer view
    else if (!salesRole && kind !== 'ops' && !billing) audiences.add('sales')
  }
  if (billing) audiences.add('billing')
  const ledSubIds = crews !== null && audiences.has('crew') && crews.all.length > 0 ? crews.all : null
  // A lookup that failed leaves a crew-only viewer with ledSubIds null AND no 'crew' audience: no crew card, no crew data.
  return { userId: profile.id, audiences, financials, books: billing, opensBilling: billing, ledSubIds }
}

/**
 * Is the company's weekly work quiet? At most OFF_SEASON_MAX_VISITS visits on the calendar in the next 14 days AND at least one
 * plan ever sold (a brand-new company is "new", not "off-season"). Only owners and office staff are shown the off-season set, so
 * nobody else pays for the read. A failed read is "not off-season": the usual cards stay.
 */
export async function detectOffSeason(admin: SupabaseClient, orgId: string, viewer: DashboardViewer, features: Pick<OrgFeatures, 'servicePlans'> | null, now = new Date()): Promise<boolean> {
  if (features?.servicePlans !== true) return false
  if (!viewer.audiences.has('owner') && !viewer.audiences.has('office')) return false
  try {
    const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
    const { count, error } = await orgDb(admin, orgId).from('service_plans').select('id', { count: 'exact', head: true })
    if (error || !count) return false
    const page = await loadVisitsPage(admin, orgId, { from: today, to: addDaysYmd(today, 13), accessNotes: false, offset: 0, limit: OFF_SEASON_MAX_VISITS + 1 })
    return page.visits.filter((v) => v.status === 'scheduled').length <= OFF_SEASON_MAX_VISITS && !page.hasMore
  } catch (e) {
    console.error('dashboard: off-season check failed', e)
    return false
  }
}

/** Who is saving, and where the company's dashboard stands now (the route reads both; the writer enforces the rules). */
export type SaveContext = {
  /** `isSuperAdmin(profile)`: the owner. */
  owner: boolean
  /** The company's industry profile id: a roofing company is never switched to cards. */
  profileId: string
  /** What the company's dashboard is now (`resolveDashboard(...).mode`). */
  currentMode: DashboardMode
  /** What a reset returns to: cards when the profile has a starting list, else classic. */
  startMode: DashboardMode
}

/**
 * The ONE writer of the card list. Validated against the catalog and the company's features; `reset` returns to the profile's
 * starting list. Rules enforced HERE, not only in the screen: saving a classic sections list (which can hide "Estimated pay" and
 * the like) and switching between the classic dashboard and cards are the OWNER's alone, and a roofing company cannot be switched
 * to cards at all. An admin may still edit an existing card dashboard.
 */
export async function saveDashboardCards(
  admin: SupabaseClient,
  orgId: string,
  input: unknown,
  features: OrgFeatures | null,
  ctx: SaveContext,
  opts: { reset?: boolean } = {}
): Promise<{ ok: true; cards: SavedCard[] | null } | { ok: false; error: string; status: 400 | 403 | 500 }> {
  if (opts.reset) {
    // A reset can undo the owner's hidden sections (classic) or switch the dashboard type: neither is an admin's.
    if (!ctx.owner && (ctx.currentMode === 'classic' || ctx.currentMode !== ctx.startMode)) return { ok: false, error: 'Only the owner can switch the dashboard type', status: 403 }
    const { error } = await mergeOrgSettings(admin, orgId, {}, { path: [DASHBOARD_CARDS_SETTINGS_KEY], remove: ['cards'] })
    return error ? { ok: false, error: 'Could not save', status: 500 } : { ok: true, cards: null }
  }
  const parsed = parseCardsInput(input, features)
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 }
  const target: DashboardMode = isClassicCard(dashboardCardByKey(parsed.cards[0].key)!) ? 'classic' : 'cards'
  if (target === 'classic' && !ctx.owner) return { ok: false, error: 'Only the owner can change which sections the dashboard shows', status: 403 }
  if (target !== ctx.currentMode) {
    if (!ctx.owner) return { ok: false, error: 'Only the owner can switch the dashboard type', status: 403 }
    if (target === 'cards' && ctx.profileId === 'roofing') return { ok: false, error: 'This company keeps the classic dashboard', status: 403 }
  }
  const { error } = await mergeOrgSettings(admin, orgId, { cards: parsed.cards, [MOVED_IN_KEY]: true }, { path: [DASHBOARD_CARDS_SETTINGS_KEY] })
  return error ? { ok: false, error: 'Could not save', status: 500 } : { ok: true, cards: parsed.cards }
}

/* ------------------------------------------------------------------------ *
 * Numbers
 * ------------------------------------------------------------------------ */

const TOP_REASONS = 3
const ROLE_LOADERS = new Set<string>(['revenuePerCrewHour', 'contractedRecurring', 'cancellations', 'jobHours', 'projects', 'office', 'sales', 'crewDay', 'billing', 'renewals', 'goals', 'needsYou', 'jobsBoard', 'deals', 'profit', 'performance', 'pulse'])

export type DashboardWindow = {
  /** First and last DAY of the week (Sunday..Saturday) and today, in the company's zone. */
  from: string; today: string; weekEnd: string; monthStart: string; timeZone: string
  /** The month and today as exact instants in the company's zone ([start, next start) and [today 00:00, today's last millisecond]). */
  monthStartIso: string; nextMonthStartIso: string; todayFromIso: string; todayToIso: string
  /** The same week as exact instants: the company's Sunday 00:00 through the last millisecond of its Saturday. */
  fromIso: string; toIso: string
  /** Last calendar day of this month in the company's zone. */
  monthEnd: string
}

/** Midnight at the start of a calendar day in a zone, as an instant (the time zone database: right on both clock-change days). */

export function dashboardWindow(now: Date, timeZone: string): DashboardWindow {
  // The week starts on Sunday, like the classic dashboard's "week" (lib/date-ranges.ts), counted from the company's own today.
  const today = ymdInZone(now, timeZone)
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
  const from = addDaysYmd(today, -weekday)
  const fromIso = zonedInstant(from, '00:00', timeZone).toISOString()
  const toIso = new Date(zonedInstant(addDaysYmd(from, 7), '00:00', timeZone).getTime() - 1).toISOString()
  const monthStart = `${today.slice(0, 7)}-01`
  const nextMonthStart = addDaysYmd(`${today.slice(0, 7)}-28`, 4).slice(0, 7) + '-01'
  return {
    from, today, weekEnd: addDaysYmd(from, 6), monthStart, monthEnd: addDaysYmd(nextMonthStart, -1), timeZone, fromIso, toIso,
    monthStartIso: zonedInstant(monthStart, '00:00', timeZone).toISOString(), nextMonthStartIso: zonedInstant(nextMonthStart, '00:00', timeZone).toISOString(),
    todayFromIso: zonedInstant(today, '00:00', timeZone).toISOString(), todayToIso: new Date(zonedInstant(addDaysYmd(today, 1), '00:00', timeZone).getTime() - 1).toISOString(),
  }
}

/**
 * The page filters as the loaders need them (lib/dashboard-filters.ts): the division's slug AND its label (the Revenue report's billed
 * rows carry the trade's label), and the company days the dates cover. null = not filtered.
 */
export type ActiveDashboardFilters = { division: { slug: string; label: string } | null; span: FilterSpan | null }

/**
 * The dashboard's page filters from the URL (lib/dashboard-filters.ts), checked against the company's own trades, plus what the
 * loaders need: the division's label (the Revenue report's billed rows carry it) and the company days the dates cover.
 * A failed trades read = no Division filter (the picker is not drawn), never an error page.
 */
export async function resolvePageFilters(
  admin: SupabaseClient,
  orgId: string,
  searchParams: Record<string, string | string[] | undefined> | null | undefined,
  now = new Date()
): Promise<{ filters: DashboardFilters; divisions: Array<{ slug: string; label: string }>; active: ActiveDashboardFilters; spanLabel: string | null; timeZone: string }> {
  const [timeZone, trades] = await Promise.all([
    loadOrgTimeZone(admin, orgId),
    loadOrgTrades(admin, orgId).catch((e) => { console.error('dashboard: trades read failed', e); return [] }),
  ])
  const all = orderedTrades(trades)
  const filters = parseDashboardFilters(searchParams, all.map((t) => t.slug))
  const span = filterSpan(filters, ymdInZone(now, timeZone))
  const picked = filters.division ? all.find((t) => t.slug === filters.division) ?? null : null
  return {
    filters,
    divisions: activeTrades(all).map((t) => ({ slug: t.slug, label: t.label })),
    active: { division: picked ? { slug: picked.slug, label: picked.label } : null, span },
    spanLabel: span?.label ?? null,
    timeZone,
  }
}

/**
 * A card as the active filters make it: a Revenue billed card gets the trade filter; a card whose dates the filter sets loses its
 * period words and its goal (a weekly goal means nothing over 30 days); `note` = what it cannot honor. Pure.
 */
export function filteredCard(card: DashboardCard, goal: number | null, filters: ActiveDashboardFilters | null | undefined): { card: DashboardCard; goal: number | null; datesFiltered: boolean; note: string | null } {
  if (!filters || (!filters.division && !filters.span)) return { card, goal, datesFiltered: false, note: null }
  const support = cardFilterSupport(card)
  const datesFiltered = !!filters.span && support.dates
  let next = card
  if (filters.division && support.division === 'trade' && card.source.kind === 'report') {
    next = { ...next, source: { ...card.source, spec: { ...card.source.spec, filters: [...card.source.spec.filters, { column: 'trade', op: 'eq', value: filters.division.label }] } } }
  }
  if (datesFiltered) next = { ...next, label: periodFreeLabel(next.label) }
  return { card: next, goal: datesFiltered ? null : goal, datesFiltered, note: filterNoteFor(card, { division: !!filters.division, dates: !!filters.span }) }
}

/**
 * With dates picked, "Billed this week", "Billed this month" and "Billed, last 7 days" are one number: keep the first card that takes
 * the dates and drop the rest. Totals only, matched on what they add up; without a date filter every card stays. Pure.
 */
export function oneCardPerNumber<T extends { card: DashboardCard; datesFiltered: boolean }>(cards: T[]): T[] {
  const numberOf = (c: DashboardCard) => {
    if (c.source.kind !== 'report' || c.source.read !== 'total') return null
    const { dataset, metric, filters } = c.source.spec
    return JSON.stringify([dataset, metric, filters])
  }
  const kept = new Map<string, T>()
  for (const x of cards) { const n = x.datesFiltered ? numberOf(x.card) : null; if (n && !kept.has(n)) kept.set(n, x) }
  return cards.filter((x) => { const n = numberOf(x.card); return !n || !kept.has(n) || kept.get(n) === x })
}

/** The report runner for one viewer: a salesperson (not an owner) only ever reads their own deals — narrowing, never widening. */
function narrowCtx(ctx: ReportContext, viewer: DashboardViewerInfo): ReportContext {
  return viewer.audiences.has('owner') ? ctx : { ...ctx, scope: 'own', scopedUserIds: [viewer.userId] }
}

const tile = (card: DashboardCard, goal: number | null, value: number | null, sub?: string): TileData => ({
  kind: 'tile', key: card.key, label: card.label, display: card.display as TileData['display'], value, goal, ...(sub ? { sub } : {}),
})

/** Exact bounds for a report card's window: this week or this month, as days or instants depending on the view's date column. */
export function cardBounds(win: DashboardWindow, dataset: ReportSpec['dataset'], range: 'week' | 'month'): { start: string; end: string } {
  return range === 'month' ? zonedDayBounds(dataset, win.monthStart, win.monthEnd, win.timeZone) : zonedDayBounds(dataset, win.from, win.weekEnd, win.timeZone)
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The same span one period earlier, for Today's trend line (2026-12-22): this month so far → the same days of last month (cut
 * to that month's length), this week so far → the same days and time last week. Instants through the time-zone database
 * (right on both clock-change days); day-dated views get days. `vs` is what the change line says after the percent.
 */
export function previousSpan(now: Date, timeZone: string, dataset: ReportSpec['dataset'], range: 'week' | 'month'): { start: string; end: string; vs: string } {
  const win = dashboardWindow(now, timeZone)
  const day = DATASETS[dataset].dateColumnIsDay
  const hms = formatInTimeZone(now, timeZone, 'HH:mm:ss.SSS')
  if (range === 'week') {
    const start = addDaysYmd(win.from, -7)
    const endDay = addDaysYmd(win.today, -7)
    return day
      ? { start, end: endDay, vs: 'vs same days last week' }
      : { start: zonedInstant(start, '00:00', timeZone).toISOString(), end: fromZonedTime(`${endDay}T${hms}`, timeZone).toISOString(), vs: 'vs same days last week' }
  }
  const dom = Number(win.today.slice(8, 10))
  const prevStart = addDaysYmd(win.monthStart, -1).slice(0, 7) + '-01'
  const prevLen = Number(addDaysYmd(win.monthStart, -1).slice(8, 10))
  const days = Math.min(dom, prevLen)
  const endDay = `${prevStart.slice(0, 8)}${String(days).padStart(2, '0')}`
  const mon = MONTH_SHORT[Number(prevStart.slice(5, 7)) - 1]
  const vs = days === 1 ? `vs ${mon} 1` : `vs ${mon} 1–${days}`
  if (day) return { start: prevStart, end: endDay, vs }
  // Past the end of a shorter month (Mar 30 vs Feb), the whole of last month counts.
  const end = dom > prevLen ? new Date(Date.parse(win.monthStartIso) - 1).toISOString() : fromZonedTime(`${endDay}T${hms}`, timeZone).toISOString()
  return { start: zonedInstant(prevStart, '00:00', timeZone).toISOString(), end, vs }
}

/** Who may share one by-day read: the same view and filters, read with the same money fence and the same people's rows. */
export function dayReadKey(spec: Pick<ReportSpec, 'dataset' | 'filters'>, ctx: Pick<ReportContext, 'finance' | 'scope' | 'scopedUserIds'>): string {
  return JSON.stringify([spec.dataset, spec.filters, ctx.finance, ctx.scope, ctx.scopedUserIds ? [...ctx.scopedUserIds].sort() : null])
}

export async function loadDashboardCardData(
  admin: SupabaseClient,
  args: { profile: Profile; viewer: DashboardViewerInfo; cards: Array<{ card: DashboardCard; goal: number | null }>; features: OrgFeatures | null; now?: Date; roleSettings?: DashboardRoleSettings; /** Also read each week / month report card over the same span one period earlier (Today's trend line). */ compare?: boolean; /** Already read by the caller (one read per page load). */ timeZone?: string; /** The page filters (Division, dates); left out = every card on its own window. */ filters?: ActiveDashboardFilters | null; perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; /** Dashboard only: also read the deeper charts (Profit's six-month margin). */ charts?: boolean; /** Only these tiles read a trend line (Today's four); left out = every one that can. */ sparks?: ReadonlySet<string> }
): Promise<CardData[]> {
  const { profile, viewer, features } = args
  const orgId = profile.org_id
  const now = args.now ?? new Date()
  const win = dashboardWindow(now, args.timeZone ?? (await loadOrgTimeZone(admin, orgId)))

  // Defense in depth: whatever list the caller passes, a card this viewer may not see (audience, money, season, feature) is never
  // loaded — the same rule as the page's own filter (cardsForViewer), so a hidden card's loader does not run.
  const visibleCards = args.cards.filter(({ card }) => cardsForViewer([{ key: card.key, goal: null }], viewer, features).length > 0)
  // The page filters: each card as they make it (trade filter, period words), and which cards read the filter's dates.
  const filters = args.filters ?? null
  const shaped = oneCardPerNumber(visibleCards.map(({ card, goal }) => filteredCard(card, goal, filters)))
  const allowed = shaped.map(({ card, goal }) => ({ card, goal }))
  const datesFiltered = new Set(shaped.filter((x) => x.datesFiltered).map((x) => x.card.key))
  const notes = new Map(shaped.flatMap((x) => (x.note ? [[x.card.key, x.note] as const] : [])))
  const spanBounds = (dataset: ReportSpec['dataset']) => zonedDayBounds(dataset, filters!.span!.from, filters!.span!.to, win.timeZone)
  const boundsFor = (key: string, src: Extract<CardSource, { kind: 'report' }>) => datesFiltered.has(key) ? spanBounds(src.spec.dataset) : src.range === 'spec' ? undefined : cardBounds(win, src.spec.dataset, src.range)
  const once = <T,>(fn: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= fn()) }
  const viewerReportCtx = once(() => buildReportContext(admin, profile, args.perms))
  const reportCtx = once(async () => narrowCtx(await viewerReportCtx(), viewer))
  // Visits this week, narrowed to the crews a crew lead leads (office staff and owners see every crew).
  const ownCrewsOnly = !!viewer.ledSubIds && !viewer.audiences.has('owner') && !viewer.audiences.has('office')
  const visits = once(async (): Promise<VisitView[]> => {
    const all = (await loadVisits(admin, orgId, { from: win.from, to: win.weekEnd, accessNotes: false })).filter((v) => v.status !== 'cancelled')
    return ownCrewsOnly ? all.filter((v) => !!v.subId && viewer.ledSubIds!.includes(v.subId)) : all
  })
  // One scan per (dataset, week, grouping, filters) for cards that sum different columns of it (billed + collected share rpt_revenue):
  // the first card's run also sums its siblings' columns (the runner's `alsoSum`).
  // The page's dates replace a card's own window: such cards share runs only with each other ('filter').
  const rangeOf = (key: string, src: Extract<CardSource, { kind: 'report' }>) => (datesFiltered.has(key) ? 'filter' : src.range)
  const runKey = (spec: ReportSpec, range: string) => JSON.stringify([spec.dataset, range, spec.groupBy ?? null, spec.filters, spec.metric.kind])
  const siblingSums = new Map<string, string[]>()
  for (const { card } of allowed) {
    const src = card.source
    if (src.kind !== 'report' || src.spec.metric.kind !== 'sum') continue
    const k = runKey(src.spec, rangeOf(card.key, src))
    const cols = siblingSums.get(k) ?? []
    if (!cols.includes(src.spec.metric.column)) cols.push(src.spec.metric.column)
    siblingSums.set(k, cols)
  }
  const reportRuns = new Map<string, Promise<ReportResult>>()
  const runCard = (ctx: ReportContext, cardKey: string, src: Extract<CardSource, { kind: 'report' }>): Promise<ReportResult> => {
    const k = runKey(src.spec, rangeOf(cardKey, src))
    const cols = siblingSums.get(k)
    // Only a plain summed card shares; every other spec runs as written.
    const spec: ReportSpec = cols && src.spec.metric.kind === 'sum' && cols.length > 1 ? { ...src.spec, metric: { kind: 'sum', column: cols[0] }, alsoSum: cols.slice(1) } : src.spec
    const key = cols && cols.length > 1 ? k : `${k}|${JSON.stringify(src.spec.metric)}`
    let p = reportRuns.get(key)
    if (!p) { const bounds = boundsFor(cardKey, src); p = runReport(admin, ctx, spec, bounds ? { bounds } : {}); reportRuns.set(key, p) }
    return p
  }
  const weeklySpark = async (ctx: ReportContext, spec: ReportSpec): Promise<number[] | undefined> => {
    const from = addDaysYmd(win.today, -(SPARK_WEEKS * 7 - 1))
    const d = await runReport(admin, ctx, { ...spec, groupBy: '@day' }, { bounds: zonedDayBounds(spec.dataset, from, win.today, win.timeZone), day: { timeZone: win.timeZone } })
    return d.truncated ? undefined : weeklySeries(d.rows.map((row) => ({ day: String(row.group), value: Number(row.value) || 0 })), win.today)
  }
  // Money in and billed (rpt_revenue) is dated by day and costly for the database to plan, and Today read it once per card per
  // span. One by-day read answers a card's span, the one before and its weekly line; cards on the same view share it.
  const dailyReads = new Map<string, Promise<ReportResult>>()
  const fromDays = async (ctx: ReportContext, src: Extract<CardSource, { kind: 'report' }>, span: { start: string; end: string }, wantSpark: boolean) => {
    if (src.spec.metric.kind !== 'sum' || src.range === 'spec' || !DATASETS[src.spec.dataset].dateColumnIsDay) return null
    const sameRead = (o: ReportSpec) => o.dataset === src.spec.dataset && JSON.stringify(o.filters) === JSON.stringify(src.spec.filters)
    const columns = Array.from(new Set(allowed.flatMap(({ card }) => (card.source.kind === 'report' && card.source.spec.metric.kind === 'sum' && sameRead(card.source.spec) ? [card.source.spec.metric.column] : []))))
    const sparkFrom = addDaysYmd(win.today, -(SPARK_WEEKS * 7 - 1))
    const lastMonthStart = `${addDaysYmd(win.monthStart, -1).slice(0, 7)}-01`
    const start = sparkFrom < lastMonthStart ? sparkFrom : lastMonthStart
    const end = win.monthEnd > win.weekEnd ? win.monthEnd : win.weekEnd
    const key = dayReadKey(src.spec, ctx)
    let read = dailyReads.get(key)
    if (!read) {
      const spec: ReportSpec = { ...src.spec, groupBy: '@day', metric: { kind: 'sum', column: columns[0] }, alsoSum: columns.slice(1), sortBy: undefined, limit: undefined }
      read = runReport(admin, ctx, spec, { bounds: { start, end }, day: { timeZone: win.timeZone } })
      dailyReads.set(key, read)
    }
    const r = await read
    if (r.truncated) return null
    const field = src.spec.metric.column === columns[0] ? 'value' : `sum_${src.spec.metric.column}`
    const days = r.rows.map((row) => ({ day: String(row.group), value: Number(row[field]) || 0 }))
    const total = (b: { start: string; end: string }) => Math.round(days.reduce((t, d) => (d.day >= b.start && d.day <= b.end ? t + d.value : t), 0) * 100) / 100
    return {
      value: total(cardBounds(win, src.spec.dataset, src.range)),
      previous: total(span),
      spark: wantSpark ? weeklySeries(days.filter((d) => d.day >= sparkFrom && d.day <= win.today), win.today) : undefined,
    }
  }
  const userNames = async (ids: string[]) => {
    const out = new Map<string, string>()
    if (ids.length === 0) return out
    const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', ids)
    for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) out.set(u.id, u.full_name || 'Unnamed')
    return out
  }
  const plans = once(() => loadServicePlans(admin, orgId))
  const unpaid = once(() => loadUnpaidInvoices(admin, orgId))
  // Role cards (lib/dashboard-role-loaders.ts) share the same memoised readers, so no source is read twice for one page.
  const roleCtx: RoleCtx = {
    admin, orgId, profile, viewer, features, win, now,
    visitsToday: once(async () => (await visits()).filter((v) => v.scheduledDate === win.today)),
    plans, unpaid, reportCtx, viewerReportCtx,
    runWeek: async (spec) => runReport(admin, await reportCtx(), spec, { bounds: cardBounds(win, spec.dataset, 'week') }),
    runMonth: async (spec) => runReport(admin, await reportCtx(), spec, { bounds: cardBounds(win, spec.dataset, 'month') }),
    runSpec: async (spec) => runReport(admin, await reportCtx(), spec),
    roleSettings: args.roleSettings,
    lastWeekSoFar: () => previousSpan(now, win.timeZone, 'sales', 'week'),
    compare: args.compare, charts: args.charts, sparks: args.sparks,
    filters: filters ? { division: filters.division, span: filters.span } : null,
    datesFiltered: (key) => datesFiltered.has(key),
    openJobs: once(() => loadOpenJobs(admin, orgId)),
    doneJobs: once(() => loadDoneJobs(admin, orgId, win, filters?.span ?? null)),
  }
  // The books cards (collected this week): money:record is enough, so the report runs with the money fence open for THIS card
  // only (it reads one collected total, never cost, profit or pay) and over the company, not the viewer's own deals.
  const booksCtx = once(async () => ({ ...(await reportCtx()), finance: true, scope: 'all' as const, scopedUserIds: null }))

  async function one(item: { card: DashboardCard; goal: number | null }): Promise<CardData | null> {
    const r = await oneInner(item)
    if (!r) return r
    const note = notes.get(item.card.key)
    // A number the page filters changed: a 0 is the answer ("$0"), not "nothing yet".
    const support = cardFilterSupport(item.card)
    const filtered = r.kind === 'tile' && (datesFiltered.has(item.card.key) || (!!filters?.division && !!support.division))
    const noLink = r.kind === 'tile' && viewer.opensBilling === false && TODAY_CARD_HREF[item.card.key]?.startsWith('/billing')
    return { ...r, group: item.card.group, ...(noLink ? { noLink: true } : {}), ...(note ? { filterNote: note } : {}), ...(filtered ? { filtered: true } : {}) } as CardData
  }
  async function oneInner({ card, goal }: { card: DashboardCard; goal: number | null }): Promise<CardData | null> {
    const src = card.source
    try {
      if (src.kind === 'report') {
        const ctx = card.money === 'books' && !viewer.financials && viewer.books ? await booksCtx() : await reportCtx()
        // Today's trend: the same spec, viewer scope and money fence over the same span one period earlier, read alongside the
        // current number. A failed earlier read = no trend line.
        // A card on the page filter's dates has no "same days last period" and no weekly line: the filter is the window.
        const ownWindow = !datesFiltered.has(card.key)
        const span = ownWindow && args.compare && src.spec.metric.kind !== 'rate' && src.range !== 'spec' && src.read === 'total' ? previousSpan(now, win.timeZone, src.spec.dataset, src.range) : null
        const wantSpark = ownWindow && !!args.compare && (!args.sparks || args.sparks.has(card.key)) && card.display === 'money' && src.range !== 'spec' && src.read === 'total' && src.spec.metric.kind === 'sum'
        if (span) {
          // A failed combined read falls back to the separate reads below.
          const d = await fromDays(ctx, src, span, wantSpark).catch((e) => { console.error('dashboard card: by-day read failed', card.key, e); return null })
          if (d) return { ...tile(card, goal, d.value), previous: d.previous, vs: span.vs, ...(d.spark ? { spark: d.spark } : {}) }
        }
        const prevP = span ? runReport(admin, ctx, src.spec, { bounds: { start: span.start, end: span.end } }).then((p) => p.summary?.value ?? 0, (e) => { console.error('dashboard card: previous period failed', card.key, e); return null }) : null
        // The sparkline: the same spec, scope and money fence by the company's day over the last eight weeks, read alongside.
        const sparkP = wantSpark
          ? weeklySpark(ctx, src.spec).catch((e) => { console.error('dashboard card: weekly line failed', card.key, e); return undefined })
          : null
        const r = await runCard(ctx, card.key, src)
        if (src.read === 'groups') {
          // One row per salesperson, grouped by user id (two people with the same name stay two rows); the name is only the label.
          const ids = r.rows.map((row) => String(row.group)).filter((id) => id !== '(none)')
          const names = await userNames(ids)
          // "Sold this month by rep": the same rows as ranked bars, dollars only.
          const ranked = card.key === 'sold-by-rep-month'
          const lb: LeaderboardData = {
            kind: 'leaderboard', key: card.key, label: card.label, failed: false, empty: datesFiltered.has(card.key) ? 'Nothing in these dates.' : ranked ? 'No sales yet this month.' : 'Nothing this week yet.', ...(ranked ? { bars: true } : {}),
            columns: ranked ? [{ key: 'dollars', label: 'Dollars sold', format: 'money' }] : [{ key: 'wins', label: 'Quotes won', format: 'count' }, { key: 'dollars', label: 'Dollars sold', format: 'money' }],
            rows: r.rows.map((row) => {
              const id = String(row.group)
              return { id, name: id === '(none)' ? 'No closer' : names.get(id) ?? 'Unnamed', values: ranked ? [Number(row.value) || 0] : [Number(row.rows) || 0, Number(row.value) || 0] }
            }),
          }
          return lb
        }
        if (src.spec.metric.kind === 'sum') {
          const cols = siblingSums.get(runKey(src.spec, rangeOf(card.key, src)))
          if (cols && cols.length > 1 && src.spec.metric.column !== cols[0]) {
            return tile(card, goal, r.rows.reduce((t, row) => t + (Number(row[`sum_${(src.spec.metric as { column: string }).column}`]) || 0), 0))
          }
        }
        const rate = src.spec.metric.kind === 'rate'
        const value = rate ? (r.scanned > 0 ? Number(r.rows[0]?.value ?? 0) : null) : r.summary?.value ?? 0
        const spark = sparkP ? await sparkP : undefined
        if (span && prevP) return { ...tile(card, goal, value), previous: await prevP, vs: span.vs, ...(spark ? { spark } : {}) }
        return tile(card, goal, value)
      }
      // An existing screen drawn whole (the operations dashboard): it loads its own numbers through its own gated API. A person
      // limited to some work categories, or a closer, gets none (that API is denied to them, like every company-wide card).
      if (src.kind === 'widget') return !seesEveryRecord(recordScopeOf(profile)) ? null : { kind: 'widget', key: card.key, label: card.label, widget: src.widget }
      if (src.kind !== 'loader') return null
      // Weather and work: no numbers here. The card loads itself, and its routes apply the schedule permission and the viewer's scope.
      // Someone without the job board gets no card at all (never an empty grid cell).
      if (src.loader === 'weather') return (await resolveOpsAccess(admin, profile.id, profile as never).then((a) => a.canJobBoard, () => false)) ? { kind: 'weather', key: card.key, label: card.label, group: card.group } : null
      if (ROLE_LOADERS.has(src.loader)) return await loadRoleCard(roleCtx, card, goal)
      // The loaders below read the whole company: a closer, or a person limited to some work categories, gets none of
      // them (limits: the same rule as loadRoleCard). Only a crew's own visits stay, and those are already cut to their crews (`visits`).
      if (!seesEveryRecord(recordScopeOf(profile)) && !(src.loader === 'visits' && ownCrewsOnly)) return null

      if (src.loader === 'unpaidInvoices') {
        const loaded = await unpaid()
        if (!loaded) return tile(card, goal, null)
        // The old Today tile: how many are owing, no amounts.
        if (src.measure === 'count') return tile(card, goal, loaded.rows.length, loaded.capped ? 'oldest 5,000 checked' : undefined)
        const owed = loaded.rows.reduce((s, r) => s + r.balanceCents, 0) / 100
        // Overdue = the one rule the billing tiles, Today's unpaid list and the Needs you strip use (unpaidTotals).
        const overdue = unpaidTotals(loaded.rows, win.today).overdueCount
        return tile(card, goal, owed, `${loaded.rows.length} unpaid · ${overdue} overdue${loaded.capped ? ' (oldest checked)' : ''}`)
      }
      if (src.loader === 'servicePlans') {
        const { ready, plans: allPlans } = await plans()
        if (!ready) return tile(card, goal, null)
        const all = allPlans.filter((p) => !isOneOffPlan(p)) // a one-off visit is not a recurring plan
        const value = src.measure === 'active'
          ? all.filter((p) => p.status === 'active').length
          : all.filter((p) => p.created_at && ymdInZone(new Date(p.created_at), win.timeZone) >= win.monthStart).length
        return tile(card, goal, value)
      }
      if (src.loader === 'visits') {
        const v = await visits()
        if (src.measure === 'done') return tile(card, goal, v.filter((x) => x.status === 'completed').length, `of ${v.length} scheduled this week`)
        if (src.measure === 'moved') return tile(card, goal, v.filter((x) => x.moved).length)
        if (src.measure === 'skipped') {
          const skipped = v.filter((x) => x.status === 'skipped')
          const by = new Map<string, number>()
          for (const x of skipped) {
            const why = x.skipReason ? SKIP_REASON_LABELS[x.skipReason as keyof typeof SKIP_REASON_LABELS] ?? x.skipReason : 'No reason given'
            by.set(why, (by.get(why) ?? 0) + 1)
          }
          const top = Array.from(by.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP_REASONS).map(([why, n]) => `${why} ${n}`).join(' · ')
          return tile(card, goal, skipped.length, top || undefined)
        }
        if (src.measure === 'crews') {
          const hoursOn = features?.timeTracking === true
          const crews = new Map<string, { name: string; done: number; skipped: number; seconds: number }>()
          const crewOf = new Map<string, string>()
          for (const x of v) {
            const key = x.subId ?? 'none'
            const c = crews.get(key) ?? { name: x.subName ?? 'No crew assigned', done: 0, skipped: 0, seconds: 0 }
            if (x.status === 'completed') c.done += 1
            if (x.status === 'skipped') c.skipped += 1
            crews.set(key, c)
            crewOf.set(x.id, key)
          }
          let hoursFailed = false
          if (hoursOn) {
            // The same week as the visits above (the company's Sunday through Saturday), read without closing anyone's clock.
            const seconds = await loadWorkSecondsByStop(admin, orgId, { fromIso: win.fromIso, toIso: win.toIso, workOrderIds: Array.from(crewOf.keys()) }).catch(() => null)
            if (!seconds) hoursFailed = true
            else for (const [stopId, secs] of Array.from(seconds.entries())) {
              const c = crews.get(crewOf.get(stopId) ?? '')
              if (c) c.seconds += secs
            }
          }
          const columns: LeaderboardData['columns'] = [{ key: 'done', label: 'Visits done', format: 'count' }, ...(hoursOn ? [{ key: 'hours', label: 'Person-hours', format: 'hours' as const }] : []), { key: 'skips', label: 'Skips', format: 'count' }]
          const rows = Array.from(crews.entries())
            .sort((a, b) => b[1].done - a[1].done || a[1].name.localeCompare(b[1].name))
            .map(([id, c]) => ({ id, name: c.name, values: [c.done, ...(hoursOn ? [hoursFailed ? null : Math.round((c.seconds / 3600) * 10) / 10] : []), c.skipped] }))
          return { kind: 'leaderboard', key: card.key, label: card.label, columns, rows, empty: 'No visits scheduled this week.', failed: false }
        }
      }
      return null
    } catch (e) {
      // Not allowed for this viewer (money fence in the runner): the card is simply not theirs. Anything else: said as a dash.
      if (e instanceof ReportAccessError) return null
      console.error('dashboard card failed', card.key, e)
      if (card.display === 'list') return { kind: 'list', key: card.key, label: card.label, count: 0, rows: [], empty: '', failed: true }
      return card.display === 'leaderboard'
        ? { kind: 'leaderboard', key: card.key, label: card.label, columns: [], rows: [], empty: '', failed: true }
        : tile(card, goal, null)
    }
  }

  const out = await Promise.all(allowed.map(one))
  return out.filter((c): c is CardData => c !== null)
}

/**
 * The "My day" cards for /today: a crew lead's or a field tech's stops, stops left and hours today, from the SAME loaders as the
 * dashboard (one implementation). Empty unless the viewer is on a crew; never carries money.
 */
export async function loadMyDayCards(admin: SupabaseClient, profile: Profile, features: OrgFeatures): Promise<CardData[]> {
  // A company with neither service plans nor the time clock has no crew day to show: no reads at all.
  if (!features.servicePlans && !features.timeTracking) return []
  const viewer = await resolveDashboardViewer(admin, profile)
  if (!viewer.audiences.has('crew') || !viewer.ledSubIds?.length) return []
  const keys = ['my-day', 'my-visits-left', 'my-hours-today']
  const cards = keys.map((k) => dashboardCardByKey(k)).filter((c): c is DashboardCard => !!c && !cardFeatureOff(c, features)).map((card) => ({ card, goal: null }))
  return loadDashboardCardData(admin, { profile, viewer: { ...viewer, financials: false, books: false }, cards, features })
}

/* ------------------------------------------------------------------------ *
 * Role dashboards (2026-12-15): a preset per role, each person's own layout.
 * ------------------------------------------------------------------------ */

type RoleProfile = Profile & { ui_prefs?: unknown }

/**
 * Every card this viewer may have on their role dashboard: a dashboard card the same filter lets them see (audience, money,
 * features, season — `cardsForViewer`), plus the Team scoreboard when its own rule lets them see it (`canSeeTeamScoreboard`).
 * This set is the ONLY gate a saved layout passes: a key outside it is never loaded and never stored.
 */
export function roleCardsAllowed(
  viewer: DashboardViewer,
  features: OrgFeatures | null,
  profile: { role?: string | null; team_id?: string | null },
  opts: { classicCompany?: boolean; anySeason?: boolean } = {}
): Set<string> {
  const keys = DASHBOARD_CARDS.filter((c) => isDashboardCard(c) && !isClassicCard(c)).map((c) => ({ key: c.key, goal: null }))
  // anySeason: what a person may KEEP in a saved layout (an in-season card hidden while the company is off-season is not lost on save).
  const views = opts.anySeason ? [{ ...viewer, offSeason: false }, { ...viewer, offSeason: true }] : [viewer]
  const allowed = new Set(views.flatMap((v) => cardsForViewer(keys, v, features).map((x) => x.card.key)))
  if (canSeeTeamScoreboard(profile)) allowed.add(SCOREBOARD_CARD_KEY)
  // A company on the classic dashboard keeps every classic section as a card (nothing is lost when role dashboards turn on). They
  // draw through the classic dashboard itself, which keeps its own rules for who sees what in each section.
  if (opts.classicCompany) for (const k of CLASSIC_ROLE_KEYS) if (!cardFeatureOff(dashboardCardByKey(k)!, features)) allowed.add(k)
  return allowed
}

/** The classic sections offered on a role dashboard: all but the scoreboard (it is its own card). */
export const CLASSIC_ROLE_KEYS: readonly string[] = DASHBOARD_CARDS.filter((c) => isClassicCard(c) && c.key !== SCOREBOARD_CARD_KEY).map((c) => c.key)

export type RoleDashboardLoad = {
  role: DashboardRole
  cards: CardData[]
  /** The keys in the person's order (what the customize screen edits). */
  layout: string[]
  /** Every card they may add, in catalog order (key, label, description). */
  offered: Array<{ key: string; label: string; description: string }>
  /** They saved their own layout (vs the role's standard preset). */
  custom: boolean
  settings: DashboardRoleSettings
  /** Role dashboards are off: the company's own dashboard with what moved off Today on top. No personal layout. */
  standing?: { opsView: boolean }
}

/** On the Ops view (`users.dashboard_view = 'ops'`). Never a closer: that screen is company-wide, so they keep the sales dashboard. */
export function onOpsView(profile: Profile & { dashboard_view?: string | null }): boolean {
  return profile.dashboard_view === 'ops' && !recordScopeOf(profile).own
}

type RoleWho = { viewer: DashboardViewerInfo; role: DashboardRole; allowed: Set<string>; keep: Set<string>; presetOpts: { opsView: boolean } }

/** The classic sections this company shows today (all of them, or the owner's saved on/off list); none for a card company. */
function classicSectionsKept(orgSettings: unknown): Set<string> {
  const resolved = resolveDashboard(orgSettings, resolveOrgProfile(orgSettings).dashboard.cards)
  return resolved.mode === 'classic' ? new Set(resolved.cards.map((c) => c.key).filter((k) => CLASSIC_ROLE_KEYS.includes(k))) : new Set()
}

/**
 * Who is looking, which preset, and which cards they may see (`allowed`, today) or keep in a saved layout (`keep`: any season).
 * null = no role preset: crew, bookkeeper only, field roles, and an operations-role person without the job board (who keeps the
 * old /ops/dashboard redirect).
 */
async function roleViewer(admin: SupabaseClient, profile: RoleProfile, orgSettings: unknown, features: OrgFeatures | null, known?: DashboardViewerInfo): Promise<RoleWho | null> {
  const resolved = known ?? (await resolveDashboardViewer(admin, profile))
  const role = roleForAudiences(resolved.audiences)
  if (!role) return null
  // An operations-role person keeps the old /ops/dashboard redirect unless they have the job board (the ops preset is built on it).
  if (String(profile.role) === 'operations' && !isSuperAdmin(profile) && (role !== 'ops' || !(await resolveOpsAccess(admin, profile.id, profile)).canJobBoard)) return null
  const viewer = { ...resolved, offSeason: await detectOffSeason(admin, profile.org_id, resolved, features) }
  const classic = classicSectionsKept(orgSettings)
  const cut = (set: Set<string>) => { for (const k of CLASSIC_ROLE_KEYS) if (!classic.has(k)) set.delete(k); return set }
  const allowed = cut(roleCardsAllowed(viewer, features, profile, { classicCompany: classic.size > 0 }))
  const keep = cut(roleCardsAllowed(viewer, features, profile, { classicCompany: classic.size > 0, anySeason: true }))
  return { viewer, role, allowed, keep, presetOpts: { opsView: onOpsView(profile) } }
}

/** The person's layout: saved or preset, with what moved off Today after it until they save again (a saved layout is never rewritten; an emptied one stays empty). */
function personLayout(who: RoleWho, profile: RoleProfile, orgSettings: unknown, features: OrgFeatures | null, allowed: ReadonlySet<string>): { cards: string[]; custom: boolean } {
  const saved = readUserLayout(profile.ui_prefs, who.role)
  const r = resolveLayout(who.role, saved, allowed, features, who.presetOpts)
  if (saved && (saved.movedIn || saved.cards.length === 0)) return r
  return { ...r, cards: [...r.cards, ...dashboardExtras(who.role, orgSettings, resolveOrgProfile(orgSettings).today.ownerTiles, r.cards, allowed)] }
}

const FIELD_WEEK = ['sits-week', 'sales-week', 'inspections-set-week']
/**
 * Role dashboards off: what moved off Today (and the charts) above the dashboard this person already has — every classic section, or
 * the operations view. A number the classic quick stats already say for the same people is not added again. null = a card company,
 * whose own card list carries them (lib/today-cards.ts withDashboardExtras).
 */
function standingLayout(who: RoleWho, profile: RoleProfile, orgSettings: unknown, features: OrgFeatures | null): { cards: string[]; sections: ClassicSection[]; opsView: boolean; ownNumbers: boolean } | null {
  const opsView = who.presetOpts.opsView || (String(profile.role) === 'operations' && !isSuperAdmin(profile))
  const org = resolveOrgProfile(orgSettings)
  const resolved = resolveDashboard(orgSettings, org.dashboard.cards)
  if (!opsView && resolved.mode !== 'classic') return null
  const sections = opsView ? [] : resolved.cards.flatMap((c) => { const def = dashboardCardByKey(c.key); return def?.source.kind === 'classic' && !cardFeatureOff(def, features) ? [def.source.section] : [] })
  const sameNumbers = sections.includes('quick-stats') && (who.role === 'owner' || !(profile.team_id || profile.region_id))
  return { cards: dashboardExtras(who.role, orgSettings, org.today.ownerTiles, sameNumbers ? FIELD_WEEK : [], who.allowed), sections, opsView, ownNumbers: sections.includes('quick-stats') && !sameNumbers }
}

/**
 * The card keys on this person's role dashboard; empty when they have none (switch off, or no preset for them). Today uses it to
 * keep any number the dashboard does not show. `viewer` = the one the caller already resolved.
 */
export async function roleDashboardKeys(admin: SupabaseClient, profile: RoleProfile, orgSettings: unknown, features: OrgFeatures | null, viewer?: DashboardViewerInfo): Promise<string[]> {
  if (!readDashboardRoleSettings(orgSettings).roleDashboards) return []
  const who = await roleViewer(admin, profile, orgSettings, features, viewer)
  return who ? personLayout(who, profile, orgSettings, features, who.allowed).cards : []
}

/**
 * The role dashboard for this person, or null when the company has not turned role dashboards on or the person has no role
 * preset: they keep the dashboard they have today. `classicSections` = the classic sections they keep (drawn by the classic
 * dashboard itself, `embedded`, which the page renders only when this list is not empty).
 */
export async function loadRoleDashboard(admin: SupabaseClient, profile: RoleProfile, orgSettings: unknown, features: OrgFeatures | null, now?: Date, opts: { filters?: ActiveDashboardFilters | null; timeZone?: string; /** The switch is off: also answer the company's own dashboard with what moved off Today (`standingLayout`). */ standing?: boolean } = {}): Promise<(RoleDashboardLoad & { classicSections: ClassicSection[] }) | null> {
  const settings = readDashboardRoleSettings(orgSettings)
  if (!settings.roleDashboards && !opts.standing) return null
  const who = await roleViewer(admin, profile, orgSettings, features)
  if (!who) return null
  const { allowed } = who
  const standing = settings.roleDashboards ? null : standingLayout(who, profile, orgSettings, features)
  if (!settings.roleDashboards && !standing) return null
  const { cards: layout, custom } = standing ? { cards: standing.cards, custom: false } : personLayout(who, profile, orgSettings, features, allowed)
  const list = layout.map((k) => dashboardCardByKey(k)).filter((c): c is DashboardCard => !!c && !isClassicCard(c)).map((card) => ({ card, goal: null }))
  const loaded = await loadDashboardCardData(admin, { profile, viewer: who.viewer, cards: list, features, now, roleSettings: settings, compare: true, charts: true, filters: opts.filters ?? null, ...(opts.timeZone ? { timeZone: opts.timeZone } : {}) })
  const byKey = new Map(loaded.map((c) => [c.key, c]))
  const cards: CardData[] = []
  // The cards drawn by another screen (scoreboard, classic sections, Operations overview) take no page filter: each says so.
  const noteOf = (k: string): { filterNote?: string } => {
    const def = dashboardCardByKey(k)
    const note = def && opts.filters ? filterNoteFor(def, { division: !!opts.filters.division, dates: !!opts.filters.span }) : null
    return note ? { filterNote: note } : {}
  }
  for (const k of layout) {
    const def = dashboardCardByKey(k)
    if (k === SCOREBOARD_CARD_KEY) cards.push({ kind: 'scoreboard', key: k, label: def?.label ?? 'Team scoreboard', ...noteOf(k) })
    else if (def && def.source.kind === 'classic') cards.push({ kind: 'classic', key: k, label: def.label, section: def.source.section, ...noteOf(k) })
    else { const c = byKey.get(k); if (c) cards.push(c.kind === 'tile' && c.history ? { ...c, target: readTodaySettings(orgSettings).marginTarget } : c) }
  }
  // The operations screen's numbers are company-wide: not for a closer or a person limited to some work categories (its API refuses them too).
  const standingOps = !!standing?.opsView && seesEveryRecord(recordScopeOf(profile))
  if (standing) {
    // A rep on a team: the classic numbers below are the team's, so their own are named as theirs.
    if (standing.ownNumbers) for (const c of cards) if (c.kind === 'tile' && / this week$|^Appointments$|^Inspections set$/.test(c.label)) c.label = `Your ${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}`
    // The classic dashboard draws all of its kept sections itself, in their own order (the scoreboard too).
    if (standing.sections.length) cards.push({ kind: 'classic', key: `classic-${standing.sections[0]}`, label: 'Field numbers', section: standing.sections[0], ...noteOf('classic-quick-stats') })
    if (standingOps) cards.push({ kind: 'widget', key: 'ops-overview', label: 'Operations overview', widget: 'ops-dashboard', ...noteOf('ops-overview') })
  }
  const classicSections = standing ? standing.sections : cards.flatMap((c) => (c.kind === 'classic' ? [c.section] : []))
  const offered = DASHBOARD_CARDS.filter((c) => allowed.has(c.key)).map((c) => ({ key: c.key, label: c.label, description: c.description }))
  return { role: who.role, cards, layout: standingOps ? [...layout, 'ops-overview'] : layout, offered, custom, settings, classicSections, ...(standing ? { standing: { opsView: standing.opsView } } : {}) }
}

/**
 * The ONE writer of a person's own layout (`users.ui_prefs.dashboardLayout`, through setUserPref). Validated against what THIS
 * person may see; `reset` clears it (back to the role's standard preset). Cards they may keep but cannot see right now (an
 * in-season card while the company is off-season) stay in the saved layout: the screen never had them to send back.
 */
export async function saveUserDashboardLayout(
  admin: SupabaseClient,
  profile: RoleProfile,
  orgSettings: unknown,
  features: OrgFeatures | null,
  input: unknown,
  opts: { reset?: boolean } = {}
): Promise<{ ok: true } | { ok: false; error: string; status: 400 | 403 | 500 }> {
  if (!readDashboardRoleSettings(orgSettings).roleDashboards) return { ok: false, error: 'Role dashboards are off for this company', status: 403 }
  const who = await roleViewer(admin, profile, orgSettings, features)
  if (!who) return { ok: false, error: 'There is no dashboard layout for your role', status: 403 }
  const target = { userId: profile.id, orgId: profile.org_id }
  if (opts.reset) {
    const r = await setUserPref(admin, target, USER_LAYOUT_PREF_KEY, null)
    return r.ok ? { ok: true } : { ok: false, error: 'Could not save', status: 500 }
  }
  const parsed = parseLayoutInput(input, who.allowed)
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 }
  const before = personLayout(who, profile, orgSettings, features, who.keep).cards
  const r = await setUserPref(admin, target, USER_LAYOUT_PREF_KEY, { role: who.role, cards: keepHidden(before, parsed.cards, who.allowed), movedIn: true })
  return r.ok ? { ok: true } : { ok: false, error: 'Could not save', status: 500 }
}

/**
 * The ONE writer of the company's role-dashboard settings (flat keys at `orgs.settings.dashboardCards`, so the card list beside
 * them is never touched). Turning role dashboards on or off changes everyone's dashboard, so it is the OWNER's (isSuperAdmin, the
 * same rule as switching the dashboard type); the goal type per role is an owner's or an admin's.
 */
export async function saveDashboardRoleSettings(
  admin: SupabaseClient,
  orgId: string,
  input: unknown,
  who: { owner: boolean; admin: boolean }
): Promise<{ ok: true; settings: Partial<DashboardRoleSettings> } | { ok: false; error: string; status: 400 | 403 | 500 }> {
  if (!who.owner && !who.admin) return { ok: false, error: 'Only owners and admins can change this', status: 403 }
  const parsed = parseRoleSettingsInput(input)
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 }
  if ('roleDashboards' in parsed.set && !who.owner) return { ok: false, error: 'Only the owner can turn role dashboards on or off', status: 403 }
  const { error } = await mergeOrgSettings(admin, orgId, parsed.set, { path: [DASHBOARD_CARDS_SETTINGS_KEY] })
  return error ? { ok: false, error: 'Could not save', status: 500 } : { ok: true, settings: parsed.set }
}

/**
 * The menu's "Dashboard" for an ops-only person (role `operations`, not the owner): shown only when role dashboards are on AND
 * they get the ops preset (office audience + the job board) — the same rule as `roleViewer`. Everyone else's menu item is
 * unchanged by role dashboards (anyone with a preset already sees it; no preset = no change). Fails closed (false).
 */
export async function opsHasRoleDashboard(admin: SupabaseClient, profile: Profile, orgSettings: unknown, perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>): Promise<boolean> {
  try {
    // Role dashboards off too (2026-12-23): Today's office numbers live on their Dashboard, so it needs its menu row.
    if (String(profile.role) !== 'operations' || isSuperAdmin(profile)) return false
    const viewer = await resolveDashboardViewer(admin, profile, { perms })
    if (roleForAudiences(viewer.audiences) !== 'ops') return false
    return (await resolveOpsAccess(admin, profile.id, profile, perms)).canJobBoard
  } catch (e) {
    console.error('opsHasRoleDashboard failed', e)
    return false
  }
}
