/**
 * Today's cards by role and the "Needs you" strip (2026-12-22). Server only. Every number comes from an existing loader:
 *   - the number cards are catalog cards loaded by `loadDashboardCardData` (the dashboard's own loader, money fence and scope),
 *     with the same span one period earlier for the trend line (`compare`);
 *   - the strip counts lists that already exist (unpaid invoices, bonus lines waiting, held quotes, AI changes waiting, the
 *     Jobs report's margin) — each gated by the same rule as the page it opens.
 * Rules: docs/rules/reporting-and-dashboards.md → "Today by role (2026-12-22)".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { resolveEffectivePermissionNames } from '@/lib/effective-permissions'

import type { StatTile } from '@/components/ui/stat-tiles'
import { applyDashboardWords, cardsForViewer, type CardData, type PerformanceData, type PulseData } from '@/lib/dashboard-cards'
import { dashboardWindow, loadDashboardCardData, resolveDashboardViewer, roleDashboardKeys } from '@/lib/dashboard-cards-server'
import { roleForAudiences } from '@/lib/dashboard-roles'
import { DASHBOARD_CARDS_SETTINGS_KEY } from '@/lib/dashboard-cards'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type { OrgFeatures } from '@/lib/org-features'
import { mergeOrgSettings } from '@/lib/org-settings'
import { writeAudit } from '@/lib/ai-connector/audit'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { listBlockedQuotes } from '@/lib/quotes/blocked'
import { buildReportContext, runReport } from '@/lib/reporting/run'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import type { Queue } from '@/lib/today'
import { TODAY_BACKUP_CARDS, TODAY_CARD_HREF, TODAY_HERO_COUNT, earlierTodayCards, parseTodaySettingsInput, readTodaySettings, todayCardKeys, todayTile, type TodayRole } from '@/lib/today-cards'
import { buildNeedsYouStrip, type NeedsYouStripItem } from '@/lib/needs-you-strip'
import { resolveStockActor } from '@/lib/equipment-db'
import { countLowStock } from '@/lib/inventory-db'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

type Profile = { id: string; org_id: string; role: string; custom_role_id?: string | null; team_id?: string | null; region_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; ui_prefs?: unknown; dashboard_view?: string | null }

export type TodayKpis = {
  role: TodayRole; tiles: StatTile[]; marginTarget: number | null; financials: boolean
  /** Today's panels on this person's list (each already cut by the card rules; null = not on it, not allowed, or failed). */
  performance: PerformanceData | null
  pulse: PulseData | null
  /** Card keys this person's Dashboard already shows: those numbers leave Today. */
  onDashboard: string[]
}

/**
 * The number cards for this person on Today, or null when their role has no Today cards (crew keep My day, setters their door
 * numbers, field roles and bookkeepers what they had). Money cards are dropped by `cardsForViewer` BEFORE anything loads
 * (reports:financials / books), and `loadDashboardCardData` re-filters every card (defence in depth).
 */
export async function loadTodayKpis(admin: SupabaseClient, profile: Profile, orgSettings: unknown, features: OrgFeatures | null, opts: { now?: Date; terms?: { job: string; jobs: string }; /** The profile's old Today tiles (`today.ownerTiles`): part of each role's standard cards. */ ownerTiles?: readonly string[] | null; /** Read once by the page. */ perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; timeZone?: string } = {}): Promise<TodayKpis | null> {
  const now = opts.now ?? new Date()
  const viewer = await resolveDashboardViewer(admin, profile, { perms: opts.perms })
  const role = roleForAudiences(viewer.audiences)
  if (!role) return null
  const settings = readTodaySettings(orgSettings)
  const wanted = todayCardKeys(role, settings, opts.ownerTiles).map((key) => ({ key, goal: null }))
  let list = cardsForViewer(wanted, viewer, features)
  // The standard Today is four numbers: a hidden one (money, a feature off) is made up from the role's stand-ins. An earlier
  // number that their Dashboard does not show follows the four: a number never disappears.
  if (!settings.cards[role]) {
    const panels = list.filter((c) => c.card.todayPanel)
    const numbers = list.filter((c) => !c.card.todayPanel)
    const backups = TODAY_BACKUP_CARDS[role].filter((k) => !wanted.some((w) => w.key === k)).map((key) => ({ key, goal: null }))
    const more = numbers.length < TODAY_HERO_COUNT ? cardsForViewer(backups, viewer, features) : []
    const hero = [...numbers, ...more].slice(0, TODAY_HERO_COUNT)
    const shown = new Set(hero.map((c) => c.card.key))
    const earlier = cardsForViewer(earlierTodayCards(role, opts.ownerTiles).filter((k) => !shown.has(k)).map((key) => ({ key, goal: null })), viewer, features)
    // A failed read of the dashboard's layout keeps them all: shown twice beats shown nowhere.
    const elsewhere = new Set(earlier.length ? await roleDashboardKeys(admin, profile, orgSettings, features, viewer).catch(() => []) : [])
    list = [...hero, ...earlier.filter((c) => !elsewhere.has(c.card.key)), ...panels]
  }
  // Only the four hero numbers draw a trend line; the tiles after them read no history.
  const sparks = new Set(list.filter((c) => !c.card.todayPanel).slice(0, TODAY_HERO_COUNT).map((c) => c.card.key))
  const loaded = await loadDashboardCardData(admin, { profile, viewer, cards: list, features, now, compare: true, sparks, perms: opts.perms, timeZone: opts.timeZone })
  // In the company's own words ("Project" for a builder): the same rule as the dashboard and Today's My day.
  const byKey = new Map<string, CardData>((opts.terms ? applyDashboardWords(loaded, opts.terms) : loaded).map((c) => [c.key, c]))
  const tiles = list.flatMap(({ card }) => {
    // Panels are drawn whole below the numbers (a failed panel is left out, never drawn as a dash tile).
    if (card.todayPanel) return []
    const c = byKey.get(card.key)
    const t = c ? todayTile(c, { marginTarget: settings.marginTarget, href: TODAY_CARD_HREF[card.key] }) : null
    return t ? [t] : []
  })
  // A failed read keeps every number on Today (folded), never drops one.
  const onDashboard = await roleDashboardKeys(admin, profile, orgSettings, features, viewer).catch(() => [] as string[])
  const performance = byKey.get('financial-performance')
  const pulse = byKey.get('operations-pulse')
  return {
    role, tiles, marginTarget: settings.marginTarget, financials: viewer.financials, onDashboard: Array.from(onDashboard),
    performance: performance?.kind === 'performance' ? performance : null,
    pulse: pulse?.kind === 'pulse' ? pulse : null,
  }
}

export const TODAY_SETTINGS_AUDIT_TOOL = 'settings:today'

/** The ONE writer of Today's settings (flat keys under orgs.settings.dashboardCards; the card list and role keys beside them are untouched). Owner only. */
export async function saveTodaySettings(
  admin: SupabaseClient,
  orgId: string,
  input: unknown,
  features: OrgFeatures | null,
  who: { owner: boolean; actorId: string }
): Promise<{ ok: true } | { ok: false; error: string; status: 400 | 403 | 500 }> {
  if (!who.owner) return { ok: false, error: 'Only the owner can change Today', status: 403 }
  const parsed = parseTodaySettingsInput(input, features)
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 }
  const set: Record<string, unknown> = {}
  const remove: string[] = []
  for (const [k, v] of Object.entries(parsed.set)) {
    if (v === null) remove.push(k)
    else set[k] = v
  }
  // One audit row per change, written FIRST (the shared audit log, lib/ai-connector/audit.ts): no row, no change.
  try {
    await writeAudit(admin, { orgId, userId: who.actorId, clientId: null, tool: TODAY_SETTINGS_AUDIT_TOOL, result: 'ok', args: parsed.set, detail: `Today settings: ${Object.keys(parsed.set).map((k) => `${k}=${JSON.stringify(parsed.set[k])}`).join('; ')}` })
  } catch (e) {
    console.error('today settings: audit failed', e)
    return { ok: false, error: 'Could not save', status: 500 }
  }
  const { error } = await mergeOrgSettings(admin, orgId, set, { path: [DASHBOARD_CARDS_SETTINGS_KEY], remove })
  return error ? { ok: false, error: 'Could not save', status: 500 } : { ok: true }
}

/* ------------------------------------------------------------------------ *
 * Needs you strip
 * ------------------------------------------------------------------------ */

export type NeedsYouStripCtx = {
  /** Today's kind: only owners and office get the strip. */
  kind: 'owner' | 'ops' | 'closer' | 'setter' | 'crew'
  /** The queues Today already loaded (the unpaid card carries its overdue count; AI changes are per person). */
  queues: Queue[]
  unpaidInvoices: (Queue & { overdue?: number }) | null | undefined
  /** May open /billing (callerCanAccessJobBilling). */
  canOpenBilling: boolean
  financials: boolean
  marginTarget: number | null
  /** A work-category-limited person: no company-wide counts (they are not split by category). */
  categoryLimited: boolean
  /** Read once by the page. */
  perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>
  timeZone?: string
  /** Company switches for Equipment / Inventory (missing = off): the service-due and low-stock counts. */
  stock?: { equipment: boolean; inventory: boolean }
  /** Company switches: false = no margin line / no pay approvals line (missing = on). */
  jobCosts?: boolean
  payroll?: boolean
}

/**
 * Margin under target: jobs FINISHED this month with some cost logged (the Profit and margin card's population) whose margin — the
 * Jobs report's own ratio, per job — is under the owner's target. reports:financials only. null = could not be read.
 */
export async function countJobsUnderMarginTarget(admin: SupabaseClient, profile: Profile, target: number, now = new Date(), known: { perms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; timeZone?: string } = {}): Promise<number | null> {
  try {
    const win = dashboardWindow(now, known.timeZone ?? (await loadOrgTimeZone(admin, profile.org_id)))
    const ctx = await buildReportContext(admin, profile as never, known.perms)
    const spec: ReportSpec = {
      dataset: 'jobs', mode: 'summary', groupBy: 'job_number', metric: { kind: 'sum', column: 'profit_before_commission' }, alsoRatio: ['margin'], date: { preset: 'all' }, sortDesc: true,
      filters: [
        { column: 'completed_at', op: 'gte', value: win.monthStartIso },
        { column: 'completed_at', op: 'lte', value: new Date(Date.parse(win.nextMonthStartIso) - 1).toISOString() },
        { column: 'status', op: 'neq', value: 'cancelled' },
        { column: 'cost_state', op: 'eq', value: COST_STATE_LABEL.finished },
      ],
    }
    const r = await runReport(admin, ctx, spec)
    return r.rows.filter((row) => {
      const m = row.ratio_margin
      return m !== null && m !== undefined && m !== '' && Number.isFinite(Number(m)) && Number(m) < target
    }).length
  } catch (e) {
    console.error('today: margin under target failed', e)
    return null
  }
}

/** Bonus lines waiting for approval (the Bonus approval screen). Payroll admins / the owner only. null = could not be read. */
async function countBonusLinesWaiting(admin: SupabaseClient, orgId: string): Promise<number | null> {
  const { count, error } = await orgDb(admin, orgId).from('payroll_bonus_lines').select('id', { count: 'exact', head: true }).eq('status', 'pending_approval')
  return error ? null : count ?? 0
}

/**
 * The "Needs you" strip for owners and office: counts that each open the list behind them. Only lists that exist today
 * (jobs waiting on an inspection have no source yet and are not drawn; low stock / service due only with their switch on). A count that fails to
 * load is left out (the full lists below still say "couldn’t load").
 */
export async function loadNeedsYouStrip(admin: SupabaseClient, profile: Profile, ctx: NeedsYouStripCtx, now = new Date()): Promise<NeedsYouStripItem[]> {
  if (ctx.kind !== 'owner' && ctx.kind !== 'ops') return []
  const owner = ctx.kind === 'owner'
  const mayApprovePay = ctx.payroll !== false && owner && (isSuperAdmin(profile) || isPayrollAdminRole(profile.role))
  const companyWide = !ctx.categoryLimited
  // Equipment / Inventory: switch on AND the person manages them (field-role deny first, custom role names included). Company-wide
  // lists, so not for a category-limited person (like the other company-wide counts here).
  const stockOn = !!ctx.stock && (ctx.stock.equipment || ctx.stock.inventory) && companyWide
  const manage = stockOn ? (await resolveStockActor(admin, profile).catch(() => null))?.manage === true : false
  const stockToday = manage ? await orgTodayYmd(admin, profile.org_id, now).catch(() => null) : null
  const [margin, bonuses, held, fleet, lowStock] = await Promise.all([
    ctx.jobCosts !== false && owner && ctx.financials && ctx.marginTarget !== null && companyWide ? countJobsUnderMarginTarget(admin, profile, ctx.marginTarget, now, { perms: ctx.perms, timeZone: ctx.timeZone }) : Promise.resolve(null),
    mayApprovePay && companyWide ? countBonusLinesWaiting(admin, profile.org_id).catch(() => null) : Promise.resolve(null),
    owner && companyWide ? listBlockedQuotes(admin, profile.org_id).then((r) => r.map((h) => `quote:${h.proposalId}`), () => null) : Promise.resolve(null),
    // Fleet: one read for both lines (equipment that needs someone, crews late on their rig check; never a push).
    manage && stockToday && ctx.stock?.equipment ? import('@/lib/equipment-logs-db').then((m) => m.loadFleetNeedsYou(admin, profile.org_id, now)).catch(() => null) : Promise.resolve(null),
    manage && ctx.stock?.inventory ? countLowStock(admin, profile.org_id).catch(() => null) : Promise.resolve(null),
  ])
  const ai = ctx.queues.find((q) => q.id === 'ai-changes')
  return buildNeedsYouStrip({
    // The unpaid card's overdue count is company-wide (it is not split by category): not for a category-limited person.
    overdueInvoices: companyWide && ctx.unpaidInvoices && typeof ctx.unpaidInvoices.overdue === 'number' ? { count: ctx.unpaidInvoices.overdue, href: ctx.canOpenBilling ? '/billing' : undefined } : null,
    marginUnderTarget: margin === null ? null : { count: margin, href: '/reports/explore?template=profit-by-job' },
    payApprovals: bonuses === null ? null : { count: bonuses, href: '/admin/bonuses' },
    quoteApprovals: held === null ? null : { count: held.length, href: '/proposals', spots: held },
    aiDrafts: ai ? { count: ai.count, href: ai.items[0]?.href } : null,
    serviceDue: fleet === null ? null : { count: fleet.count, down: fleet.down, href: '/equipment?show=needs' },
    rigUnchecked: fleet ? { crews: fleet.lateCrews, href: '/equipment' } : null,
    lowStock: lowStock === null ? null : { count: lowStock, href: '/inventory' },
  })
}
