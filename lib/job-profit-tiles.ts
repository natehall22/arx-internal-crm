import type { StatTile } from '@/components/ui/stat-tiles'
import { COST_STATE_LABEL, type JobCostState } from '@/lib/job-cost-state'
import { applyTableFilters, type TableFilter, type TableView } from '@/components/ui/data-table'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'
import type { TickerMonthDays } from '@/lib/ticker-windows'
import { holdsPhone, phoneQuery } from '@/lib/phone-search'
import type { ExportSheet, ExportValue } from '@/lib/xlsx-export'

/**
 * Job profit tracker: the row, the filters, the totals and the ticker, in ONE place (client-safe, pure).
 * The page loads every job once (lib/job-cost-ledger + payroll commission, as before); the tiles and the list are the SAME rows through
 * the SAME filters, and the previous period is those rows again in the earlier window, so no number has a second definition.
 */

/** One tracker line, already computed on the server (money math stays there). */
export type ProfitRow = {
  id: string
  jobNumber: string
  customerName: string
  address: string | null
  saleDate: string | null
  saleAmount: number
  /** Billed by the hour: saleAmount is what has been invoiced so far, not a contract. */
  billedSoFar?: boolean
  financeCost: number
  /** The stored commission base (signed contract + change orders, sales tax out; the dealer fee is never deducted). */
  commissionBase: number
  materials: number
  labor: number
  misc: number
  totalExpenses: number
  /** What payroll paid or computes for this job (lib/job-commission-actual.ts); null = not priced yet. */
  commission: number | null
  commissionNote: string | null
  /** Paid outside the CRM with no amount recorded (lib/job-commission-actual.ts source 'unrecorded'): no commission figure, but not a payroll gap. */
  commissionUnrecorded?: boolean
  /** Whether the costs are known and the work finished (lib/job-cost-state.ts); missing on older callers. */
  costState?: JobCostState
  /** Money given up on a job an owner closed short, dollars (lib/job-collection.ts notCollectedCents): already off grossProfit, never off saleAmount. */
  notCollected?: number
  /** Closed short with no payments recorded: what was lost is unknown, so nothing is off grossProfit. */
  noPayments?: boolean
  grossProfit: number | null
  grossPercent: number | null
  /** The same profit with no commission taken off: what Reports ("Profit by job": Profit + Profit so far) says for this job. */
  profitBeforeCommission?: number | null
  notes: string | null
  status: string
  unreviewed: boolean
  /** What the Status column shows: the job's stage (lib/ops-groups.ts) and, beside it, what has been paid. `status` still filters and sorts. */
  stage?: string
  payment?: string | null
  /** The job's own status (production_jobs.status); blank on older callers. */
  jobStatus?: string
  /** The lead came from the call center. */
  callCenter?: boolean
}

export const CANCELLED = 'cancelled'
const YMD = /^\d{4}-\d{2}-\d{2}$/
export const isYmd = (v: unknown): v is string => typeof v === 'string' && YMD.test(v) && !Number.isNaN(Date.parse(v))

export const marginBand = (r: ProfitRow) => (r.grossPercent == null ? 'none' : r.grossPercent >= 35 ? 'high' : r.grossPercent >= 20 ? 'ok' : 'low')

/** The old top bar's Status choices; "all" (blank) = every job but cancelled ones, as before. */
export const JOB_STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'sold', label: 'Sold' },
  { value: 'materials', label: 'Materials' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'complete', label: 'Complete' },
  { value: 'collected', label: 'Collected' },
  { value: 'on_hold', label: 'On hold' },
  { value: CANCELLED, label: 'Cancelled' },
]
const CLOSED = ['complete', 'collected']
export function jobStatusMatches(jobStatus: string | undefined, value: string): boolean {
  const s = jobStatus ?? ''
  if (value === 'closed') return CLOSED.includes(s)
  if (value === 'open') return s !== CANCELLED && !CLOSED.includes(s)
  return s === value
}

const TRACKER_LABELS: Record<string, string> = { 'Reconciled & Closed': 'Paid in full', 'Deposit Received': 'Partially paid' }

/** Every filter on the page, in ONE bar. Keys `status`, `margin`, `recon`, `costs` are the saved-view keys that already exist. */
export const PROFIT_FILTERS: TableFilter<ProfitRow>[] = ([
  { key: 'from', label: 'From', type: 'date', options: [], match: (r, v) => !!r.saleDate && r.saleDate >= v },
  { key: 'to', label: 'To', type: 'date', options: [], match: (r, v) => !!r.saleDate && r.saleDate <= v },
  { key: 'jstatus', label: 'Job status', allLabel: 'Job status: all (not cancelled)', options: JOB_STATUS_OPTIONS, match: (r, v) => jobStatusMatches(r.jobStatus, v), whenAll: (r) => r.jobStatus !== CANCELLED },
  { key: 'source', label: 'Source', allLabel: 'Source: all', options: [{ value: 'call_center', label: 'Call Center' }], match: (r) => r.callCenter === true },
  // The VALUES are the stored tracker words (saved views and links keep working); the labels are the payment words the rows show.
  { key: 'status', label: 'Tracker status', options: ['Reconciled & Closed', 'Deposit Received', 'Sold', 'Materials', 'Scheduled', 'In Progress', 'Complete', 'Collected', 'On Hold'].map((v) => ({ value: v, label: TRACKER_LABELS[v] ?? v })), accessor: (r) => r.status },
  { key: 'margin', label: 'Margin after commission', options: [{ value: 'low', label: 'Under 20%' }, { value: 'ok', label: '20–35%' }, { value: 'high', label: '35% and up' }], accessor: marginBand },
  { key: 'recon', label: 'Payment', options: [{ value: 'open', label: 'Not paid in full' }, { value: 'done', label: 'Paid in full' }], accessor: (r) => (r.status === 'Reconciled & Closed' ? 'done' : 'open') },
  { key: 'costs', label: 'Cost lines', options: [{ value: 'unreviewed', label: 'Has unreviewed lines' }, { value: 'none', label: 'Costs not entered' }, { value: 'noprice', label: 'No price yet' }], match: (r, v) => (v === 'noprice' ? r.costState === 'no_price' : v === 'none' ? r.costState === 'no_costs' : r.costState !== 'no_costs' && r.unreviewed) },
  // "unpriced" = exactly the jobs the totals count as having no commission figure (computeProfitTotals `unpriced`).
  { key: 'priced', label: 'Commission', options: [{ value: 'unpriced', label: 'No commission recorded' }, { value: 'priced', label: 'Commission recorded' }], accessor: (r) => (r.commission != null ? 'priced' : r.commissionUnrecorded || r.jobStatus !== CANCELLED ? 'unpriced' : '') },
] as TableFilter<ProfitRow>[]).map((f) => (f.type === 'date' ? f : { ...f, more: true }))
export const PROFIT_FILTER_KEYS = PROFIT_FILTERS.map((f) => f.key)
const DATE_KEYS = ['from', 'to']

const NEWEST = [{ id: 'job', desc: true }]
export const PROFIT_SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:low', name: 'Low margin (under 20%)', state: { sorting: [{ id: 'grossPercent', desc: false }], search: '', filters: { margin: 'low' } } },
  { id: 'sys:unreviewed', name: 'Unreviewed cost lines', state: { sorting: NEWEST, search: '', filters: { costs: 'unreviewed' } } },
  { id: 'sys:open', name: 'Not paid in full', state: { sorting: NEWEST, search: '', filters: { recon: 'open' } } },
]

/** The Status column's words as one string (sorted and searched): the tracker word first, then the stage and payment the cell shows. */
export const profitStatusText = (r: ProfitRow): string => [r.status, r.stage, r.payment].filter(Boolean).join(' ')

/** The words the list's search box looks in (the table's searchable columns): ONE definition for the list and the previous period. */
export function profitRowSearchText(r: ProfitRow): string[] {
  return [r.jobNumber, r.customerName, r.address ?? '', r.notes ?? '', profitStatusText(r)]
}
export function profitRowMatchesSearch(r: ProfitRow, search: string): boolean {
  if (!search) return true
  // The table's own rule (components/ui/data-table.tsx), phone numbers included, so the totals can never leave out a listed row.
  const needle = search.toLowerCase()
  return profitRowSearchText(r).some((t) => t.toLowerCase().includes(needle) || holdsPhone(t, phoneQuery(search)))
}

/** The rows the list shows for a bar state: the table's own filter rule + the search box. `skip` leaves filters out (the dates, for the previous period). */
export function visibleProfitRows(all: ProfitRow[], chosen: Record<string, string>, search: string, skip: string[] = []): ProfitRow[] {
  const filters = skip.length ? PROFIT_FILTERS.filter((f) => !skip.includes(f.key)) : PROFIT_FILTERS
  return applyTableFilters(all, filters, chosen).filter((r) => profitRowMatchesSearch(r, search))
}

export type ProfitTotals = { count: number; contract: number; finance: number; expenses: number; commission: number; gross: number; grossBase: number; unpriced: number; /** Of `unpriced`: paid outside the CRM, amount not recorded. */ unrecorded: number; margin: number | null; /** No costs entered yet: left out of gross profit and margin. */ noCosts: number; noCostsSold: number; /** Costs, but nothing sold or billed yet: left out too. */ noPrice: number; /** Of `gross`: from jobs still running. */ soFar: number; /** Already off `gross`: money given up on jobs closed short. */ notCollected: number; /** Profit before commission: every job with a profit, priced by payroll or not (what Reports adds up). */ before: number; /** How many jobs are in `before`. */ beforeJobs: number; /** Of those, left out of `gross` for want of a commission figure. */ beforeOnly: number; /** Of `commission`: on jobs with no profit after commission, so it is not between the two profits. */ commissionNoProfit: number; commissionNoProfitJobs: number }

/** The ONE sum behind a tile row. Gross profit and margin count only jobs payroll could price (a null gross is left out, never a $0). A cancelled job with nothing paid is left out of `unpriced`. */
export function computeProfitTotals(rows: readonly ProfitRow[]): ProfitTotals {
  const t = { count: rows.length, contract: 0, finance: 0, expenses: 0, commission: 0, gross: 0, grossBase: 0, unpriced: 0, unrecorded: 0, margin: null as number | null, noCosts: 0, noCostsSold: 0, noPrice: 0, soFar: 0, notCollected: 0, before: 0, beforeJobs: 0, beforeOnly: 0, commissionNoProfit: 0, commissionNoProfitJobs: 0 }
  for (const r of rows) {
    t.contract += r.saleAmount
    t.finance += r.financeCost
    t.expenses += r.totalExpenses
    if (r.commission != null) {
      t.commission += r.commission
      if (r.grossProfit == null && r.commission !== 0) { t.commissionNoProfit += r.commission; t.commissionNoProfitJobs += 1 }
    }
    else if (r.commissionUnrecorded) { t.unpriced += 1; t.unrecorded += 1 } // paid outside the CRM: no figure until the payments are recorded
    else if (r.jobStatus !== CANCELLED) t.unpriced += 1 // a cancelled job is never priced (no payout): not a gap
    if (r.costState === 'no_costs') { t.noCosts += 1; t.noCostsSold += r.saleAmount }
    if (r.costState === 'no_price') t.noPrice += 1
    if (r.profitBeforeCommission != null) {
      t.before += r.profitBeforeCommission
      t.beforeJobs += 1
      if (r.grossProfit == null) t.beforeOnly += 1
    }
    if (r.grossProfit != null) {
      if (r.costState === 'running') t.soFar += r.grossProfit
      t.gross += r.grossProfit
      t.notCollected += r.notCollected ?? 0
      t.grossBase += r.saleAmount
    }
  }
  t.margin = t.grossBase > 0 ? (t.gross / t.grossBase) * 100 : null
  return t
}

export type CompareWindow = { start: string; end: string }
export type ProfitCompare = { cur: CompareWindow; prev: CompareWindow; vs: string; /** No dates chosen: the change line's period (this month so far) is not the list. */ monthOnly: boolean }

/**
 * The period a ticker compares: the From/To window against the window right before it of the SAME length; with no dates, this month so
 * far against the same days of last month. null = no honest comparison (only a To date, or the dates are backwards).
 */
export function profitCompare(chosen: Record<string, string>, month: TickerMonthDays): ProfitCompare | null {
  const from = isYmd(chosen.from) ? chosen.from : ''
  const to = isYmd(chosen.to) ? chosen.to : ''
  if (!from && !to) {
    return { cur: { start: month.monthStart, end: month.today }, prev: { start: month.prevStart, end: month.prevEnd }, vs: 'this month vs same days last month', monthOnly: true }
  }
  if (!from) return null
  const end = to || month.today
  const days = daysBetweenYmd(from, end) + 1
  if (days < 1) return null
  return {
    cur: { start: from, end },
    prev: { start: addDaysYmd(from, -days), end: addDaysYmd(from, -1) },
    vs: days === 1 ? 'vs the day before' : `vs the ${days} days before`,
    monthOnly: false,
  }
}

const inDays = (r: ProfitRow, w: CompareWindow) => !!r.saleDate && r.saleDate >= w.start && r.saleDate <= w.end

/** `listed` = the list as shown; `period` = the rows inside the compared window (differs from `listed` only when no dates are chosen). */
export type ProfitTicker = { listed: ProfitTotals; period: ProfitTotals; previous: ProfitTotals | null; vs: string | null; monthOnly: boolean; /** Payroll could not price jobs: no money change line is honest. */ commissionError: boolean }

/**
 * Totals for the list as shown, and for the window before it. Both come from the same rows and the same bar state minus the dates
 * (which ARE the window). `oldestLoaded` is set only when the loader hit its cap: a previous window that starts before it is not fully
 * loaded, so no change is shown (never a wrong one).
 */
export function profitTicker(all: ProfitRow[], chosen: Record<string, string>, search: string, month: TickerMonthDays, oldestLoaded: string | null, commissionError = false): ProfitTicker {
  const listed = computeProfitTotals(visibleProfitRows(all, chosen, search))
  const win = profitCompare(chosen, month)
  if (!win || (oldestLoaded && win.prev.start < oldestLoaded)) return { listed, period: listed, previous: null, vs: null, monthOnly: false, commissionError }
  const base = visibleProfitRows(all, chosen, search, DATE_KEYS)
  return { listed, period: computeProfitTotals(base.filter((r) => inDays(r, win.cur))), previous: computeProfitTotals(base.filter((r) => inDays(r, win.prev))), vs: win.vs, monthOnly: win.monthOnly, commissionError }
}

/** The one sentence for the commission total: what of it sits on jobs with no profit, so the two profits can be subtracted. */
export function commissionWords(t: ProfitTotals): string {
  const total = `Commission ${usd(t.commission).replace(/\.00$/, '')}`
  const n = t.commissionNoProfitJobs
  return n === 0 ? total : `${total} (${usd(t.commissionNoProfit)} of it on ${n} ${n === 1 ? 'job' : 'jobs'} with no profit yet)`
}

/** Where a job's commission figure stands, in words. */
export const commissionStatusText = (r: ProfitRow): string =>
  r.commission != null ? r.commissionNote ?? '' : r.commissionUnrecorded ? 'paid outside, amount not recorded' : r.jobStatus === CANCELLED ? '' : 'not recorded'

/** The words that qualify a job's profit on screen: a file must carry them with the number. */
export const profitQualifiers = (r: ProfitRow): string =>
  [
    r.costState === 'no_costs' || r.costState === 'no_price' ? COST_STATE_LABEL[r.costState] : '',
    r.costState === 'running' && r.grossProfit != null ? 'so far' : '',
    r.billedSoFar ? 'billed so far' : '',
    r.unreviewed ? 'unreviewed' : '',
    r.noPayments ? 'no payments recorded' : '',
  ].filter(Boolean).join(', ')

/** The export's columns. Blank (null) = not known, never 0. */
export const PROFIT_EXPORT_COLUMNS = [
  { key: 'customer', label: 'Customer', type: 'text' }, { key: 'jobNumber', label: 'Job number', type: 'text' }, { key: 'address', label: 'Address', type: 'text' },
  { key: 'saleDate', label: 'Sale date', type: 'date' }, { key: 'contract', label: 'Contract', type: 'money' }, { key: 'materials', label: 'Materials', type: 'money' }, { key: 'labor', label: 'Labor', type: 'money' }, { key: 'misc', label: 'Misc', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' },
  { key: 'commission', label: 'Commission', type: 'money' }, { key: 'commissionStatus', label: 'Commission status', type: 'text' }, { key: 'commissionBase', label: 'Commission base', type: 'money' }, { key: 'financeCost', label: 'Finance costs', type: 'money' }, { key: 'notCollected', label: 'Not collected', type: 'money' },
  { key: 'profitBefore', label: 'Profit before commission', type: 'money' }, { key: 'profitAfter', label: 'Profit after commission', type: 'money' },
  { key: 'margin', label: 'Margin after commission %', type: 'percent' }, { key: 'profitStatus', label: 'Profit status', type: 'text' }, { key: 'status', label: 'Status', type: 'text' }, { key: 'payment', label: 'Payment', type: 'text' }, { key: 'notes', label: 'Notes', type: 'text' },
] as const
type ProfitExportKey = (typeof PROFIT_EXPORT_COLUMNS)[number]['key']

/**
 * The one export (Excel and CSV, components/ui/export-menu.tsx). `listed` = the rows on screen, filtered and sorted; the totals row is
 * the summary's own sum of those rows.
 */
export function profitExportSheet(listed: readonly ProfitRow[], about: { file: string; company?: string | null; dates: string; filters: string[]; notes?: Array<string | null> }): ExportSheet {
  const t = computeProfitTotals(listed)
  const rows = listed.map((r): Record<ProfitExportKey, ExportValue> => ({
    customer: r.customerName, jobNumber: r.jobNumber, address: r.address ?? '', saleDate: r.saleDate, contract: r.saleAmount, expenses: r.totalExpenses,
    materials: r.materials, labor: r.labor, misc: r.misc, commissionStatus: commissionStatusText(r), commissionBase: r.commissionBase, profitStatus: profitQualifiers(r), notes: r.notes ?? '',
    commission: r.commission, financeCost: r.financeCost, notCollected: r.notCollected ?? 0, profitBefore: r.profitBeforeCommission ?? null, profitAfter: r.grossProfit,
    margin: r.grossPercent == null ? null : Math.round(r.grossPercent * 10) / 10, status: r.stage ?? r.status, payment: r.payment ?? null,
  }))
  const cents = (n: number) => Math.round(n * 100) / 100
  const totals: Partial<Record<ProfitExportKey, ExportValue>> = {
    materials: cents(listed.reduce((n, r) => n + r.materials, 0)), labor: cents(listed.reduce((n, r) => n + r.labor, 0)), misc: cents(listed.reduce((n, r) => n + r.misc, 0)),
    commissionBase: cents(listed.reduce((n, r) => n + r.commissionBase, 0)),
    customer: `Total: ${t.count} ${t.count === 1 ? 'job' : 'jobs'}`, contract: cents(t.contract), expenses: cents(t.expenses), commission: cents(t.commission), financeCost: cents(t.finance),
    notCollected: cents(t.notCollected), profitBefore: t.beforeJobs ? cents(t.before) : null, profitAfter: t.grossBase ? cents(t.gross) : null, margin: t.margin == null ? null : Math.round(t.margin * 10) / 10,
  }
  // The Not collected total is the summary's (what came off profit after commission): say so when a listed job's amount is outside it.
  const outside = cents(listed.reduce((n, r) => n + (r.notCollected ?? 0), 0) - t.notCollected)
  return {
    file: about.file,
    title: 'Job Profit Tracker',
    company: about.company,
    dates: about.dates,
    filters: about.filters,
    columns: PROFIT_EXPORT_COLUMNS.map((c) => ({ label: c.label, type: c.type })),
    rows: rows.map((r) => PROFIT_EXPORT_COLUMNS.map((c) => r[c.key])),
    totals: PROFIT_EXPORT_COLUMNS.map((c) => totals[c.key] ?? null),
    notes: [t.commissionNoProfitJobs ? `${commissionWords(t)}.` : null, ...(about.notes ?? []), outside ? `The Not collected total leaves out ${usd(outside)} on jobs with no profit after commission.` : null],
  }
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })

/** Hrefs carry the whole bar (dates, job status, source, search and the other filters), so a tap lands on the same jobs, narrowed. */
const HREF_PARAM: Record<string, string> = { from: 'from', to: 'to', jstatus: 'status', source: 'source', status: 'tracker', recon: 'recon', costs: 'costs', margin: 'margin', priced: 'priced' }
export function profitHref(base: string, chosen: Record<string, string>, extra: Record<string, string>, search = ''): string {
  const p = new URLSearchParams()
  for (const [k, param] of Object.entries(HREF_PARAM)) if (chosen[k]) p.set(param, chosen[k])
  if (search.trim()) p.set('q', search.trim())
  for (const [k, v] of Object.entries(extra)) p.set(k, v)
  const q = p.toString()
  return q ? `${base}?${q}` : base
}

/** A tile, plus what "this month so far" is for it (only with no dates chosen): the summary draws that on its own line. */
export type ProfitTile = StatTile & { month?: string }

export function profitTiles(pair: ProfitTicker, chosen: Record<string, string>, search = '', base = '/admin/job-profit-tracker'): ProfitTile[] {
  const cc = chosen.source === 'call_center'
  const { listed, period, previous, vs, monthOnly } = pair
  const cmp = (cur: number, prev: number | undefined, lowerIsBetter = false) => (vs && previous ? { current: cur, previous: prev, vs, lowerIsBetter } : undefined)
  // Profit, margin and commission move with how many jobs payroll could price: no change line unless both windows are fully priced.
  const priced = !pair.commissionError && !!previous && period.unpriced === 0 && previous.unpriced === 0
  const cmpMoney = (cur: number, prev: number | undefined, lowerIsBetter = false) => (priced ? cmp(cur, prev, lowerIsBetter) : undefined)
  // Gross profit and margin also move with how many jobs have costs: same rule.
  const costed = priced && period.noCosts + period.noPrice === 0 && previous!.noCosts + previous!.noPrice === 0
  const left = listed.noCosts + listed.noPrice
  const pts = costed && vs && period.margin != null && previous!.margin != null ? period.margin - previous!.margin : null
  const trend = pts == null || Math.abs(pts) < 0.05 ? undefined : { dir: pts > 0 ? ('up' as const) : ('down' as const), text: `${Math.abs(pts).toFixed(1)} pts ${vs}` }
  // With no dates the arrow is about THIS MONTH, not the big number: say what this month is, beside it.
  const own = (shown: boolean, text: string) => (monthOnly && vs && previous && shown ? `This month so far: ${text}` : undefined)
  const join = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(' · ') || undefined
  const href = (extra: Record<string, string>) => profitHref(base, chosen, extra, search)
  const tile = (shown: boolean, text: string, hints: Array<string | undefined>) => ({ month: monthOnly && vs && previous && shown ? text : undefined, hint: join(...hints, own(shown, text)) })
  // Before commission needs no commission figure: it only needs both windows to have their costs and prices.
  const costedBefore = !!previous && period.noCosts + period.noPrice === 0 && previous.noCosts + previous.noPrice === 0
  return [
    { key: 'contract', label: cc ? 'Call Center Contract' : 'Contract', value: usd(listed.contract), ...tile(true, usd(period.contract), [`${listed.count} ${listed.count === 1 ? 'job' : 'jobs'} listed`]), compare: cmp(period.contract, previous?.contract) },
    { key: 'finance', label: 'Finance costs', value: usd(listed.finance), ...tile(true, usd(period.finance), []), compare: cmp(period.finance, previous?.finance, true) },
    { key: 'expenses', label: 'Expenses', value: usd(listed.expenses), ...tile(true, usd(period.expenses), []), compare: cmp(period.expenses, previous?.expenses, true) },
    { key: 'before', label: 'Profit before commission', value: listed.beforeJobs === 0 && left > 0 ? null : usd(listed.before), ...tile(costedBefore, usd(period.before), []), compare: costedBefore ? cmp(period.before, previous?.before) : undefined },
    { key: 'gross', label: cc ? 'Call Center profit after commission' : 'Profit after commission', value: listed.grossBase === 0 && (left > 0 || listed.unpriced > 0) ? null : usd(listed.gross), ...tile(costed, usd(period.gross), [listed.notCollected > 0 ? `${usd(listed.notCollected)} not collected, taken off` : undefined, listed.soFar !== 0 ? `${usd(listed.soFar)} of it so far, not final` : undefined, listed.noCosts > 0 ? `${listed.noCosts} without costs yet left out` : undefined]), compare: costed ? cmpMoney(period.gross, previous?.gross) : undefined },
    { key: 'margin', label: 'Margin after commission', value: listed.margin == null ? '—' : `${listed.margin.toFixed(1)}%`, ...tile(costed && period.margin != null, period.margin == null ? '' : `${period.margin.toFixed(1)}%`, [listed.unpriced > 0 ? 'priced jobs only' : undefined]), trend, tone: listed.margin != null && listed.margin < 0 ? 'bad' : listed.margin != null && listed.margin < 20 ? 'warn' : undefined, href: href({ margin: 'low' }) },
    { key: 'commission', label: 'Commission', value: usd(listed.commission), ...tile(priced, usd(period.commission), [listed.unpriced > 0 ? `${listed.unpriced} with no commission recorded` : undefined]), compare: cmpMoney(period.commission, previous?.commission, true), href: listed.unpriced > 0 ? href({ priced: 'unpriced' }) : undefined },
  ]
}

/**
 * The bar state a URL opens on. The old top bar's links (?status= ?from= ?to= ?source= ?q=) keep working: they become the same
 * filters the bar shows; anything not on the allow-list is ignored (a bad link opens the plain list).
 */
export function profitStateFromParams(sp: Record<string, string | string[] | undefined> | undefined): { filters: Record<string, string>; search: string } {
  const one = (k: string) => {
    const v = sp?.[k]
    return (Array.isArray(v) ? v[0] : v) ?? ''
  }
  const filters: Record<string, string> = {}
  if (isYmd(one('from'))) filters.from = one('from')
  if (isYmd(one('to'))) filters.to = one('to')
  if (JOB_STATUS_OPTIONS.some((o) => o.value === one('status'))) filters.jstatus = one('status')
  if (one('source') === 'call_center') filters.source = 'call_center'
  if (['low', 'ok', 'high'].includes(one('margin'))) filters.margin = one('margin')
  if (PROFIT_FILTERS.find((f) => f.key === 'status')!.options.some((o) => o.value === one('tracker'))) filters.status = one('tracker')
  if (['open', 'done'].includes(one('recon'))) filters.recon = one('recon')
  if (['unreviewed', 'none', 'noprice'].includes(one('costs'))) filters.costs = one('costs')
  if (['priced', 'unpriced'].includes(one('priced'))) filters.priced = one('priced')
  return { filters, search: one('q').trim() }
}
