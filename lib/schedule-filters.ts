/**
 * The ONE filter rule for every schedule screen (pure, client-safe): the Board, the Visits board and the All work calendar
 * all narrow their rows with `filterWork`, and the shared bar (components/schedule/ScheduleFilterBar.tsx) edits a
 * `ScheduleFilters`. The work-orders list (a DataTable) uses the same option builder with its own TableFilter dropdowns.
 *
 * Saved views and "my last filter" ride on the existing `table_views` store (/api/table-views): a filter state is flattened to
 * `{ search, filters: Record<string,string> }` (lists are comma-joined) by `filtersToViewState` / `viewStateToFilters`.
 */

/** 'task' = a reminder on the All work calendar (only when the company has reminders on). */
export type WorkType = 'visit' | 'job' | 'appointment' | 'task'

/**
 * Status chips, mapped from states that already exist (no second status store):
 *  - needs_scheduling: no day yet (Board's to-be-scheduled queue; the calendar only holds dated work)
 *  - scheduled: has a day and is not done / cancelled
 *  - rolled: "Not ready" rolled at least once (work_order_moves kind 'roll', the same count as "Rolled N×") and still not done
 *  - done: completed
 *  - ready_to_bill: done AND not on a live invoice (Ready to bill's own test; see lib/all-work-db.ts for what each source checks)
 * A row can carry several (a rolled row is also scheduled; a ready-to-bill row is also done).
 */
export type WorkStatus = 'needs_scheduling' | 'scheduled' | 'rolled' | 'done' | 'ready_to_bill'
export const WORK_STATUS_LABELS: Record<WorkStatus, string> = {
  needs_scheduling: 'Needs scheduling',
  scheduled: 'Scheduled',
  rolled: 'Rolled (not ready)',
  done: 'Done',
  ready_to_bill: 'Done, ready to bill',
}
export const WORK_STATUS_COLORS: Record<WorkStatus, string> = {
  needs_scheduling: '#b91c1c',
  scheduled: '#1d6fa5',
  rolled: '#c2410c',
  done: '#2f855a',
  ready_to_bill: '#6d28d9',
}
export const WORK_STATUSES = Object.keys(WORK_STATUS_LABELS) as WorkStatus[]

/** The one mapping from a row's raw facts to its statuses. `billed: null` = unknown (never claims ready to bill). Cancelled = none. */
export function workStatuses(f: { status: string | null | undefined; dated: boolean; rolls?: number; billed?: boolean | null }): WorkStatus[] {
  const s = (f.status ?? '').toLowerCase()
  if (s === 'cancelled' || s === 'canceled' || s === 'skipped') return []
  if (s === 'completed' || s === 'complete' || s === 'collected' || s === 'done') return f.billed === false ? ['done', 'ready_to_bill'] : ['done']
  if (!f.dated) return ['needs_scheduling']
  return (f.rolls ?? 0) > 0 ? ['scheduled', 'rolled'] : ['scheduled']
}

/** What a schedule row exposes to the filters. Missing = null (a row with no value never matches a chosen value). */
export type WorkFilterable = {
  trade: string | null
  type?: WorkType | null
  crewId: string | null
  techId: string | null
  customerId: string | null
  customerName: string | null
  community?: string | null
  /** See WorkStatus. Missing = no status (never matches a chosen status chip). */
  statuses?: WorkStatus[] | null
  /** Everything searchable on the row (number, customer, address, crew, tech…), any case. */
  text: string
}

export type ScheduleFilters = {
  q: string
  /** Trade slugs (multi-select; empty = all). */
  trades: string[]
  /** Work types (multi-select; empty = all). */
  types: WorkType[]
  /** A crew (sub) id; several ids comma-joined ("my crews"). '' = all. */
  crew: string
  /** Staff ids, several comma-joined like `crew`. */
  tech: string
  customer: string
  development: string
  /** Status chips (multi-select; empty = all). */
  statuses: WorkStatus[]
}

export const EMPTY_FILTERS: ScheduleFilters = { q: '', trades: [], types: [], statuses: [], crew: '', tech: '', customer: '', development: '' }

export function isFiltering(f: ScheduleFilters): boolean {
  return !!(f.q.trim() || f.trades.length || f.types.length || f.statuses.length || f.crew || f.tech || f.customer || f.development)
}

const ids = (v: string): string[] => v.split(',').filter(Boolean)

export function filterWork<T extends WorkFilterable>(rows: readonly T[], f: ScheduleFilters): T[] {
  if (!isFiltering(f)) return [...rows]
  const q = f.q.trim().toLowerCase()
  const crews = ids(f.crew)
  const techs = ids(f.tech)
  return rows.filter(
    (r) =>
      (!q || r.text.toLowerCase().includes(q)) &&
      (f.trades.length === 0 || (!!r.trade && f.trades.includes(r.trade))) &&
      (f.types.length === 0 || (!!r.type && f.types.includes(r.type))) &&
      (crews.length === 0 || (!!r.crewId && crews.includes(r.crewId))) &&
      (techs.length === 0 || (!!r.techId && techs.includes(r.techId))) &&
      (f.statuses.length === 0 || (r.statuses ?? []).some((x) => f.statuses.includes(x))) &&
      (!f.customer || r.customerId === f.customer || (!r.customerId && !!r.customerName && r.customerName === f.customer)) &&
      (!f.development || r.community === f.development)
  )
}

export type FilterOption = { value: string; label: string }

const byLabel = (a: FilterOption, b: FilterOption) => a.label.localeCompare(b.label)

/** Dropdown options from the rows on screen (names come from the rows, so nothing is looked up twice). */
export function filterOptions(
  rows: ReadonlyArray<WorkFilterable & { crewName?: string | null; techName?: string | null }>
): { crews: FilterOption[]; techs: FilterOption[]; customers: FilterOption[]; developments: FilterOption[] } {
  const crews = new Map<string, string>()
  const techs = new Map<string, string>()
  const customers = new Map<string, string>()
  const developments = new Set<string>()
  for (const r of rows) {
    if (r.crewId) crews.set(r.crewId, r.crewName || 'Crew')
    if (r.techId) techs.set(r.techId, r.techName || 'Staff')
    if (r.customerName) customers.set(r.customerId ?? r.customerName, r.customerName)
    if (r.community) developments.add(r.community)
  }
  const list = (m: Map<string, string>) => Array.from(m, ([value, label]) => ({ value, label })).sort(byLabel)
  return {
    crews: list(crews),
    techs: list(techs),
    customers: list(customers),
    developments: Array.from(developments, (value) => ({ value, label: value })).sort(byLabel),
  }
}

/** Trade colors: one stable color per trade, by the company's trade order (so a trade keeps its color on every screen). */
const TRADE_COLORS = ['#1d6fa5', '#2f855a', '#b7791f', '#9b2c6f', '#c05621', '#5a4fcf', '#0f766e', '#a61e4d'] as const
export const NO_TRADE_COLOR = '#57574f'

export function tradeColor(slug: string | null | undefined, trades: ReadonlyArray<{ slug: string }>): string {
  if (!slug) return NO_TRADE_COLOR
  const i = trades.findIndex((t) => t.slug === slug)
  return i < 0 ? NO_TRADE_COLOR : TRADE_COLORS[i % TRADE_COLORS.length]
}

// --- saved views / remembered filter (table_views) ----------------------------------------------------------------------

export type FilterViewState = { sorting: never[]; search: string; filters: Record<string, string> }

export function filtersToViewState(f: ScheduleFilters): FilterViewState {
  const filters: Record<string, string> = {}
  if (f.trades.length) filters.trades = f.trades.join(',')
  if (f.types.length) filters.types = f.types.join(',')
  if (f.statuses.length) filters.statuses = f.statuses.join(',')
  if (f.crew) filters.crew = f.crew
  if (f.tech) filters.tech = f.tech
  if (f.customer) filters.customer = f.customer
  if (f.development) filters.development = f.development
  return { sorting: [], search: f.q, filters }
}

const TYPES: readonly WorkType[] = ['visit', 'job', 'appointment', 'task']

export function viewStateToFilters(s: { search?: string; filters?: Record<string, string> } | null | undefined): ScheduleFilters {
  const f = s?.filters ?? {}
  return {
    q: s?.search ?? '',
    trades: ids(f.trades ?? ''),
    types: ids(f.types ?? '').filter((t): t is WorkType => (TYPES as readonly string[]).includes(t)),
    statuses: ids(f.statuses ?? '').filter((t): t is WorkStatus => (WORK_STATUSES as readonly string[]).includes(t)),
    crew: f.crew ?? '',
    tech: f.tech ?? '',
    customer: f.customer ?? '',
    development: f.development ?? '',
  }
}

/** The remembered "my last filter" is a hidden saved view with this name (never listed with the named ones). */
export const LAST_FILTER_VIEW = '__last'
