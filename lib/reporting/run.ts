/**
 * The ONE report runner. Every screen, export and scheduled email goes through runReport():
 *   - always filters org_id (views are read with the service client, so this is the org fence)
 *   - always applies the viewer's scope (own / team / region / all) on the dataset's owner column
 *   - hides financial data (money columns, cost, margin, pay) from everyone without reports:financials — in rows, filters,
 *     grouping, sorting and exports
 * Metrics themselves are defined once in the SQL views; this file only filters, groups and totals.
 */
import { NO_CATEGORY, categoryAllowed, recordScopeOf, resolveCategoryScope, type CategoryScope } from '@/lib/category-scope'
import { categoryLabel } from '@/lib/categories'
import { loadOrgCategories } from '@/lib/categories-db'
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canExportReportsFromPermissionNames, getReportScopeFromPermissionNames } from '@/lib/permissions'
import { DATASETS, columnOf, type Dataset, type DatasetColumn } from '@/lib/reporting/catalog'
import { MAX_ROWS_RETURNED, MAX_ROWS_SCANNED, dateBounds, type ReportSpec } from '@/lib/reporting/report-spec'
import { hasFinancials } from '@/lib/financials-access'
import { isMissingColumn } from '@/lib/supabase/errors'
import { ymdInZone } from '@/lib/timezone'
import { reportDatasetHidden, type OrgFeatures } from '@/lib/org-features'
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
  /**
   * A person limited to some work categories (lib/category-scope.ts): only rows of those categories count, and a report with no
   * category column is refused. `categoryLabels` = the allowed categories' labels (the views carry the label). Missing = no limit.
   */
  categoryScope?: CategoryScope
  categoryLabels?: ReadonlySet<string>
  /** Report templates the company's industry profile offers (lib/org-profile.ts); null/missing = every template. */
  starterReports?: readonly string[] | null
  /** The company's Reports overview row and cards (lib/industry-profiles.ts); null/missing = the roofing overview. */
  overview?: { kpis: readonly string[]; tiles: readonly string[] } | null
}

type Viewer = { id: string; org_id: string; role: string; /** Select it: without it an owner whose role is a closer's reads as a closer. */ is_super_admin?: boolean | null; category_limit?: string[] | null; custom_role_id?: string | null; team_id?: string | null; region_id?: string | null }

/** `perms` = the caller's already-resolved permissions (one resolve per page load); left out, they are resolved here. */
export async function buildReportContext(admin: SupabaseClient, profile: Viewer, knownPerms?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>): Promise<ReportContext> {
  const perms = knownPerms ?? (await resolveEffectivePermissionNames(admin, profile.id, profile))
  const ownRecordsOnly = !!recordScopeOf(profile).own
  const scope = ownRecordsOnly ? 'own' : getReportScopeFromPermissionNames(perms)
  let scopedUserIds: string[] | null = null
  if (scope === 'own') scopedUserIds = [profile.id]
  else if (scope === 'team') {
    const { data } = profile.team_id
      ? await admin.from('users').select('id').eq('org_id', profile.org_id).eq('team_id', profile.team_id)
      : { data: [{ id: profile.id }] }
    scopedUserIds = (data ?? []).map((u: { id: string }) => u.id)
  } else if (scope === 'region') {
    if (profile.region_id) {
      const { data: teams } = await admin.from('teams').select('id').eq('org_id', profile.org_id).eq('region_id', profile.region_id)
      const teamIds = (teams ?? []).map((t: { id: string }) => t.id)
      const { data: users } = teamIds.length
        ? await admin.from('users').select('id').eq('org_id', profile.org_id).in('team_id', teamIds)
        : { data: [] as { id: string }[] }
      scopedUserIds = (users ?? []).map((u) => u.id)
    } else scopedUserIds = [profile.id]
  }
  if (scopedUserIds && !scopedUserIds.includes(profile.id)) scopedUserIds.push(profile.id)
  const orgProfile = await loadOrgProfile(admin, profile.org_id)
  const categoryScope = await resolveCategoryScope(admin, profile)
  let categoryLabels: Set<string> | undefined
  if (categoryScope.limited) {
    const list = await loadOrgCategories(admin, profile.org_id)
    categoryLabels = new Set(Array.from(categoryScope.allowed).filter((s) => s !== NO_CATEGORY).flatMap((s) => [categoryLabel(s, list), s]))
  }
  return {
    ...(categoryScope.limited ? { categoryScope, categoryLabels } : {}),
    ...(ownRecordsOnly ? { ownRecordsOnly } : {}),
    orgId: profile.org_id,
    userId: profile.id,
    scope,
    finance: hasFinancials(perms),
    canExport: canExportReportsFromPermissionNames(perms),
    scopedUserIds,
    features: orgProfile.features,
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

export function checkAccess(ctx: ReportContext, ds: Dataset, spec: ReportSpec): void {
  if (ds.viewPending) throw new ReportAccessError('That report is not available yet.')
  if (!datasetOffered(ctx, ds.key)) throw new ReportAccessError('That report is for a feature your company has turned off.')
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
  if (ctx.categoryScope?.limited && !columnOf(ds, 'category')) throw new ReportAccessError('That report cannot be split by work category yet, so it is hidden while your account is limited to some categories.')
  if (used.some((k) => needsFinancials(ctx, columnOf(ds, k)))) {
    throw new ReportAccessError('That report uses cost, margin or pay figures, which your role cannot see.')
  }
}

/** View columns that are database enums: they can be empty (null) but never '', and comparing one with '' is a database error. */
const ENUM_COLUMNS = new Set(['rpt_invoices.status', 'rpt_job_costs.source', 'rpt_leads.status', 'rpt_opportunities.status', 'rpt_sales.payment_method'])

/** Columns the viewer may see in row listings. */
export function visibleColumns(ctx: ReportContext, ds: Dataset): DatasetColumn[] {
  return ds.columns.filter((c) => !needsFinancials(ctx, c))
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

function startOfWeek(iso: string): string {
  const d = new Date(iso)
  const day = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - day)
  return d.toISOString().slice(0, 10)
}

/** `@day` grouping (callers that pass `opts.day` only): a day-dated column as it is, a timestamp as the company's calendar day. */
function dayKey(v: unknown, timeZone: string): string {
  if (!v) return 'No date'
  const s = String(v)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ymdInZone(new Date(s), timeZone)
}

function groupKey(row: Record<string, unknown>, ds: Dataset, groupBy: string | null | undefined, day?: { timeZone: string; column?: string }): string {
  if (!groupBy) return 'Total'
  if (groupBy === '@day' && day) return dayKey(row[day.column ?? ds.dateColumn], day.timeZone)
  if (groupBy === '@month' || groupBy === '@week') {
    const v = row[ds.dateColumn]
    if (!v) return 'No date'
    return groupBy === '@month' ? String(v).slice(0, 7) : startOfWeek(String(v))
  }
  const v = row[groupBy]
  if (v === null || v === undefined || v === '') return '(none)'
  return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)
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
  const alsoSum = spec.mode === 'summary' && spec.metric.kind === 'sum' ? spec.alsoSum ?? [] : []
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
  // A column a newer migration adds (`pendingMigration`) may not be in the view yet: on that "missing column" error the page is
  // read again without it, and every row reads it as blank (sums count 0). Filters on it are not dropped (they fail as before).
  let select = Array.from(wanted).join(',')
  const pendingCols = ds.columns.filter((c) => c.pendingMigration && wanted.has(c.key) && !spec.filters.some((f) => f.column === c.key)).map((c) => c.key)

  const { start, end } = opts.bounds ?? dateBounds(spec.date)
  const all: Record<string, unknown>[] = []
  let truncated = false
  const PAGE = 1000
  const readPage = async (from: number): Promise<Record<string, unknown>[]> => {
    for (let attempt = 0; ; attempt++) {
      let q = admin.from(ds.view).select(select).eq('org_id', ctx.orgId)
      if (ctx.scopedUserIds && ds.ownerColumn) q = q.in(ds.ownerColumn, ctx.scopedUserIds)
      if (start) q = q.gte(ds.dateColumn, start)
      if (end) q = q.lte(ds.dateColumn, end)
      for (const f of spec.filters) {
        const col = columnOf(ds, f.column)!
        const v = f.value ?? ''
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

  const today = ymdInZone(new Date(), 'UTC')
  const future = all.some((r) => String(r[ds.dateColumn] ?? '').slice(0, 10) > today) ? { future: true as const } : {}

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
      columns: cols.map((c) => ({ key: c.key, label: c.label, type: c.type })),
      rows: rows.slice(0, limit).map((r) => Object.fromEntries(cols.map((c) => [c.key, (r[c.key] as string | number | boolean | null) ?? null]))),
      matched: all.length, scanned: all.length, truncated: truncated || rows.length > limit, summary: null, ...future,
    }
  }

  const groups = new Map<string, { n: number; sum: number; yes: number; extra: number[]; ratio: number[]; order: string | null }>()
  // An adjustment row (a signed change order in Sales) adds dollars only: never a count, an average's count or a rate.
  const isAdjustment = (r: Record<string, unknown>) => !!adjustment && r[adjustment.column] === adjustment.value
  const dollarsOnly = spec.metric.kind === 'sum'
  for (const r of all) {
    const adj = isAdjustment(r)
    if (adj && spec.metric.kind === 'rate') continue
    const k = groupKey(r, ds, spec.groupBy, opts.day)
    const g = groups.get(k) ?? { n: 0, sum: 0, yes: 0, extra: alsoSum.map(() => 0), ratio: ratios.flatMap(() => [0, 0]), order: null }
    if (!adj) g.n += 1
    if (groupSort) { const o = String(r[groupSort] ?? ''); if (g.order === null || o < g.order) g.order = o }
    ratios.forEach((rt, i) => { g.ratio[i * 2] += Number(r[rt.numerator]) || 0; g.ratio[i * 2 + 1] += Number(r[rt.denominator]) || 0 })
    alsoSum.forEach((col, i) => { g.extra[i] += Number(r[col]) || 0 })
    if (spec.metric.kind === 'sum' || spec.metric.kind === 'avg') g.sum += Number(r[spec.metric.column]) || 0
    if (spec.metric.kind === 'rate' && r[spec.metric.column] === true) g.yes += 1
    groups.set(k, g)
  }
  // A group made only of adjustments has nothing to count (e.g. a rep whose only row this month is a change order).
  if (!dollarsOnly) for (const [k, g] of Array.from(groups.entries())) if (g.n === 0) groups.delete(k)
  const metricLabel =
    spec.metric.kind === 'count' ? 'Count'
    : spec.metric.kind === 'rate' ? `% ${columnOf(ds, spec.metric.column)!.label}`
    : `${spec.metric.kind === 'sum' ? 'Total' : 'Average'} ${columnOf(ds, spec.metric.column)!.label}`
  const valueOf = (g: { n: number; sum: number; yes: number }) =>
    spec.metric.kind === 'count' ? g.n
    : spec.metric.kind === 'sum' ? g.sum
    : spec.metric.kind === 'avg' ? (g.n ? g.sum / g.n : 0)
    : g.n ? (g.yes / g.n) * 100 : 0
  const round = (n: number) => Math.round(n * 100) / 100
  const isTime = spec.groupBy === '@month' || spec.groupBy === '@week' || spec.groupBy === '@day'
  const orderOf = new Map(Array.from(groups.entries()).map(([k, g]) => [k, g.order ?? k]))
  let rows = Array.from(groups.entries()).map(([group, g]) => ({
    group, value: round(valueOf(g)),
    ...Object.fromEntries(alsoSum.map((col, i) => [`sum_${col}`, round(g.extra[i])])),
    // A ratio is blank (null), never 0, when its denominator totals 0.
    ...Object.fromEntries(ratios.map((rt, i) => [`ratio_${rt.key}`, g.ratio[i * 2 + 1] === 0 ? null : round((g.ratio[i * 2] / g.ratio[i * 2 + 1]) * 100)])),
    rows: g.n,
  })) as Array<Record<string, string | number | null>>
  rows.sort(isTime || spec.sortBy === '@group' ? (a, b) => String(orderOf.get(String(a.group))).localeCompare(String(orderOf.get(String(b.group)))) : (a, b) => (spec.sortDesc === false ? Number(a.value) - Number(b.value) : Number(b.value) - Number(a.value)))
  const limit = Math.min(spec.limit ?? MAX_ROWS_RETURNED, MAX_ROWS_RETURNED)
  const groupCol = spec.groupBy && !isTime ? columnOf(ds, spec.groupBy)?.label ?? 'Group' : spec.groupBy === '@week' ? 'Week of' : spec.groupBy === '@month' ? 'Month' : spec.groupBy === '@day' ? 'Day' : 'All'
  const total = spec.metric.kind === 'count' ? Array.from(groups.values()).reduce((s, g) => s + g.n, 0)
    : spec.metric.kind === 'sum' ? rows.reduce((s, r) => s + Number(r.value), 0)
    : null
  // Over time the newest periods are the ones to keep; either way a shortened list says so.
  const cut = rows.length > limit
  rows = isTime ? rows.slice(-limit) : rows.slice(0, limit)
  return {
    columns: [
      { key: 'group', label: groupCol, type: 'text' },
      { key: 'value', label: metricLabel, type: spec.metric.kind === 'rate' ? 'number' : spec.metric.kind === 'count' ? 'number' : (columnOf(ds, (spec.metric as { column: string }).column)?.type ?? 'number') },
      ...alsoSum.map((col) => ({ key: `sum_${col}`, label: `Total ${columnOf(ds, col)!.label}`, type: columnOf(ds, col)!.type })),
      ...ratios.map((rt) => ({ key: `ratio_${rt.key}`, label: rt.label, type: 'percent' as const })),
      { key: 'rows', label: 'Rows', type: 'number' as const },
    ],
    rows, matched: groups.size, scanned: all.length, truncated: truncated || cut,
    summary: total === null ? null : { label: metricLabel, value: round(total) },
    ...future,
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
  const cut = cutNote(result)
  if (cut) lines.push(esc(cut))
  return lines.join('\n')
}
