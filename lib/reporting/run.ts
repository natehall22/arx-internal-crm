/**
 * The ONE report runner. Every screen, export and scheduled email goes through runReport():
 *   - always filters org_id (views are read with the service client, so this is the org fence)
 *   - always applies the viewer's scope (own / team / region / all) on the dataset's owner column
 *   - hides financial data (money columns, cost, margin, pay) from everyone without reports:financials — in rows, filters,
 *     grouping, sorting and exports
 * Metrics themselves are defined once in the SQL views; this file only filters, groups and totals.
 */
import { peopleInScope } from '@/lib/people-scope'
import { NO_CATEGORY, categoryAllowed, recordScopeOf, resolveCategoryScope, type CategoryScope } from '@/lib/category-scope'
import { categoryLabel } from '@/lib/categories'
import { loadOrgCategories } from '@/lib/categories-db'
import type { SupabaseClient } from '@supabase/supabase-js'

import { DEFAULT_SCHEDULE_WEEK_START } from '@/lib/crew-day'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { weekStartOf } from '@/lib/dispatch-week'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { formatInTimeZone } from 'date-fns-tz'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canExportReportsFromPermissionNames, getReportScopeFromPermissionNames } from '@/lib/permissions'
import { DATASETS, columnOf, isDayColumn, type Dataset, type DatasetColumn } from '@/lib/reporting/catalog'
import { MAX_ROWS_RETURNED, MAX_ROWS_SCANNED, dateBounds, instantBounds, type ReportSpec } from '@/lib/reporting/report-spec'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import { applyOutstandingBalance } from '@/lib/job-collection-db'
import { loadBuilderAccountIds } from '@/lib/builder-accounts'
import { hasFinancials } from '@/lib/financials-access'
import { JOB_PLACE_COLUMNS, JOB_PLACE_SOURCE, applyJobPlace } from '@/lib/reporting/job-place'
import { JOB_PROFIT_SOURCE, applyJobProfit, divisionNotCollected, divisionProfitNote, hasRunning, jobProfitNote, leftOutOfProfit, matchesComputed } from '@/lib/reporting/job-profit'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { isMissingColumn } from '@/lib/supabase/errors'
import { DEFAULT_TIMEZONE, ymdInZone } from '@/lib/timezone'
import { PLAN_UNREAD_MESSAGE, reportColumnHidden, reportDatasetHidden, type OrgFeatures } from '@/lib/org-features'
import { loadOrgProfile } from '@/lib/org-profile'

export type ReportContext = {
  orgId: string
  userId: string
  scope: 'own' | 'team' | 'region' | 'all'
  finance: boolean
  canExport: boolean
  /** A closer: own rows only, whatever they were granted (owner rule 2026-12-22), and no report that names no owner. Missing = not a closer. */
  ownRecordsOnly?: true
  /** Users whose rows this viewer may see; null = everyone (scope 'all'). */
  scopedUserIds: string[] | null
  /** Company feature switches (lib/org-features.ts); a dataset of a switched-off feature is refused. Missing = all on. */
  features?: OrgFeatures
  /** The plan could not be read: a refusal by feature says "try again", never "your company does not have it". */
  planUnread?: true
  /**
   * A person limited to some work categories (lib/category-scope.ts): only rows of those categories count, and a report with no
   * category column is refused. `categoryLabels` = the allowed categories' labels (the views carry the label). Missing = no limit.
   */
  categoryScope?: CategoryScope
  categoryLabels?: ReadonlySet<string>
  /** Report templates the company's industry profile offers (lib/org-profile.ts); null/missing = every template. */
  starterReports?: readonly string[] | null
  /** The company's Reports overview row and cards (lib/industry-profiles.ts); null/missing = the roofing overview. */
  /** The company's time zone (`orgs.timezone`) and the day its week starts on (0 = Sunday; Settings, default Monday). Missing = the defaults. */
  timeZone?: string
  weekStartDay?: number
  /** The company has builder accounts (`withBuilders`): Profit by builder is offered and lists show development and lot. Missing = not asked. */
  builders?: boolean
  overview?: { kpis: readonly string[]; tiles: readonly string[] } | null
}

type Viewer = { id: string; org_id: string; role: string; /** Select it: without it an owner whose role is a closer's reads as a closer. */ is_super_admin?: boolean | null; category_limit?: string[] | null; custom_role_id?: string | null; team_id?: string | null; region_id?: string | null }

/** `perms` = the caller's already-resolved permissions (one resolve per page load); left out, they are resolved here. */
export async function buildReportContext(admin: SupabaseClient, profile: Viewer, knownPerms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>, knownOrgProfile?: Awaited<ReturnType<typeof loadOrgProfile>>): Promise<ReportContext> {
  const perms = knownPerms ?? (await resolveEffectivePermissionNames(admin, profile.id, profile))
  const ownRecordsOnly = !!recordScopeOf(profile).own
  const scope = ownRecordsOnly ? 'own' : getReportScopeFromPermissionNames(perms)
  // A failed read leaves the person their own rows only (fails closed).
  const scopedUserIds: string[] | null = scope === 'all' ? null : await peopleInScope(admin, profile, scope).catch((e) => {
    console.error('[reports] whose rows', e)
    return [profile.id]
  })
  const [orgProfile, timeZone, { weekStartDay }] = await Promise.all([knownOrgProfile ?? loadOrgProfile(admin, profile.org_id), loadOrgTimeZone(admin, profile.org_id), loadCrewDaySettings(admin, profile.org_id)])
  const categoryScope = await resolveCategoryScope(admin, profile)
  let categoryLabels: Set<string> | undefined
  if (categoryScope.limited) {
    const list = await loadOrgCategories(admin, profile.org_id)
    categoryLabels = new Set(Array.from(categoryScope.allowed).filter((s) => s !== NO_CATEGORY).flatMap((s) => [categoryLabel(s, list), s]))
  }
  return {
    ...(categoryScope.limited ? { categoryScope, categoryLabels } : {}),
    ...(ownRecordsOnly ? { ownRecordsOnly } : {}),
    timeZone,
    weekStartDay,
    orgId: profile.org_id,
    userId: profile.id,
    scope,
    finance: hasFinancials(perms),
    canExport: canExportReportsFromPermissionNames(perms),
    scopedUserIds,
    features: orgProfile.features,
    ...(orgProfile.planUnread ? { planUnread: true as const } : {}),
    starterReports: orgProfile.starterReports,
    overview: orgProfile.reportsOverview,
  }
}

export type ResultColumn = { key: string; label: string; type: DatasetColumn['type'] }
export type ReportResult = {
  columns: ResultColumn[]
  rows: Record<string, string | number | boolean | null>[]
  /** Summary mode: rows aggregated into groups. Rows mode: rows matched. */
  matched: number
  scanned: number
  truncated: boolean
  summary: { label: string; value: number } | null
  /** What a profit or cost figure leaves out, in plain words: on screen, on paper, in the CSV file and in the scheduled email. */
  note?: string
  /** The jobs that sentence counts out, by cost status: the screen opens exactly those. */
  missing?: { state: string; count: number }[]
  /** Some of these records are dated after today, so no earlier period is like for like. */
  future?: true
}

/** The plain words for a report that does not hold everything: in the CSV file and in the scheduled email. */
export function cutNote(r: Pick<ReportResult, 'rows' | 'matched' | 'truncated'>): string | null {
  if (!r.truncated) return null
  return r.matched > r.rows.length
    ? `Cut short: only ${r.rows.length.toLocaleString('en-US')} of ${r.matched.toLocaleString('en-US')} rows are here.`
    : 'Cut short: there are more records than one report can read.'
}

export class ReportAccessError extends Error {
  constructor(message: string, public status = 403) {
    super(message)
  }
}

/** A column needs reports:financials unless it is a sale price on the viewer's OWN deals (scope 'own'). */
export function needsFinancials(ctx: Pick<ReportContext, 'finance' | 'scope'>, col: DatasetColumn | undefined): boolean {
  if (!col?.sensitive || ctx.finance) return false
  return !(col.own && ctx.scope === 'own')
}

/** The ONE "is this dataset offered to this viewer" rule for feature switches: the list (GET) and every run use it. */
export function datasetOffered(ctx: Pick<ReportContext, 'features'>, datasetKey: string): boolean {
  if ((DATASETS as Record<string, Dataset | undefined>)[datasetKey]?.viewPending) return false
  return !ctx.features || !reportDatasetHidden(datasetKey, ctx.features)
}

/** A report whose rows name no owner is the whole company's: only for the 'all' scope or financials, and never a closer. */
export function companyReportHidden(ctx: Pick<ReportContext, 'finance' | 'scope' | 'ownRecordsOnly'>, ds: Pick<Dataset, 'ownerColumn'>): boolean {
  return !ds.ownerColumn && ctx.scope !== 'all' && (!ctx.finance || ctx.ownRecordsOnly === true)
}

/** The columns a spec's ratios read (numerator and denominator), so the money gate sees them. */
function ratioColumns(ds: Dataset, spec: ReportSpec): string[] {
  return (spec.alsoRatio ?? []).flatMap((k) => {
    const r = (ds.ratios ?? []).find((x) => x.key === k)
    return r ? [r.numerator, r.denominator] : []
  })
}

/** A report refused because of a feature. */
export function featureRefusal(ctx: Pick<ReportContext, 'planUnread'>, words: string): ReportAccessError {
  return ctx.planUnread ? new ReportAccessError(PLAN_UNREAD_MESSAGE, 503) : new ReportAccessError(words)
}

export function checkAccess(ctx: ReportContext, ds: Dataset, spec: ReportSpec): void {
  if (ds.viewPending) throw new ReportAccessError('That report is not available yet.')
  if (!datasetOffered(ctx, ds.key)) throw featureRefusal(ctx, 'That report is for a feature your company has turned off.')
  if (ds.financeOnly && !ctx.finance) throw new ReportAccessError('That report is for owners and finance only.')
  if (companyReportHidden(ctx, ds)) throw new ReportAccessError('That report covers the whole company, which your role cannot see.')
  const used = [
    spec.groupBy && !spec.groupBy.startsWith('@') ? spec.groupBy : null,
    'column' in spec.metric ? spec.metric.column : null,
    ...(spec.alsoSum ?? []),
    ...ratioColumns(ds, spec),
    spec.sortBy ?? null,
    ...spec.filters.map((f) => f.column),
  ].filter(Boolean) as string[]
  if (ctx.features && used.some((k) => reportColumnHidden(ds.key, k, ctx.features!))) throw featureRefusal(ctx, 'That report uses job costs, which your company does not have turned on.')
  if (ctx.categoryScope?.limited && !columnOf(ds, 'category')) throw new ReportAccessError('That report cannot be split by work category yet, so it is hidden while your account is limited to some categories.')
  if (used.some((k) => needsFinancials(ctx, columnOf(ds, k)))) {
    throw new ReportAccessError('That report uses cost, margin or pay figures, which your role cannot see.')
  }
}

/** View columns that are database enums: they can be empty (null) but never '', and comparing one with '' is a database error. */
const ENUM_COLUMNS = new Set(['rpt_invoices.status', 'rpt_job_costs.source', 'rpt_leads.status', 'rpt_opportunities.status', 'rpt_sales.payment_method'])

/** True when the report lists builder accounts only: its names are builders. */
export const isBuilderReport = (spec: Pick<ReportSpec, 'dataset' | 'filters'>): boolean => spec.dataset === 'jobs' && spec.filters.some((f) => f.column === 'is_builder' && f.op === 'is_true')
const labelIn = (spec: ReportSpec, ds: Dataset, col: DatasetColumn): string => (ds.key === 'jobs' && col.key === 'customer' && isBuilderReport(spec) ? 'Builder' : col.label)

/** Adds whether the company has builder accounts (lib/builder-accounts.ts): what the report list and a job list's columns ask. A failed read = no. */
export async function withBuilders(admin: SupabaseClient, ctx: ReportContext): Promise<ReportContext> {
  const ids = await loadBuilderAccountIds(admin, ctx.orgId).catch((e) => {
    console.error('[reports] could not read builder accounts', e)
    return new Set<string>()
  })
  return { ...ctx, builders: ids.size > 0 }
}
const BUILDER_COLUMNS = ['development', 'lot', 'is_builder']

/** Columns the viewer may see in row listings. */
export function visibleColumns(ctx: ReportContext, ds: Dataset): DatasetColumn[] {
  return ds.columns.filter((c) => !c.hidden && !needsFinancials(ctx, c) && !(ctx.features && reportColumnHidden(ds.key, c.key, ctx.features)) && (ctx.builders === true || !BUILDER_COLUMNS.includes(c.key)))
}

/**
 * Loud, once per column per server process: a column a newer migration adds is not in the view yet, so the runner read the
 * rest. For Sales' "Change order" column it also means Sold still leaves signed change orders out (202612220700 not applied).
 */
const warnedPending = new Set<string>()
function warnPendingMigration(ds: Dataset, missing: string[]) {
  for (const key of missing) {
    const tag = `${ds.view}.${key}`
    if (warnedPending.has(tag)) continue
    warnedPending.add(tag)
    const col = columnOf(ds, key)
    const extra = ds.adjustment?.flagColumn === key ? ' Until it is applied, totals leave those rows out (Sold does not include signed change orders yet).' : ''
    console.error(`[reports] MIGRATION NOT APPLIED: ${col?.pendingMigration ?? 'a pending migration'} (${tag} is missing); read without it.${extra}`)
  }
}

/** "Total Sold"; a column already called a total says it once. */
const totalLabel = (label: string) => (/^total /i.test(label) ? label : `Total ${label}`)

/** `@day` grouping (callers that pass `opts.day` only): a day-dated column as it is, a timestamp as the company's calendar day. */
function dayKey(v: unknown, timeZone: string): string {
  if (!v) return 'No date'
  const s = String(v)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ymdInZone(new Date(s), timeZone)
}

/** An instant as the company's own day and time, "2026-12-27 19:42" (screen, file and email alike); a plain day or blank as it is. */
function companyTime(v: unknown, timeZone: string): string | null {
  if (!v) return null
  const s = String(v)
  const d = new Date(s)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) ? s : formatInTimeZone(d, timeZone, 'yyyy-MM-dd HH:mm')
}

function groupKey(row: Record<string, unknown>, ds: Dataset, groupBy: string | null | undefined, clock: { timeZone: string; weekStartDay: number }, day?: { timeZone: string; column?: string }): string {
  if (!groupBy) return 'Total'
  if (groupBy === '@day' && day) return dayKey(row[day.column ?? ds.dateColumn], day.timeZone)
  if (groupBy === '@month' || groupBy === '@week') {
    const v = row[ds.dateColumn]
    if (!v) return 'No date'
    // The company's own calendar: an evening record is that evening's day, never the next one.
    const ymd = dayKey(v, clock.timeZone)
    return groupBy === '@month' ? ymd.slice(0, 7) : weekStartOf(ymd, clock.weekStartDay)
  }
  const v = row[groupBy]
  if (v === null || v === undefined || v === '') return '(none)'
  return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)
}

/** Whose job each number is, for reports whose own rows do not say. Extra: when it cannot be read the numbers stand alone. */
async function customersByJobNumber(admin: SupabaseClient, orgId: string, numbers: string[]): Promise<Map<string, string>> {
  try {
    const rows = await selectIn<{ job_number: string; customer: string | null }>(numbers.filter((n) => n !== '(none)'), (chunk) => admin.from('rpt_jobs').select('job_number,customer').eq('org_id', orgId).in('job_number', chunk))
    return new Map(rows.filter((r) => r.customer).map((r) => [r.job_number, r.customer as string]))
  } catch (e) {
    console.error('[reports] customer names for job numbers failed', e)
    return new Map()
  }
}

/** Profit by division counts dollars, not jobs, so it cannot leave a job out: it says how many jobs sold in its dates have no costs yet. */
async function divisionNote(admin: SupabaseClient, ctx: Pick<ReportContext, 'orgId' | 'scopedUserIds'>, start: string | null, end: string | null, missing: { state: string; count: number }[]): Promise<string> {
  const rows = await fetchSupabaseAllPages<Record<string, unknown>>((from, to) => {
    let q = admin.from('rpt_jobs').select(['job_id', 'salesperson_id', ...JOB_PROFIT_SOURCE].join(',')).eq('org_id', ctx.orgId)
    if (start) q = q.gte('sale_date', start.slice(0, 10))
    if (end) q = q.lte('sale_date', end.slice(0, 10))
    return q.order('job_id').range(from, to) as never
  })
  await applyJobProfit(admin, ctx.orgId, rows)
  // The totals here are the whole company's; the job list a team or region viewer opens holds their people's jobs only. The button
  // counts exactly that list, and the sentence says when it is shorter.
  const theirs = ctx.scopedUserIds ? rows.filter((r) => ctx.scopedUserIds!.includes(String(r.salesperson_id))) : rows
  const open = leftOutOfProfit(theirs).filter((m) => m.state === COST_STATE_LABEL.no_costs)
  missing.push(...open)
  const all = leftOutOfProfit(rows).find((m) => m.state === COST_STATE_LABEL.no_costs)?.count ?? 0
  const mine = open[0]?.count ?? 0
  return `${divisionProfitNote(rows)}${mine < all ? ` ${mine === 0 ? 'None' : mine} of them ${mine === 1 ? 'is' : 'are'} in your team’s jobs.` : ''}`
}

/**
 * `opts.bounds` = exact timestamps to use in place of `spec.date` (a caller that knows its own time zone, e.g. the dashboard's
 * "this week"). Left out, nothing changes for any caller: `spec.date` is read through `dateBounds`.
 */
export async function runReport(admin: SupabaseClient, ctx: ReportContext, spec: ReportSpec, opts: { bounds?: { start: string | null; end: string | null }; /** groupBy `@day`: which column (default the dataset's date) and the company's zone for timestamps. Code callers only (the spec parser never accepts `@day`). */ day?: { timeZone: string; column?: string } } = {}): Promise<ReportResult> {
  const ds = DATASETS[spec.dataset]
  checkAccess(ctx, ds, spec)
  if (spec.groupBy === '@day' && !opts.day) throw new Error('A by-day report needs the company time zone')
  if (opts.day?.column && !columnOf(ds, opts.day.column)) throw new Error('Unknown day column')

  const wanted = new Set<string>([ds.idColumn, ds.dateColumn])
  if (opts.day?.column) wanted.add(opts.day.column)
  if (ds.ownerColumn) wanted.add(ds.ownerColumn)
  if (spec.groupBy && !spec.groupBy.startsWith('@')) wanted.add(spec.groupBy)
  if ('column' in spec.metric) wanted.add(spec.metric.column)
  const alsoSum = spec.mode === 'summary' && spec.metric.kind === 'sum' ? [...(spec.alsoSum ?? [])] : []
  for (const k of alsoSum) wanted.add(k)
  const ratios = spec.mode === 'summary' && spec.metric.kind === 'sum' ? (spec.alsoRatio ?? []).flatMap((k) => (ds.ratios ?? []).filter((r) => r.key === k)) : []
  for (const r of ratios) { wanted.add(r.numerator); wanted.add(r.denominator) }
  for (const f of spec.filters) wanted.add(f.column)
  if (spec.mode === 'rows') for (const c of visibleColumns(ctx, ds)) wanted.add(c.key)
  if (spec.sortBy && spec.sortBy !== '@group') wanted.add(spec.sortBy)
  const groupSort = spec.mode === 'summary' && spec.sortBy === '@group' ? ds.groupSortColumn ?? null : null
  if (groupSort) wanted.add(groupSort)
  if (ctx.categoryScope?.limited) wanted.add('category')
  const adjustment = ds.adjustment ?? null
  if (adjustment) { wanted.add(adjustment.column); if (adjustment.flagColumn) wanted.add(adjustment.flagColumn) }
  // A job by its number also says whose it is (chart, table, file).
  const byJob = spec.mode === 'summary' && spec.groupBy === 'job_number'
  if (byJob && columnOf(ds, 'customer')) wanted.add('customer')
  // Computed columns (the Jobs report's costs and profit) are made here from the view's own ones: never selected or filtered in SQL.
  const computed = ds.columns.filter((c) => c.computed).map((c) => c.key)
  const place = new Set<string>(JOB_PLACE_COLUMNS.filter((k) => ds.key === 'jobs' && wanted.has(k)))
  // A builder with lots opens to its developments first: the summary counts them.
  const countDevelopments = spec.mode === 'summary' && spec.groupBy === 'customer' && isBuilderReport(spec)
  if (countDevelopments) place.add('development')
  const profit = computed.some((k) => wanted.has(k) && !(JOB_PLACE_COLUMNS as readonly string[]).includes(k))
  if (profit || place.size) for (const k of computed) wanted.delete(k)
  if (profit) for (const k of JOB_PROFIT_SOURCE) wanted.add(k)
  if (place.size) for (const k of JOB_PLACE_SOURCE) wanted.add(k)
  // "Not cancelled" is applied here too, so money spent on a cancelled job can be named instead of vanishing.
  const notCancelled = (f: ReportSpec['filters'][number]) => profit && f.column === 'status' && f.op === 'neq' && f.value === CANCELLED_JOB_STATUS
  // "Balance due" is settled after the read (a written-off balance is not owed), so a filter on it is applied again afterwards.
  // "More than" can stay in the query (settling only lowers a balance); the other comparisons cannot.
  const owed = ds.key === 'jobs' && wanted.has('balance_due')
  const balanceFilters = owed ? spec.filters.filter((f) => f.column === 'balance_due') : []
  const sqlFilters = spec.filters.filter((f) => !computed.includes(f.column) && !notCancelled(f) && !(balanceFilters.includes(f) && f.op !== 'gt' && f.op !== 'gte'))
  // A column a newer migration adds (`pendingMigration`) may not be in the view yet: on that "missing column" error the page is
  // read again without it, and every row reads it as blank (sums count 0). Filters on it are not dropped (they fail as before).
  let select = Array.from(wanted).join(',')
  const pendingCols = ds.columns.filter((c) => c.pendingMigration && wanted.has(c.key) && !spec.filters.some((f) => f.column === c.key)).map((c) => c.key)

  const clock = { timeZone: ctx.timeZone ?? DEFAULT_TIMEZONE, weekStartDay: ctx.weekStartDay ?? DEFAULT_SCHEDULE_WEEK_START }
  const { start, end } = opts.bounds ?? dateBounds(ds.key, spec.date, clock.timeZone)
  const all: Record<string, unknown>[] = []
  let truncated = false
  const PAGE = 1000
  const readPage = async (from: number): Promise<Record<string, unknown>[]> => {
    for (let attempt = 0; ; attempt++) {
      let q = admin.from(ds.view).select(select).eq('org_id', ctx.orgId)
      if (ctx.scopedUserIds && ds.ownerColumn) q = q.in(ds.ownerColumn, ctx.scopedUserIds)
      if (start) q = q.gte(ds.dateColumn, start)
      if (end) q = q.lte(ds.dateColumn, end)
      for (const f of sqlFilters) {
        const col = columnOf(ds, f.column)!
        // A calendar day typed for a column that holds an instant means that whole company day.
        const dayOf = col.type === 'date' && !isDayColumn(f.column) && /^\d{4}-\d{2}-\d{2}$/.test(String(f.value ?? '')) ? String(f.value) : null
        const edge = dayOf ? instantBounds(dayOf, clock.timeZone) : null
        const v = edge ? (f.op === 'lte' || f.op === 'gt' ? edge.end : edge.start) : f.value ?? ''
        if (edge && f.op === 'eq') { q = q.gte(f.column, edge.start).lte(f.column, edge.end); continue }
        // "is" nothing = the "Not set" group (groupKey above): no value, or blank text.
        if (f.op === 'eq' && v === '') q = col.type === 'text' && !ENUM_COLUMNS.has(`${ds.view}.${f.column}`) ? q.or(`${f.column}.is.null,${f.column}.eq.""`) : q.is(f.column, null)
        else if (f.op === 'eq') q = col.type === 'bool' ? q.eq(f.column, String(v) === 'true') : q.eq(f.column, v)
        else if (f.op === 'neq') q = q.neq(f.column, v)
        else if (f.op === 'gt') q = q.gt(f.column, v)
        else if (f.op === 'gte') q = q.gte(f.column, v)
        else if (f.op === 'lte') q = q.lte(f.column, v)
        else if (f.op === 'contains') q = q.ilike(f.column, `%${String(v).replace(/[%_]/g, '')}%`)
        else if (f.op === 'is_true') q = q.eq(f.column, true)
        else if (f.op === 'is_false') q = q.eq(f.column, false)
      }
      const { data, error } = await q.order(ds.dateColumn, { ascending: false, nullsFirst: false }).order(ds.idColumn).range(from, from + PAGE - 1)
      if (error && attempt === 0 && pendingCols.some((c) => isMissingColumn(error, c))) {
        warnPendingMigration(ds, pendingCols.filter((c) => isMissingColumn(error, c)))
        select = Array.from(wanted).filter((k) => !pendingCols.includes(k)).join(',')
        continue
      }
      if (error) throw new Error(`Report query failed: ${error.message}`)
      return (data ?? []) as unknown as Record<string, unknown>[]
    }
  }
  for (let from = 0; from < MAX_ROWS_SCANNED; from += PAGE) {
    const page = await readPage(from)
    all.push(...page)
    if (page.length < PAGE) break
    if (from + PAGE >= MAX_ROWS_SCANNED) truncated = true
  }

  // A limited person's rows: only their categories (the views carry the category's label; blank = Not set).
  if (ctx.categoryScope?.limited) {
    const scope = ctx.categoryScope
    const labels = ctx.categoryLabels ?? new Set<string>()
    const kept = all.filter((r) => {
      const lab = typeof r.category === 'string' ? r.category.trim() : ''
      return lab === '' ? categoryAllowed(scope, null) : labels.has(lab)
    })
    all.length = 0
    all.push(...kept)
  }

  if (owed) {
    await applyOutstandingBalance(admin, ctx.orgId, all)
    const kept = all.filter((r) => balanceFilters.every((f) => matchesComputed(r, f, ds)))
    all.length = 0
    all.push(...kept)
  }

  // The money given up on jobs closed short: its own cost line, like any other (lib/reporting/job-profit.ts).
  const lost = ds.key === 'division_pnl' ? await divisionNotCollected(admin, ctx.orgId, start, end, (r) => spec.filters.every((f) => matchesComputed(r, f, ds))) : null
  if (lost) all.push(...lost.rows)

  const leftOut: Record<string, unknown>[] = []
  if (place.size) await applyJobPlace(admin, ctx.orgId, all, place)
  if (profit) await applyJobProfit(admin, ctx.orgId, all)
  if (profit || place.size) {
    const kept = all.filter((r) => spec.filters.every((f) => !computed.includes(f.column) || matchesComputed(r, f, ds)))
    all.length = 0
    const live = spec.filters.some(notCancelled)
    for (const r of kept) (live && (r.status === CANCELLED_JOB_STATUS || !r.status) ? leftOut : all).push(r)
  }
  const divisionMissing: { state: string; count: number }[] = []
  const said = profit ? jobProfitNote(all, leftOut) : ds.key === 'division_pnl' ? await divisionNote(admin, ctx, start, end, divisionMissing).catch((e) => {
    console.error('[reports] could not count jobs without costs', e)
    return 'Could not check which jobs have no costs entered yet; if any do, profit here reads high.'
  }) : ''
  const text = `${said}${lost?.note ?? ''}`.trim()
  const missing = profit ? leftOutOfProfit(all) : divisionMissing
  const note = { ...(text ? { note: text } : {}), ...(missing.length ? { missing } : {}) }

  const today = ymdInZone(new Date(), clock.timeZone)
  const future = all.some((r) => !!r[ds.dateColumn] && dayKey(r[ds.dateColumn], clock.timeZone) > today) ? { future: true as const } : {}

  if (spec.mode === 'rows') {
    const cols = visibleColumns(ctx, ds)
    let rows = all
    if (spec.sortBy && spec.sortBy !== '@group') {
      const k = spec.sortBy
      const dir = spec.sortDesc === false ? 1 : -1
      rows = [...all].sort((a, b) => {
        const x = a[k] as number | string | null, y = b[k] as number | string | null
        if (x == null) return 1
        if (y == null) return -1
        return (x < y ? -1 : x > y ? 1 : 0) * dir
      })
    }
    const limit = Math.min(spec.limit ?? MAX_ROWS_RETURNED, MAX_ROWS_RETURNED)
    return {
      columns: cols.map((c) => ({ key: c.key, label: labelIn(spec, ds, c), type: c.type })),
      // `job_id` is no column (never in the file): it opens the job from its row.
      rows: rows.slice(0, limit).map((r) => ({ ...Object.fromEntries(cols.map((c) => [c.key, c.type === 'date' && !isDayColumn(c.key) ? companyTime(r[c.key], clock.timeZone) : (r[c.key] as string | number | boolean | null) ?? null])), ...(ds.key === 'jobs' ? { job_id: String(r.job_id) } : {}) })),
      matched: all.length, scanned: all.length, truncated: truncated || rows.length > limit, summary: null, ...note, ...future,
    }
  }

  // A report that asks for profit also shows what running jobs have made so far, on its own, whenever there are any.
  if (spec.metric.kind === 'sum' && [spec.metric.column, ...alsoSum].includes('profit_before_commission') && ![spec.metric.column, ...alsoSum].includes('profit_so_far') && hasRunning(all)) {
    alsoSum.splice(alsoSum.indexOf('profit_before_commission') + 1, 0, 'profit_so_far')
  }
  // A computed figure nobody knows stays blank (null) in its group, never $0, and is no part of an average.
  const maybeBlank = (col: string) => computed.includes(col)
  const known = (r: Record<string, unknown>, col: string) => !maybeBlank(col) || (r[col] !== null && r[col] !== undefined)
  const groups = new Map<string, { n: number; known: number; sum: number; yes: number; extra: number[]; extraKnown: boolean[]; developments: Set<string>; ratio: number[]; order: string | null; customer: string | null; job: string | null; state: string | null }>()
  // An adjustment row (a signed change order in Sales) adds dollars only: never a count, an average's count or a rate.
  const isAdjustment = (r: Record<string, unknown>) => !!adjustment && r[adjustment.column] === adjustment.value
  const dollarsOnly = spec.metric.kind === 'sum'
  for (const r of all) {
    const adj = isAdjustment(r)
    if (adj && spec.metric.kind === 'rate') continue
    const k = groupKey(r, ds, spec.groupBy, clock, opts.day)
    const g = groups.get(k) ?? { n: 0, known: 0, sum: 0, yes: 0, extra: alsoSum.map(() => 0), extraKnown: alsoSum.map(() => false), developments: new Set<string>(), ratio: ratios.flatMap(() => [0, 0]), order: null, customer: null, job: null, state: null }
    if (!adj) g.n += 1
    if (countDevelopments && typeof r.development === 'string') g.developments.add(r.development)
    if (!adj && 'column' in spec.metric && known(r, spec.metric.column)) g.known += 1
    if (byJob) {
      if (typeof r.customer === 'string') g.customer = r.customer
      if (ds.key === 'jobs') g.job = String(r.job_id)
      if (profit) g.state = String(r.cost_state)
    }
    if (groupSort) { const o = String(r[groupSort] ?? ''); if (g.order === null || o < g.order) g.order = o }
    ratios.forEach((rt, i) => { g.ratio[i * 2] += Number(r[rt.numerator]) || 0; g.ratio[i * 2 + 1] += Number(r[rt.denominator]) || 0 })
    alsoSum.forEach((col, i) => { g.extra[i] += Number(r[col]) || 0; if (known(r, col)) g.extraKnown[i] = true })
    if (spec.metric.kind === 'sum' || spec.metric.kind === 'avg') g.sum += Number(r[spec.metric.column]) || 0
    if (spec.metric.kind === 'rate' && r[spec.metric.column] === true) g.yes += 1
    groups.set(k, g)
  }
  // A group made only of adjustments has nothing to count (e.g. a rep whose only row this month is a change order).
  if (!dollarsOnly) for (const [k, g] of Array.from(groups.entries())) if (g.n === 0) groups.delete(k)
  const metricLabel =
    spec.metric.kind === 'count' ? 'Count'
    : spec.metric.kind === 'rate' ? `% ${columnOf(ds, spec.metric.column)!.label}`
    : spec.metric.kind === 'sum' ? totalLabel(columnOf(ds, spec.metric.column)!.label) : `Average ${columnOf(ds, spec.metric.column)!.label}`
  const metricBlank = 'column' in spec.metric && maybeBlank(spec.metric.column)
  const valueOf = (g: { n: number; known: number; sum: number; yes: number }) =>
    spec.metric.kind === 'count' ? g.n
    : spec.metric.kind === 'sum' ? g.sum
    : spec.metric.kind === 'avg' ? (g.known ? g.sum / g.known : 0)
    : g.n ? (g.yes / g.n) * 100 : 0
  const round = (n: number) => Math.round(n * 100) / 100
  // Biggest first; a group whose figure is not known comes after every known one, by its next figure (profit, then profit so far).
  const byValue = (a: Record<string, string | number | null>, b: Record<string, string | number | null>): number => {
    for (const k of metricBlank ? ['value', ...alsoSum.map((col) => `sum_${col}`)] : ['value']) {
      if (a[k] === null && b[k] === null) continue
      if (a[k] === null) return 1
      if (b[k] === null) return -1
      const d = Number(a[k]) - Number(b[k])
      return spec.sortDesc === false ? d : -d
    }
    return 0
  }
  const isTime = spec.groupBy === '@month' || spec.groupBy === '@week' || spec.groupBy === '@day'
  const orderOf = new Map(Array.from(groups.entries()).map(([k, g]) => [k, g.order ?? k]))
  const names = byJob && !columnOf(ds, 'customer') ? await customersByJobNumber(admin, ctx.orgId, Array.from(groups.keys())) : null
  let rows = Array.from(groups.entries()).map(([group, g]) => ({
    group, value: metricBlank && g.known === 0 ? null : round(valueOf(g)),
    ...(byJob ? { customer: names?.get(group) ?? g.customer } : {}), ...(g.job ? { job_id: g.job } : {}), ...(countDevelopments ? { developments: g.developments.size } : {}), ...(g.state ? { cost_state: g.state } : {}),
    ...Object.fromEntries(alsoSum.map((col, i) => [`sum_${col}`, maybeBlank(col) && !g.extraKnown[i] ? null : round(g.extra[i])])),
    // A ratio is blank (null), never 0, when its denominator totals 0.
    ...Object.fromEntries(ratios.map((rt, i) => [`ratio_${rt.key}`, g.ratio[i * 2 + 1] === 0 ? null : round((g.ratio[i * 2] / g.ratio[i * 2 + 1]) * 100)])),
    rows: g.n,
  })) as Array<Record<string, string | number | null>>
  rows.sort(isTime || spec.sortBy === '@group' ? (a, b) => String(orderOf.get(String(a.group))).localeCompare(String(orderOf.get(String(b.group)))) : (a, b) => byValue(a, b))
  const limit = Math.min(spec.limit ?? MAX_ROWS_RETURNED, MAX_ROWS_RETURNED)
  const groupBy = spec.groupBy && !isTime ? columnOf(ds, spec.groupBy) : undefined
  const groupCol = spec.groupBy && !isTime ? (groupBy ? labelIn(spec, ds, groupBy) : 'Group') : spec.groupBy === '@week' ? 'Week of' : spec.groupBy === '@month' ? 'Month' : spec.groupBy === '@day' ? 'Day' : 'All'
  const total = spec.metric.kind === 'count' ? Array.from(groups.values()).reduce((s, g) => s + g.n, 0)
    : spec.metric.kind === 'sum' ? rows.reduce((s, r) => s + Number(r.value), 0)
    : null
  // Over time the newest periods are the ones to keep; either way a shortened list says so.
  const cut = rows.length > limit
  rows = isTime ? rows.slice(-limit) : rows.slice(0, limit)
  return {
    columns: [
      { key: 'group', label: groupCol, type: 'text' },
      ...(byJob ? [{ key: 'customer', label: isBuilderReport(spec) ? 'Builder' : 'Customer', type: 'text' as const }] : []),
      { key: 'value', label: metricLabel, type: spec.metric.kind === 'rate' ? 'number' : spec.metric.kind === 'count' ? 'number' : (columnOf(ds, (spec.metric as { column: string }).column)?.type ?? 'number') },
      ...alsoSum.map((col) => ({ key: `sum_${col}`, label: totalLabel(columnOf(ds, col)!.label), type: columnOf(ds, col)!.type })),
      ...ratios.map((rt) => ({ key: `ratio_${rt.key}`, label: rt.label, type: 'percent' as const })),
      ...(byJob && profit ? [{ key: 'cost_state', label: 'Cost status', type: 'text' as const }] : []),
      { key: 'rows', label: profit ? 'Jobs' : 'Rows', type: 'number' as const },
    ],
    rows, matched: groups.size, scanned: all.length, truncated: truncated || cut,
    // Nothing known yet = no total, never "$0".
    summary: total === null || (metricBlank && all.length > 0 && !Array.from(groups.values()).some((g) => g.known > 0)) ? null : { label: metricLabel, value: round(total) },
    ...note, ...future,
  }
}

/** CSV with spreadsheet-formula protection (a cell starting = + - @ is prefixed with an apostrophe). */
export function resultToCsv(result: ReportResult): string {
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v)
    // Real numbers (incl. negatives) stay numbers; only text that could be read as a formula is neutralised.
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [result.columns.map((c) => esc(c.label)).join(',')]
  for (const r of result.rows) lines.push(result.columns.map((c) => esc(r[c.key])).join(','))
  if (result.note) lines.push(esc(result.note))
  const cut = cutNote(result)
  if (cut) lines.push(esc(cut))
  return lines.join('\n')
}
