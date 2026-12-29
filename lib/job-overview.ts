/**
 * The job page's Overview: which record tiles show, in what order for each trade, the one short status on each, and the
 * builder block's numbers. Pure. Nothing here invents a figure: a read that has not come back (or was refused) says nothing.
 */
import { addDaysToDateOnly } from '@/lib/date-only'
import type { IndustryProfileId } from '@/lib/industry-profiles'
import type { JobTab } from '@/lib/job-tabs'

export const OVERVIEW_TILES = ['purchaseOrders', 'crews', 'invoices', 'changeOrders', 'costs', 'documents', 'photos'] as const
export type OverviewTileKey = (typeof OVERVIEW_TILES)[number]

export const TILE_LABELS: Record<OverviewTileKey, string> = {
  purchaseOrders: 'Purchase orders',
  crews: 'Crews',
  invoices: 'Invoices',
  changeOrders: 'Change orders',
  costs: 'Job costs',
  documents: 'Documents',
  photos: 'Photos',
}

/** One tap from the Overview: the tab, and the spot on it. */
export const TILE_TARGETS: Record<OverviewTileKey, { tab: JobTab; anchor: string }> = {
  purchaseOrders: { tab: 'materials', anchor: 'purchase-orders-section' },
  crews: { tab: 'crews', anchor: 'job-trades' },
  invoices: { tab: 'money', anchor: 'invoices-section' },
  changeOrders: { tab: 'money', anchor: 'change-orders-section' },
  costs: { tab: 'money', anchor: 'job-costs-ledger' },
  documents: { tab: 'files', anchor: 'job-related-section' },
  photos: { tab: 'files', anchor: 'job-files-section' },
}

const ORDER: Partial<Record<IndustryProfileId, OverviewTileKey[]>> = {
  roofing: ['purchaseOrders', 'crews', 'invoices', 'documents', 'changeOrders', 'photos', 'costs'],
  lawn_landscape: ['crews', 'photos', 'invoices', 'purchaseOrders', 'costs', 'documents', 'changeOrders'],
  exterior_cleaning: ['crews', 'photos', 'invoices', 'documents', 'purchaseOrders', 'costs', 'changeOrders'],
  service_trades: ['crews', 'invoices', 'photos', 'documents', 'purchaseOrders', 'costs', 'changeOrders'],
  home_builder: ['purchaseOrders', 'crews', 'changeOrders', 'costs', 'documents', 'invoices', 'photos'],
}

/** The tiles for this trade, in order, keeping only those this viewer has. */
export function overviewTiles(profileId: string, has: Partial<Record<OverviewTileKey, boolean>>): OverviewTileKey[] {
  return (ORDER[profileId as IndustryProfileId] ?? ORDER.roofing!).filter((k) => has[k])
}

export type PoLite = { status: string; date?: string | null; dateKind?: string | null }
/** Sent to the vendor and not here yet (lib/purchase-orders.ts statuses). */
const PO_WAITING = new Set(['sent', 'acknowledged', 'partially_received'])

export function purchaseOrderStatus(orders: PoLite[]): { count: number | string; status: string } {
  const live = orders.filter((o) => o.status !== 'cancelled')
  if (live.length === 0) return { count: 0, status: 'None yet' }
  const waiting = live.filter((o) => PO_WAITING.has(o.status)).length
  const drafts = live.filter((o) => o.status === 'draft').length
  return { count: orders.length >= ROUTE_LIMITS.purchaseOrders ? `${live.length}+` : live.length, status: waiting > 0 ? `${waiting} waiting on delivery` : drafts > 0 ? `${drafts} not sent` : 'All received' }
}

/** The most rows the card's own route answers with (documents: current files; photos; purchase orders). At the limit the count may be cut. */
export const ROUTE_LIMITS = { documents: 50, photos: 200, purchaseOrders: 200 } as const
export const countAtLeast = (n: number, limit: number): number | string => (n >= limit ? `${limit}+` : n)

export function crewStatus(trades: Array<{ status: string; scheduled_date: string | null }>, fmt: (ymd: string) => string, job: { /** The crew recorded on the job itself, for a job with no crew rows. */ recordCrew?: string | null; /** Complete or collected: nothing is asked for. */ finished?: boolean } = {}): { count: number; status: string } {
  const live = trades.filter((t) => t.status !== 'cancelled')
  if (live.length === 0) return job.recordCrew ? { count: 1, status: job.recordCrew } : { count: 0, status: job.finished ? 'None recorded' : 'Not assigned' }
  if (live.every((t) => t.status === 'completed')) return { count: live.length, status: 'Done' }
  if (job.finished) return { count: live.length, status: 'On file' }
  const unbooked = live.filter((t) => t.status !== 'completed' && !t.scheduled_date).length
  if (unbooked > 0) return { count: live.length, status: `${unbooked} not scheduled` }
  const next = live.filter((t) => t.status !== 'completed').map((t) => t.scheduled_date as string).sort()[0]
  return { count: live.length, status: fmt(next) }
}

export function invoiceStatus(invoices: Array<{ id: string; status: string }>, owedCents: Record<string, number>): { count: number; status: string } {
  const live = invoices.filter((i) => i.status !== 'void')
  if (live.length === 0) return { count: 0, status: 'None yet' }
  const drafts = live.filter((i) => i.status === 'draft').length
  const unpaid = live.filter((i) => i.status !== 'draft' && i.status !== 'paid' && (owedCents[i.id] ?? 1) > 0).length
  return { count: live.length, status: unpaid > 0 ? `${unpaid} unpaid` : drafts > 0 ? `${drafts} not sent` : 'All paid' }
}

export type ChangeOrderLite = { status: string; original_amount?: number | string | null; updated_total?: number | string | null }

export function changeOrderStatus(list: ChangeOrderLite[]): { count: number; status: string } {
  if (list.length === 0) return { count: 0, status: 'None' }
  const waiting = list.filter((c) => c.status !== 'completed').length
  return { count: list.length, status: waiting > 0 ? `${waiting} awaiting signature` : 'All signed' }
}

/**
 * What signed change orders added to the contract, in cents: updated_total − original_amount on completed ones (the same
 * definition as rpt_signed_change_orders). Null when a signed one does not carry both amounts.
 */
export function approvedChangeCents(list: ChangeOrderLite[]): number | null {
  let sum = 0
  for (const c of list) {
    if (c.status !== 'completed') continue
    if (c.original_amount == null || c.updated_total == null) return null
    sum += Math.round(Number(c.updated_total) * 100) - Math.round(Number(c.original_amount) * 100)
  }
  return sum
}

export type StageLite = { key: string; name: string; start: string; end: string; doneAt?: string | null }
export type PhaseState = 'done' | 'late' | 'now' | 'next'

export function phaseState(s: StageLite, todayYmd: string): PhaseState {
  if (s.doneAt) return 'done'
  if (s.end < todayYmd) return 'late'
  return s.start <= todayYmd ? 'now' : 'next'
}

/** Progress by phases marked done; the current phase is the first one not done. Null = the job has no schedule. */
export function buildProgress(stages: StageLite[]): { done: number; total: number; percent: number; current: StageLite | null; plannedEnd: string } | null {
  if (stages.length === 0) return null
  const done = stages.filter((s) => !!s.doneAt).length
  return {
    done,
    total: stages.length,
    percent: Math.round((done / stages.length) * 100),
    current: stages.find((s) => !s.doneAt) ?? null,
    plannedEnd: stages.map((s) => s.end).sort()[stages.length - 1],
  }
}

/** Who has days booked in the Monday–Sunday week holding `todayYmd`: the crews rows' own names. */
export function crewsThisWeek(trades: Array<{ status: string; scheduled_date: string | null; install_days: number | string | null; name: string | null }>, todayYmd: string, lastDay: (t: { scheduled_date: string | null; install_days: number | string | null }) => string | null): string[] {
  const d = new Date(`${todayYmd}T12:00:00Z`)
  const sinceMonday = (d.getUTCDay() + 6) % 7
  const monday = addDaysToDateOnly(todayYmd, -sinceMonday)
  const sunday = addDaysToDateOnly(todayYmd, 6 - sinceMonday)
  return Array.from(new Set(trades
    .filter((t) => t.status !== 'cancelled' && !!t.name && !!t.scheduled_date && t.scheduled_date <= sunday && (lastDay(t) ?? t.scheduled_date) >= monday)
    .map((t) => t.name as string)))
}

/** A short list of what needs somebody on this job, each opening its place. */
export type Need = { key: string; text: string; tab: JobTab; anchor: string }

export function jobNeeds(i: {
  attention: JobTab[]
  todayYmd: string
  orders: PoLite[] | null
  changeOrders: ChangeOrderLite[]
  invoicesOverdue: number
  /** The permit is still to be answered, or was refused; null = nothing to say. */
  permit: 'waiting' | 'denied' | null
  /** A failed permit inspection to book again, a permit about to expire (lib/job-permits.ts `permitNeeds`). */
  permitNeeds?: ReadonlyArray<{ code: string; message: string }>
  /** Words for the materials line (the materials state's own label). */
  materialsLabel: string
  latePhases?: number
  /** Collected: an unsigned change order or a late purchase order is history, not a need. */
  closed?: boolean
}): Need[] {
  const out: Need[] = []
  if (i.attention.includes('crews')) out.push({ key: 'crew', text: 'A crew’s day has passed and it is not marked done', tab: 'crews', anchor: 'job-trades' })
  if (i.latePhases) out.push({ key: 'phases', text: i.latePhases === 1 ? '1 phase is past its planned end' : `${i.latePhases} phases are past their planned end`, tab: 'crews', anchor: 'job-schedule' })
  if (i.attention.includes('materials')) out.push({ key: 'materials', text: `Materials: ${i.materialsLabel}`, tab: 'materials', anchor: 'materials-section' })
  const late = (i.closed ? [] : i.orders ?? []).filter((o) => PO_WAITING.has(o.status) && o.dateKind === 'delivery' && !!o.date && o.date < i.todayYmd).length
  if (late > 0) out.push({ key: 'po-late', text: `${late} purchase ${late === 1 ? 'order is' : 'orders are'} past the delivery date`, tab: 'materials', anchor: 'purchase-orders-section' })
  const unsigned = (i.closed ? [] : i.changeOrders).filter((c) => c.status !== 'completed').length
  if (unsigned > 0) out.push({ key: 'co', text: `${unsigned} change ${unsigned === 1 ? 'order is' : 'orders are'} awaiting signature`, tab: 'money', anchor: 'change-orders-section' })
  if (i.invoicesOverdue > 0) out.push({ key: 'overdue', text: `${i.invoicesOverdue} ${i.invoicesOverdue === 1 ? 'invoice is' : 'invoices are'} overdue`, tab: 'money', anchor: 'invoices-section' })
  if (i.attention.includes('money')) out.push({ key: 'balance', text: 'The job is finished and money is still owed', tab: 'money', anchor: 'payments-section' })
  if (i.permit) out.push({ key: 'permit', text: i.permit === 'denied' ? 'Permit was denied' : 'Permit is waiting on approval', tab: 'crews', anchor: 'job-permit' })
  ;(i.permitNeeds ?? []).forEach((n, at) => out.push({ key: `${n.code}-${at}`, text: n.message, tab: 'crews', anchor: 'job-permit' }))
  return out
}
