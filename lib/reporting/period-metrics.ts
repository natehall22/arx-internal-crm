import type { SupabaseClient } from '@supabase/supabase-js'

import { isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'
import { getContactDispositionIdSet, isContactDisposition } from '@/lib/sales-metrics'
import { doorRepeatMinutes, loadBoardDoors, type DoorTimeBasis } from '@/lib/door-counts'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { loadTestAccountIds } from '@/lib/test-accounts'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * The dashboard's weekly numbers (doors, contacts, inspections set, sits, sales, calendar appointments) — the one
 * definition each metric has: doors from `canvass_knocks` through the board-door rule (lib/door-counts.ts), the rest
 * from the reporting views (docs/reporting.md). The dashboard,
 * the team leaderboard and the Sisu page all call this instead of counting `leads` / `scheduled_appointments`
 * / contracts themselves. Callers keep their own who-may-see-whom filtering; this returns org-fenced ROWS
 * with the credited people on them, so that filtering stays in one place per screen.
 *
 * Server-only: the views are readable by the service role only.
 */
export type PeriodMetricRows = {
  /**
   * One row per DOOR (lib/door-counts.ts `countBoardDoors`): a pinned knock by the rep at the door, CSV imports out,
   * a return visit within the company's repeat window folded into the first. `at` = when, on the chosen clock.
   */
  doors: Array<{ user_id: string | null; disposition: string | null; at: string }>
  /** Inspections set (booked) in the period. `id` = the appointment (left out by callers that build rows by hand). */
  sets: Array<{ id?: string; setter_user_id: string | null; closer_user_id: string | null; at: string }>
  /** Sits (inspection happened with a sit outcome) in the period, one per opportunity. */
  sits: Array<{ opportunity_id: string; setter_user_id: string | null; closer_user_id: string | null; at: string }>
  /**
   * Sales in the period (`rpt_sales`, the ONE definition): signed agreements one per opportunity (a cancelled job voids its
   * agreement, so it drops out), plus door soft wash sales one per approval (`soft_wash`; migration 202612210100 — before it
   * the view has none). `key` is what makes a sale one sale: the opportunity for agreements, the approval for a soft wash, so a
   * soft wash on a deal that also has a roof sale is a second sale, never folded into it and never counted twice.
   */
  sales: Array<{ key?: string; opportunity_id: string; soft_wash?: boolean; setter_user_id: string | null; closer_user_id: string | null; at: string }>
  /** Appointments on a closer's calendar in the period (efficiency denominator). */
  calendar: Array<{ closer_user_id: string; at: string }>
}

type Row = Record<string, unknown>
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** `rpt_sales.agreement_type` of a door soft wash sale (migration 202612210100). */
export const SOFT_WASH_SALE_TYPE = 'soft_wash'
const isSoftWashSaleRow = (r: Row): boolean => r.agreement_type === SOFT_WASH_SALE_TYPE
/**
 * What makes an `rpt_sales` row one sale: the approval for a soft wash, else the opportunity (falling back to the agreement).
 * A signed change order's row (`isChangeOrderSaleRow`) is never a sale: null, so every count skips it (it adds dollars only).
 */
const SOFT_WASH_KEY_PREFIX = 'soft_wash:'
export function saleKeyOf(r: Row): string | null {
  if (isChangeOrderSaleRow(r)) return null
  if (isSoftWashSaleRow(r)) {
    const id = s(r.contract_id)
    return id ? `${SOFT_WASH_KEY_PREFIX}${id}` : null
  }
  return s(r.opportunity_id) ?? s(r.contract_id)
}

/**
 * @param args.timeBasis `knock` (default; screens) places a door by the knock time; `receipt` (contests: heats) by the
 *   server's receipt time, so a phone-backdated knock can never land in a past window.
 */
export async function fetchPeriodMetricRows(
  admin: SupabaseClient,
  args: { orgId: string; startIso: string; endIso: string; timeBasis?: DoorTimeBasis; /** A wide read to be cut with `periodRowsBetween`, which counts each deal once per period: keep every row of it here. */ keepRepeats?: boolean; /** Read only these lists (the others come back empty): a trend line needs one of them, not every door. */ only?: ReadonlyArray<keyof PeriodMetricRows> }
): Promise<PeriodMetricRows> {
  const { orgId, startIso, endIso } = args
  const wants = (k: keyof PeriodMetricRows) => !args.only || args.only.includes(k)
  // `idCol` is a unique tiebreaker: dates alone tie (bulk inserts, split deals), and a tie on a page boundary repeats or skips rows.
  const page = (view: string, columns: string, dateCol: string, idCol: string) =>
    fetchSupabaseAllPages<Row>(async (from, to) =>
      admin
        .from(view)
        .select(columns)
        .eq('org_id', orgId)
        .gte(dateCol, startIso)
        .lt(dateCol, endIso)
        .order(dateCol, { ascending: true })
        .order(idCol, { ascending: true })
        .range(from, to) as never
    )

  // The company's repeat window and contact dispositions (a return visit that made contact keeps the visit a contact).
  // Unreadable = an error, like any other read here: heats and contests pay on these doors, never on a guessed repeat window.
  const { data: orgRow, error: orgError } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (orgError) throw new Error(`period metrics: company settings not readable: ${orgError.message}`)
  const settings = (orgRow as { settings?: { canvass_dispositions?: unknown[] } } | null)?.settings
  const contactIds = getContactDispositionIdSet(settings?.canvass_dispositions as never)

  const [testIds, doors, sets, sits, sales, calendar] = await Promise.all([
    loadTestAccountIds(admin, orgId),
    wants('doors')
      ? loadBoardDoors(admin, orgId, { start: startIso, end: endIso }, {
          basis: args.timeBasis ?? 'knock',
          repeatMinutes: doorRepeatMinutes(settings),
          isContact: (d) => isContactDisposition(d, contactIds),
        })
      : Promise.resolve([] as Awaited<ReturnType<typeof loadBoardDoors>>),
    wants('sets') ? page('rpt_inspection_sets', 'appointment_id, setter_user_id, closer_user_id, set_at', 'set_at', 'appointment_id') : Promise.resolve([] as Row[]),
    wants('sits') ? page('rpt_sits', 'opportunity_id, setter_user_id, closer_user_id, sat_at', 'sat_at', 'opportunity_id') : Promise.resolve([] as Row[]),
    wants('sales') ? page('rpt_sales', 'opportunity_id, contract_id, agreement_type, setter_user_id, closer_user_id, signed_at', 'signed_at', 'contract_id') : Promise.resolve([] as Row[]),
    // Appointments an owner closed out as "outcome not recorded" are not part of the efficiency denominator.
    wants('calendar') ? page('rpt_appointments', 'appointment_id, closer_user_id, scheduled_for, outcome_not_recorded_at', 'scheduled_for', 'appointment_id') : Promise.resolve([] as Row[]),
  ])

  // Test accounts get no credit anywhere (their id is simply not credited).
  const u = (v: unknown): string | null => {
    const id = s(v)
    return id && testIds.has(id) ? null : id
  }

  // One sale per opportunity for agreements (a split cash/finance deal has two signed agreements), one per approval for a
  // soft wash (`saleKeyOf`). Rows come oldest first, so the kept row is when the deal was first signed.
  const saleRows: PeriodMetricRows['sales'] = []
  for (const r of sales) {
    const key = saleKeyOf(r)
    if (!key) continue
    const soft = isSoftWashSaleRow(r)
    saleRows.push({ key, opportunity_id: s(r.opportunity_id) ?? s(r.contract_id) ?? key, soft_wash: soft, setter_user_id: u(r.setter_user_id), closer_user_id: u(r.closer_user_id), at: s(r.signed_at) ?? startIso })
  }
  const sitRows: PeriodMetricRows['sits'] = []
  for (const r of sits) {
    const key = s(r.opportunity_id)
    if (!key) continue
    sitRows.push({ opportunity_id: key, setter_user_id: u(r.setter_user_id), closer_user_id: u(r.closer_user_id), at: s(r.sat_at) ?? startIso })
  }

  return {
    doors: doors.map((d) => ({ user_id: u(d.user_id), disposition: d.disposition, at: d.at })),
    sets: sets.map((r) => ({ id: s(r.appointment_id) ?? undefined, setter_user_id: u(r.setter_user_id), closer_user_id: u(r.closer_user_id), at: s(r.set_at) ?? startIso })),
    sits: args.keepRepeats ? sitRows : oncePer(sitRows, (r) => r.opportunity_id),
    sales: args.keepRepeats ? saleRows : oncePer(saleRows, (r) => r.key),
    calendar: calendar
      .filter((r) => !s(r.outcome_not_recorded_at))
      .flatMap((r) => {
        const id = u(r.closer_user_id)
        return id ? [{ closer_user_id: id, at: s(r.scheduled_for) ?? startIso }] : []
      }),
  }
}

/** The first row of each key (rows come oldest first): one sale, one sit per deal in the period they were read or cut for. */
function oncePer<T>(rows: T[], keyOf: (row: T) => string | undefined): T[] {
  const seen = new Set<string>()
  return rows.filter((r) => {
    const key = keyOf(r)
    if (!key) return true
    const first = !seen.has(key)
    seen.add(key)
    return first
  })
}

/** The same rows cut to what had happened before `cutoffIso` (rank "as of this morning" for movement). */
export function periodRowsBefore(rows: PeriodMetricRows, cutoffIso: string): PeriodMetricRows {
  return periodRowsBetween(rows, null, cutoffIso)
}

/** Rows of a wider read cut to one period: from `startIso` (null = all) up to, not including, `endIso`. */
export function periodRowsBetween(rows: PeriodMetricRows, startIso: string | null, endIso: string): PeriodMetricRows {
  const from = startIso ? Date.parse(startIso) : -Infinity
  const to = Date.parse(endIso)
  const cut = <T extends { at: string }>(list: T[]) => list.filter((r) => Date.parse(r.at) >= from && Date.parse(r.at) < to)
  return { doors: cut(rows.doors), sets: cut(rows.sets), sits: oncePer(cut(rows.sits), (r) => r.opportunity_id), sales: oncePer(cut(rows.sales), (r) => r.key), calendar: cut(rows.calendar) }
}

export function countContacts(doors: PeriodMetricRows['doors'], contactDispositionIdSet: Set<string>): number {
  return doors.filter((d) => isContactDisposition(d.disposition, contactDispositionIdSet)).length
}

export { getContactDispositionIdSet }

/** Counts for one person, or for a whole scope (`null` = the whole org). The one place these rules live. */
export type PeriodStats = {
  doors: number
  contacts: number
  inspectionsSet: number
  /** Inspections booked with this closer (real, non-cancelled inspections). */
  inspectionsReceived: number
  sits: number
  sales: number
  /** The door soft wash sales among `sales` (credited to the seller; the heat metric "Soft wash sales"). */
  softWashSales: number
  /** Appointments on the closer's calendar in the period (efficiency denominator). */
  calendar: number
}

/**
 * The rows behind the five ranked counts for one person or scope: doors, contacts, appointments set, sat, sales.
 * `summarizePeriodRows` counts exactly these, so whoever needs the things themselves (Sisu points: one ledger row per
 * appointment or sale) can never disagree with the boards.
 */
export function creditedRows(rows: PeriodMetricRows, scope: ReadonlySet<string> | null, opts: { setterLane: boolean; contactDispositionIdSet: Set<string> }) {
  const inScope = (id: string | null | undefined) => scope === null || (!!id && scope.has(id))
  const doors = rows.doors.filter((d) => inScope(d.user_id))
  return {
    doors,
    contacts: doors.filter((d) => isContactDisposition(d.disposition, opts.contactDispositionIdSet)),
    set: rows.sets.filter((r) => inScope(r.setter_user_id)),
    sat: rows.sits.filter((r) => inScope(opts.setterLane ? r.setter_user_id : r.closer_user_id)),
    sales: salesInScope(rows, scope),
  }
}

/**
 * @param scope user ids whose numbers to total, or null for everyone. Sits credit the setter for setter-like
 *   viewers and the closer otherwise; a sale credits both its setter and its closer once per opportunity.
 */
export function summarizePeriodRows(
  rows: PeriodMetricRows,
  scope: ReadonlySet<string> | null,
  opts: { setterLane: boolean; contactDispositionIdSet: Set<string> }
): PeriodStats {
  const inScope = (id: string | null | undefined) => scope === null || (!!id && scope.has(id))
  const mine = creditedRows(rows, scope, opts)
  return {
    doors: mine.doors.length,
    contacts: mine.contacts.length,
    inspectionsSet: mine.set.length,
    inspectionsReceived: rows.sets.filter((r) => inScope(r.closer_user_id)).length,
    sits: mine.sat.length,
    sales: mine.sales.length,
    softWashSales: mine.sales.filter((r) => r.soft_wash).length,
    calendar: rows.calendar.filter((r) => inScope(r.closer_user_id)).length,
  }
}

/** The sales a scope was credited on (as setter or closer), each sale once (`key`). */
export function salesInScope(rows: PeriodMetricRows, scope: ReadonlySet<string> | null): PeriodMetricRows['sales'] {
  const inScope = (id: string | null | undefined) => scope === null || (!!id && scope.has(id))
  const seen = new Set<string>()
  return rows.sales.filter((r) => {
    const k = r.key ?? r.opportunity_id // rows built by hand (older callers / tests) may carry only the opportunity
    if (!(inScope(r.setter_user_id) || inScope(r.closer_user_id)) || seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * The sales behind `summarizePeriodRows(...).sales` (the same filter): the deal id for an agreement, the APPROVAL id for a
 * door soft wash (so a cancelled wash is caught even when the deal also has a roof sale, or has no deal at all). Contests and
 * heats keep these for a placed result so a later cancel can be flagged for the owner (KR-97, `cancelledSaleIds`); a sale's
 * leaving `rpt_sales` is the signal.
 */
export function saleOpportunityIds(rows: PeriodMetricRows, scope: ReadonlySet<string> | null): string[] {
  return Array.from(new Set(salesInScope(rows, scope).map((r) => (r.soft_wash && r.key?.startsWith(SOFT_WASH_KEY_PREFIX) ? r.key.slice(SOFT_WASH_KEY_PREFIX.length) : r.opportunity_id))))
}

/**
 * The rows a contest / heat that does NOT count soft wash sees: door soft wash sales taken out. A contest or heat already
 * running when migration 202612210100 landed keeps the definition it started with (`counts_soft_wash = false`).
 */
export function withoutSoftWashSales(rows: PeriodMetricRows): PeriodMetricRows {
  return { ...rows, sales: rows.sales.filter((r) => !r.soft_wash) }
}

/**
 * Does this heat / contest count door soft wash sales? `counts_soft_wash` (migration 202612210100: true for new ones, false for
 * those already started when it ran). Column not there yet (no soft wash rows exist) = false: the old definition. Any other read
 * error throws: heats and contests pay on this.
 */
export async function loadCountsSoftWash(admin: SupabaseClient, orgId: string, table: 'spiff_programs' | 'sisu_contests', id: string): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from(table).select('counts_soft_wash').eq('id', id).maybeSingle()
  if (isMissingColumn(error, 'counts_soft_wash')) return false
  if (error) throw new Error(`counts_soft_wash not readable: ${error.message}`)
  return (data as { counts_soft_wash?: unknown } | null)?.counts_soft_wash === true
}

/**
 * Doors one person knocked in a window — the Sisu badge counters and "this week" tiles. The same board-door rule as
 * every ranked number (lib/door-counts.ts). Needs the service-role client.
 */
export async function countUserDoors(admin: SupabaseClient, orgId: string, userId: string, range: { start: Date; end: Date }): Promise<number> {
  return (await loadBoardDoors(admin, orgId, range, { userId })).length
}

/** Sales one person was credited on (as closer or setter) in a window, each sale once (`saleKeyOf`). */
export async function countUserSales(admin: SupabaseClient, orgId: string, userId: string, range: { start: Date; end: Date }): Promise<number> {
  return (await loadUserSaleSignedAts(admin, orgId, userId, range)).length
}

/**
 * The same sales as `countUserSales`, one per opportunity, each with the instant it was first signed (oldest first).
 * `range` left out = all time. The one reader of a person's own `rpt_sales` rows.
 */
export async function loadUserSaleSignedAts(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  range?: { start: Date; end: Date }
): Promise<string[]> {
  // userId goes into a PostgREST filter string: only a plain UUID may.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new Error('Invalid user id')
  const rows = await fetchSupabaseAllPages<Row>(async (from, to) => {
    let q = admin
      .from('rpt_sales')
      .select('opportunity_id, contract_id, agreement_type, signed_at')
      .eq('org_id', orgId)
      .or(`closer_user_id.eq.${userId},setter_user_id.eq.${userId}`)
    if (range) q = q.gte('signed_at', range.start.toISOString()).lt('signed_at', range.end.toISOString())
    return q
      .order('signed_at', { ascending: true })
      .order('contract_id', { ascending: true })
      .range(from, to) as never
  })
  // Rows come oldest first, so the first row of a sale is when it was first signed (same key as the boards).
  const seen = new Set<string>()
  const signedAts: string[] = []
  for (const r of rows) {
    const key = saleKeyOf(r)
    if (!key || seen.has(key)) continue
    seen.add(key)
    signedAts.push(s(r.signed_at) ?? '')
  }
  return signedAts
}

/** Inspections one person booked (as the setter) in a window — real, non-cancelled inspections. */
export async function countUserInspectionsSet(admin: SupabaseClient, orgId: string, userId: string, range: { start: Date; end: Date }): Promise<number> {
  const { count, error } = await admin
    .from('rpt_inspection_sets')
    .select('appointment_id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('setter_user_id', userId)
    .gte('set_at', range.start.toISOString())
    .lt('set_at', range.end.toISOString())
  if (error) throw new Error(error.message)
  return count ?? 0
}
