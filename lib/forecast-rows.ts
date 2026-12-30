/**
 * Reports -> Forecast: the ONE definition of every open-deal row. The page (counts and money) and the list a row opens
 * (`GET /api/reports/forecast/ids`, read by the Opportunities list) both read {@link loadForecastDealList} through lib/forecast-page.ts, so a row can never count one
 * set of deals and open another.
 *
 *  - Open = status open / in progress, with nothing signed and no live job. A deal with either is already a sale.
 *  - Gone quiet = nothing happened on it for QUIET_DAYS (no change, result, appointment, quote or logged contact). Quiet deals are
 *    counted and listed, and are worth nothing here until someone works them.
 *  - Said no = the last result was a no and the deal is still open. Its own row: it is not quiet, it is finished.
 *  - What a live deal is worth = how often the company's own deals signed once they had been open this long x its value. Fewer than
 *    MIN_LIKE past deals to go by = no figure.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { closeOutcomeAsInspection, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'
import { loadLastContacts } from '@/lib/customer-last-contact'
import { LIVE_ROW_KEYS, QUIET_DAYS, QUIET_ROW_KEYS, SAID_NO_KEY, type LiveRowKey, type QuietRowKey } from '@/lib/forecast-row-keys'
import { fetchSignedContracts, type SignedRow } from '@/lib/goals-scorecard'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { dealIsOpen } from '@/lib/pipeline-stage'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'

export * from '@/lib/forecast-row-keys'

const DAY = 86_400_000
export const MIN_LIKE = 10
/** Results that mean there is nothing to sell here. A deal still marked open with one of these is a deal nobody closed out. */
const NO_RESULTS = new Set(['said_no', 'no_problems_found', 'failed_credit'])

/** How the company sells: door to door with inspections, or by sending quotes. */
export type ForecastShape = 'field' | 'quotes'

export type ForecastDeal = {
  id: string
  open: boolean
  /** Signed an agreement, or has a job that was not cancelled. */
  sold: boolean
  soldAt: number | null
  createdAt: number
  satAt: number | null
  quotedAt: number | null
  bookedAhead: boolean
  claimStage: string | null
  outcome: string | null
  value: number | null
  touchedAt: number
}

export type DealRowKey = LiveRowKey | QuietRowKey | typeof SAID_NO_KEY
export type ForecastRow = { key: DealRowKey; ids: string[]; /** null = too few past deals like these to say. */ worth: number | null; /** Average chance across the row's deals, 0-1. */ chance: number | null; like: number; lastTouch: number | null }

/** Where the clock starts for a deal, for "deals that had been open this long": the inspection, else the quote, else the day it came in. */
function stageOf(d: ForecastDeal, shape: ForecastShape): { key: LiveRowKey; since: number } {
  if (shape === 'quotes') return d.quotedAt !== null ? { key: 'quoted', since: d.quotedAt } : d.bookedAhead ? { key: 'booked', since: d.createdAt } : { key: 'early', since: d.createdAt }
  if (d.satAt !== null) return { key: 'inspected', since: d.satAt }
  return { key: d.bookedAhead ? 'booked' : 'early', since: d.createdAt }
}

/** Ages in days since the clock started. `movedAt` = when it went on to the next step (a new deal that got its inspection or quote). */
export type Cohort = { ageAtSale: number | null; age: number; movedAt?: number | null }[]

/** Of the company's deals still unsigned after `age` days (and followed at least 30 days more), the share that signed later. */
export function chanceAtAge(cohort: Cohort, age: number): { chance: number | null; like: number } {
  const like = cohort.filter((c) => c.age >= age + 30 && (c.ageAtSale === null || c.ageAtSale > age) && (c.movedAt == null || c.movedAt > age))
  if (like.length < MIN_LIKE) return { chance: null, like: like.length }
  return { chance: like.filter((c) => c.ageAtSale !== null).length / like.length, like: like.length }
}

export function buildForecastRows(deals: readonly ForecastDeal[], opts: { shape: ForecastShape; now: number; averageSale: number | null }): Map<DealRowKey, ForecastRow> {
  const { shape, now } = opts
  // A booked visit has no result yet, so it is judged with the deals that were not inspected or quoted either: from the day it came in.
  const cohorts: Record<'inspected' | 'quoted' | 'early', Cohort> = { inspected: [], quoted: [], early: [] }
  const seen = (from: number, d: ForecastDeal) => ({ age: Math.floor((now - from) / DAY), ageAtSale: d.soldAt === null ? null : Math.max(0, Math.floor((d.soldAt - from) / DAY)) })
  for (const d of deals) {
    if (d.sold && d.soldAt === null) continue // a job with no signed agreement: no signing day to learn from
    const moved = shape === 'quotes' ? d.quotedAt : d.satAt
    cohorts.early.push({ ...seen(d.createdAt, d), movedAt: moved === null ? null : Math.max(0, Math.floor((moved - d.createdAt) / DAY)) })
    if (d.satAt !== null) cohorts.inspected.push(seen(d.satAt, d))
    if (d.quotedAt !== null) cohorts.quoted.push(seen(d.quotedAt, d))
  }
  const rows = new Map<DealRowKey, ForecastRow>()
  const chances = new Map<string, number[]>()
  const row = (key: DealRowKey) => {
    let r = rows.get(key)
    if (!r) rows.set(key, (r = { key, ids: [], worth: null, chance: null, like: 0, lastTouch: null }))
    return r
  }
  for (const d of deals) {
    if (!d.open || d.sold) continue
    const { key, since } = stageOf(d, shape)
    const quiet = now - d.touchedAt > QUIET_DAYS * DAY && !d.bookedAhead
    const no = !d.bookedAhead && d.outcome !== null && NO_RESULTS.has(d.outcome)
    const r = row(no ? SAID_NO_KEY : !quiet ? key : d.claimStage ? 'quiet_claim' : key === 'inspected' ? 'quiet_inspected' : key === 'quoted' ? 'quiet_quoted' : 'quiet_early')
    r.ids.push(d.id)
    r.lastTouch = Math.max(r.lastTouch ?? 0, d.touchedAt)
    if (!(LIVE_ROW_KEYS as readonly string[]).includes(r.key)) continue
    const { chance, like } = chanceAtAge(cohorts[key === 'booked' ? 'early' : key], Math.max(0, Math.floor((now - since) / DAY)))
    const value = d.value && d.value > 0 ? d.value : opts.averageSale
    if (chance === null || value === null) continue
    r.worth = (r.worth ?? 0) + chance * value
    r.like = r.like ? Math.min(r.like, like) : like
    chances.set(r.key, [...(chances.get(r.key) ?? []), chance])
  }
  for (const [key, list] of Array.from(chances)) rows.get(key as LiveRowKey)!.chance = list.reduce((a, b) => a + b, 0) / list.length
  return rows
}

const time = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null }
const latest = (map: Map<string, number>, id: string | null | undefined, t: number | null) => { if (id && t !== null && t > (map.get(id) ?? -Infinity)) map.set(id, t) }

type DealRead = { id: string; customer_id: string | null; lead_id: string | null; status: string | null; insurance_stage: string | null; estimated_value: number | string | null; inspection_outcome: string | null; inspection_outcome_at: string | null; created_at: string; updated_at: string | null }
export type ForecastReads = {
  deals: Promise<DealRead[]>
  sits: Promise<{ opportunity_id: string; sat_at: string | null }[]>
  sales: Promise<SignedRow[]>
  jobs: Promise<{ id: string; status: string | null; project_id: string | null; customer_id?: string | null; property_id?: string | null; category?: string | null; sale_amount?: number | string | null; sale_date?: string | null; created_at?: string | null }[]>
  /** The deal behind each live job's project. */
  dealOfProject: Promise<Map<string, string | null>>
  visits: Promise<{ id: string; opportunity_id: string | null; lead_id: string | null; scheduled_for: string; status: string | null; created_at: string | null; appointment_type: string | null }[]>
  results: Promise<{ id: string; appointment_id: string | null; opportunity_id: string | null; lead_id: string | null; outcome: string | null; created_at: string | null }[]>
  quotes: Promise<{ id: string; opportunity_id: string | null; status: string | null; sent_at: string | null; accepted_at: string | null; created_at: string | null; updated_at: string | null }[]>
  closes: Promise<{ opportunity_id: string; outcome: string | null; outcome_submitted_at: string | null }[]>
}

/**
 * Asks for the company's deals and everything that happened on them, all at once, and waits for none of it. The page's history reads
 * the same answers (`HistoryReads`), so each table is asked for once.
 */
export function startForecastReads(admin: SupabaseClient, orgId: string): ForecastReads {
  const db = orgDb(admin, orgId)
  const all = <T>(table: string, cols: string, id = 'id') => fetchSupabaseAllPages<T>((a, b) => db.from(table).select(cols).order(id).range(a, b))
  const jobs: ForecastReads['jobs'] = all('production_jobs', 'id, status, project_id, customer_id, property_id, category, sale_amount, sale_date, created_at')
  const reads: ForecastReads = {
    deals: all('opportunities', 'id, customer_id, lead_id, status, insurance_stage, estimated_value, inspection_outcome, inspection_outcome_at, created_at, updated_at'),
    sits: all('rpt_sits', 'opportunity_id, sat_at', 'opportunity_id'),
    sales: fetchSignedContracts(admin, orgId, '1970-01-01T00:00:00Z', '9999-12-31T00:00:00Z'),
    jobs,
    // A cancelled job does not make its deal a sale: a reopened deal whose only job was cancelled is open work again.
    dealOfProject: jobs.then(async (list) => {
      const live = Array.from(new Set(list.filter((j) => j.status !== CANCELLED_JOB_STATUS && j.project_id).map((j) => j.project_id as string)))
      return new Map((await selectIn<{ id: string; opportunity_id: string | null }>(live, (part) => db.from('projects').select('id, opportunity_id').in('id', part))).map((p) => [p.id, p.opportunity_id]))
    }),
    visits: all('scheduled_appointments', 'id, opportunity_id, lead_id, scheduled_for, status, created_at, appointment_type'),
    results: all('inspection_status_updates', 'id, appointment_id, opportunity_id, lead_id, outcome, created_at'),
    quotes: all('proposals', 'id, opportunity_id, status, sent_at, accepted_at, created_at, updated_at'),
    closes: all('close_appointments', 'id, opportunity_id, outcome, outcome_submitted_at'),
  }
  // Whoever uses a read sees its error; one that nobody reaches (another failed first) must not crash the server.
  for (const read of Object.values(reads)) (read as Promise<unknown>).catch(() => undefined)
  return reads
}

/** Every deal with what happened on it. `viewerId` = who is looking: a contact they may not read is not counted as a touch. `settings` = the company's own. */
export async function loadForecastDealList(admin: SupabaseClient, orgId: string, reads: ForecastReads, viewerId: string, now: number, settings: Promise<unknown>): Promise<ForecastDeal[]> {
  const withJobRead = reads.dealOfProject.then((deals) => new Set(Array.from(deals.values())))
  const contactsRead = reads.deals.then((deals): Promise<Map<string, { at: string }>> | Map<string, { at: string }> => {
    const openCustomers = deals.filter((d) => dealIsOpen(d.status) && d.customer_id).map((d) => d.customer_id as string)
    return openCustomers.length ? loadLastContacts(admin, orgId, viewerId, openCustomers) : new Map()
  })
  const [deals, sits, sales, visits, results, quotes, closes, withJob, contacts, company] = await Promise.all([reads.deals, reads.sits, reads.sales, reads.visits, reads.results, reads.quotes, reads.closes, withJobRead, contactsRead, settings])
  // The last result of a deal is its newest answer, inspection or close visit. Only these rows use it: the shared deals keep the
  // inspection's own outcome, which the rates read.
  const closeRows = (company as { close_outcomes?: CloseOutcomeConfigRow[] } | null)?.close_outcomes
  const lastClose = new Map<string, { at: number; outcome: string }>()
  for (const c of closes) {
    const at = time(c.outcome_submitted_at)
    if (c.outcome && at !== null && at > (lastClose.get(c.opportunity_id)?.at ?? -Infinity)) lastClose.set(c.opportunity_id, { at, outcome: closeOutcomeAsInspection(closeRows, c.outcome) ?? c.outcome })
  }
  const lastResult = (d: DealRead) => { const c = lastClose.get(d.id); return c && c.at > (time(d.inspection_outcome_at) ?? -Infinity) ? c.outcome : d.inspection_outcome }

  const soldAt = new Map<string, number>()
  for (const s of sales) {
    const t = time(s.customer_signed_at)
    if (s.agreement_type === 'change_order' || !s.opportunity_id || t === null) continue
    soldAt.set(s.opportunity_id, Math.min(t, soldAt.get(s.opportunity_id) ?? Infinity))
  }
  const sat = new Map(sits.map((s) => [s.opportunity_id, time(s.sat_at)]))

  const touched = new Map<string, number>()
  const touchedLead = new Map<string, number>()
  const booked = new Set<string>()
  const quotedAt = new Map<string, number>()
  for (const v of visits) {
    if (v.status === 'cancelled') continue
    const when = time(v.scheduled_for)
    if (when !== null && when >= now && v.opportunity_id) booked.add(v.opportunity_id)
    for (const t of [time(v.created_at), when !== null && when < now ? when : null]) v.opportunity_id ? latest(touched, v.opportunity_id, t) : latest(touchedLead, v.lead_id, t)
  }
  for (const r of results) r.opportunity_id ? latest(touched, r.opportunity_id, time(r.created_at)) : latest(touchedLead, r.lead_id, time(r.created_at))
  for (const [id, c] of Array.from(lastClose)) latest(touched, id, c.at)
  for (const q of quotes) {
    latest(touched, q.opportunity_id, time(q.updated_at) ?? time(q.created_at))
    if (q.status !== 'draft') latest(quotedAt, q.opportunity_id, time(q.sent_at) ?? time(q.accepted_at) ?? time(q.created_at))
  }
  return deals.map((d) => ({
    id: d.id,
    open: dealIsOpen(d.status),
    sold: soldAt.has(d.id) || withJob.has(d.id),
    soldAt: soldAt.get(d.id) ?? null,
    createdAt: time(d.created_at) ?? now,
    satAt: sat.get(d.id) ?? null,
    quotedAt: quotedAt.get(d.id) ?? null,
    bookedAhead: booked.has(d.id),
    claimStage: d.insurance_stage,
    outcome: lastResult(d),
    value: d.estimated_value === null ? null : Number(d.estimated_value),
    touchedAt: Math.max(...[time(d.created_at), time(d.updated_at), touched.get(d.id) ?? null, d.lead_id ? touchedLead.get(d.lead_id) ?? null : null, d.customer_id ? time(contacts.get(d.customer_id)?.at) : null].map((t) => t ?? 0)),
  }))
}

/** The rows the page draws, in their fixed order. */
export const liveRows = (rows: Map<DealRowKey, ForecastRow>) => LIVE_ROW_KEYS.flatMap((k) => rows.get(k) ?? [])
export const saidNoRow = (rows: Map<DealRowKey, ForecastRow>) => rows.get(SAID_NO_KEY) ?? null
export const quietRows = (rows: Map<DealRowKey, ForecastRow>) => QUIET_ROW_KEYS.flatMap((k) => rows.get(k) ?? [])
