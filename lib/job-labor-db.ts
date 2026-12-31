/**
 * Job labor, server side (rules in lib/job-labor.ts). Read-only: nothing here writes. Company-scoped through orgDb.
 *
 * - `loadJobLabor`: per job, who was on it, their hours, crew hours, work types (from the time clock's job taps).
 * - `loadLaborReport`: jobs with job time in a date range (company days), filtered by crew / crew lead / development / builder /
 *   work type, with estimates, units (pallets used, else sold, or one price-book item's sold quantity) and the averages.
 *   Dollars (labor cost from the ledger's clock lines, revenue, profit per crew hour) only when `withMoney` (reports:financials);
 *   the price book's crew hours per unit is cost-side, so the price-book estimate is money-only too.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { excelCsvCell } from '@/lib/csv'
import { finishedFast, START_FLAG_LABELS, type StartFlag } from '@/lib/crew-flow'
import { costsEntered } from '@/lib/job-cost-state'
import { jobDirectCost, ledgerSummaryFor, loadJobCostLedger } from '@/lib/job-cost-ledger'
import { loadNotCollectedCents } from '@/lib/job-collection-db'
import { jobRevenueDollars, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import {
  averageHoursPerUnit,
  hoursOf,
  hoursOverEstimate,
  laborEstimate,
  profitPerCrewHour,
  summarizeJobLabor,
  type JobLaborSummary,
  type LaborEstimate,
  type UnitAverage,
  type UnitSource,
} from '@/lib/job-labor'
import { loadLotPallets } from '@/lib/lot-pallets-db'
import { loadOrgTrades, MIXED_JOB_TYPE, tradeLabel, type OrgTrade } from '@/lib/org-trades'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { entryFromRow, entryStops, localTimeToInstant, localYmd, TIME_ENTRY_COLUMNS, type TimeEntry } from '@/lib/time-tracking'
import { isTimeTrackingNotReadyError, loadAnyNames, loadClockConfig, readOnStops, STOP_IDS_PER_READ } from '@/lib/time-tracking-db'

const PAGE = 1000
const MAX_PAGES = 30
const CHUNK = 200
const DAY_MS = 86_400_000

const chunks = <T,>(list: readonly T[], size = CHUNK): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

type Page = { data: unknown[] | null; error: { code?: string; message?: string } | null }
/** Every page, never cut off silently: past MAX_PAGES it throws (a short total that looks real is worse than an error). */
async function readPaged(make: (from: number, to: number) => PromiseLike<Page>): Promise<Array<Record<string, unknown>> | null> {
  const out: Array<Record<string, unknown>> = []
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error('Too many time entries to total')
    const { data, error } = await make(page * PAGE, page * PAGE + PAGE - 1)
    if (error) {
      if (isTimeTrackingNotReadyError(error)) return null
      throw error
    }
    const rows = (data ?? []) as Array<Record<string, unknown>>
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
}

export type JobLaborFacts = { summary: JobLaborSummary; crewNames: Map<string, string> }

/**
 * Per job: its labor summary. Jobs with no job time get an empty summary. null = the time clock is not set up (no tables yet).
 * `jobTypes` (job id → job_type) saves a read when the caller already has the jobs.
 */
export async function loadJobLabor(
  admin: SupabaseClient,
  orgId: string,
  jobIds: readonly string[],
  opts: { jobTypes?: ReadonlyMap<string, string | null>; trades?: OrgTrade[] } = {}
): Promise<{ byJob: Map<string, JobLaborSummary>; crewNames: Map<string, string>; trades: OrgTrade[]; startFlags: Map<string, StartFlagNote[]>; timeZone: string } | null> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  const db = orgDb(admin, orgId)
  const [config, trades] = await Promise.all([loadClockConfig(admin, orgId), opts.trades ? Promise.resolve(opts.trades) : loadOrgTrades(admin, orgId)])
  const work: TimeEntry[] = []
  const seen = new Set<string>()
  for (const chunk of chunks(ids, STOP_IDS_PER_READ)) {
    // "Start on several lots" entries carrying one of these jobs too (readOnStops); one entry can match two chunks → de-duplicated.
    const rows = await readPaged((from, to) =>
      readOnStops<Array<Record<string, unknown>>>('production_job_id', chunk, (f) => {
        const q = db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('kind', 'work').is('removed_at', null)
        return (f ? q.or(f) : q.in('production_job_id', chunk)).order('started_at', { ascending: true }).order('id').range(from, to)
      })
    )
    if (rows === null) return null
    for (const e of rows.map(entryFromRow)) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      work.push(e)
    }
  }
  // Each person's breaks and day clock around those days: the same entries job costing subtracts / trims by.
  const users = Array.from(new Set(work.map((e) => e.userId).filter((u): u is string => !!u)))
  const personEntries = new Map<string, TimeEntry[]>()
  if (users.length) {
    const starts = work.map((e) => Date.parse(e.startedAt))
    const ends = work.map((e) => Date.parse(e.endedAt ?? e.startedAt))
    const fromIso = new Date(Math.min(...starts) - DAY_MS).toISOString()
    const toIso = new Date(Math.max(...ends) + DAY_MS).toISOString()
    for (const chunk of chunks(users)) {
      const rows = await readPaged((from, to) =>
        db.from('time_entries').select(TIME_ENTRY_COLUMNS).in('kind', ['break', 'shift']).is('removed_at', null).in('user_id', chunk).gte('started_at', fromIso).lte('started_at', toIso).order('started_at', { ascending: true }).order('id').range(from, to)
      )
      if (rows === null) return null
      for (const e of rows.map(entryFromRow)) {
        if (!e.userId) continue
        const list = personEntries.get(e.userId) ?? []
        list.push(e)
        personEntries.set(e.userId, list)
      }
    }
  }
  const stopIds = Array.from(new Set(work.flatMap((e) => entryStops(e).map((st) => st.workOrderId)).filter((w): w is string => !!w)))
  const stopTrade = new Map<string, string | null>()
  for (const chunk of chunks(stopIds)) {
    const { data, error } = await db.from('work_orders').select('id, trade').in('id', chunk)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ id: string; trade: string | null }>) stopTrade.set(r.id, r.trade ?? null)
  }
  let jobTypes = opts.jobTypes
  if (!jobTypes) {
    const m = new Map<string, string | null>()
    for (const chunk of chunks(ids)) {
      const { data, error } = await db.from('production_jobs').select('id, job_type').in('id', chunk)
      if (error) throw error
      for (const r of (data ?? []) as Array<{ id: string; job_type: string | null }>) m.set(r.id, r.job_type ?? null)
    }
    jobTypes = m
  }
  const subIds = Array.from(new Set(work.map((e) => e.subId).filter((s): s is string => !!s)))
  const crewNames = new Map<string, string>()
  for (const chunk of chunks(subIds)) {
    const { data, error } = await db.from('sub_contractors').select('id, company_name').in('id', chunk)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ id: string; company_name: string | null }>) crewNames.set(r.id, r.company_name?.trim() || 'Crew')
  }
  const names = await loadAnyNames(admin, orgId, users)
  // Grouped once: a long list of jobs never scans the whole clock for each one.
  const workByJob = new Map<string, TimeEntry[]>()
  for (const e of work) {
    for (const jobId of Array.from(new Set(entryStops(e).map((st) => st.jobId)))) {
      if (!jobId) continue
      const list = workByJob.get(jobId)
      if (list) list.push(e)
      else workByJob.set(jobId, [e])
    }
  }
  const byJob = new Map<string, JobLaborSummary>()
  for (const id of ids) {
    const jt = jobTypes.get(id) ?? null
    byJob.set(
      id,
      summarizeJobLabor({
        jobWork: workByJob.get(id) ?? [],
        jobId: id,
        personEntries,
        names,
        timeZone: config.timeZone,
        dayFirst: config.settings.dayFirst,
        tradeOfStop: (w) => stopTrade.get(w) ?? null,
        jobTrade: jt && jt !== MIXED_JOB_TYPE ? jt : null,
        tradeLabel: (slug) => tradeLabel(slug, trades),
      })
    )
  }
  // "Flag job starts away from the lot" (office only): one note per start (people clocked in by the same tap together), per lot it was on.
  const startFlags = new Map<string, StartFlagNote[]>()
  for (const e of work) {
    if (!e.startFlag) continue
    for (const st of entryStops(e)) {
      if (!st.jobId || !ids.includes(st.jobId)) continue
      const list = startFlags.get(st.jobId) ?? []
      const same = list.find((n) => n.startedAt === e.startedAt && n.flag === e.startFlag)
      const who = e.userId ? names.get(e.userId) ?? 'Someone' : 'Someone'
      if (same) {
        if (!same.people.includes(who)) same.people.push(who)
      } else list.push({ flag: e.startFlag, startedAt: e.startedAt, meters: e.startDistanceM ?? null, people: [who] })
      startFlags.set(st.jobId, list)
    }
  }
  return { byJob, crewNames, trades, startFlags, timeZone: config.timeZone }
}

export type StartFlagNote = { flag: StartFlag; startedAt: string; meters: number | null; people: string[] }

/** "Started away from the lot · Fri, Dec 19, 8:12 AM · 1.2 km away · Marcus, Dee" (company time zone). */
export function startFlagText(n: StartFlagNote, timeZone: string): string {
  const when = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(n.startedAt))
  const dist = n.meters == null ? null : n.meters >= 1000 ? `${Math.round(n.meters / 100) / 10} km away` : `${n.meters} m away`
  return [START_FLAG_LABELS[n.flag], when, dist, n.people.join(', ')].filter(Boolean).join(' · ')
}

// ---------------------------------------------------------------------------------------------------------------------
// One job (job page)
// ---------------------------------------------------------------------------------------------------------------------

export type JobLaborView = {
  ready: boolean
  people: Array<{ name: string; hours: number; days: number; onClockNow: boolean }>
  crewHours: number
  onSiteHours: number
  crewSize: number
  days: number
  openClocks: number
  workTypes: Array<{ label: string; hours: number; people: number }>
  crew: string | null
  estimate: LaborEstimate
  overHours: number | null
  pallets: { sold: number; used: number | null } | null
  hoursPerPallet: number | null
  money: { laborCost: number; unpricedNote: boolean; revenue: number; directCost: number; profitPerCrewHour: number | null } | null
  /** Office-only checks: "Started away from the lot" / "No location" per start, and "Finished fast" (lib/crew-flow.ts). */
  flags: string[]
}

/** The job page's Labor block. `withMoney` = reports:financials (dollars and the price-book estimate). */
export async function loadJobLaborView(admin: SupabaseClient, orgId: string, jobId: string, opts: { withMoney: boolean }): Promise<JobLaborView> {
  const db = orgDb(admin, orgId)
  const { data: job, error } = await db.from('production_jobs').select('id, job_type, estimated_hours, sale_amount, dealer_fee_amount').eq('id', jobId).maybeSingle()
  if (error) throw error
  const j = job as { id: string; job_type: string | null; estimated_hours: number | string | null; sale_amount: number | string | null; dealer_fee_amount: number | string | null } | null
  const empty: JobLaborView = { ready: false, people: [], crewHours: 0, onSiteHours: 0, crewSize: 0, days: 0, openClocks: 0, workTypes: [], crew: null, estimate: { hours: null, source: null, linesWithoutHours: 0 }, overHours: null, pallets: null, hoursPerPallet: null, money: null, flags: [] }
  if (!j) return empty
  const labor = await loadJobLabor(admin, orgId, [jobId], { jobTypes: new Map([[jobId, j.job_type]]) })
  if (!labor) return empty
  const s = labor.byJob.get(jobId)!
  const lines = opts.withMoney ? await loadSoldLaborLines(admin, orgId, [jobId]) : new Map<string, SoldLine[]>()
  const estimate = laborEstimate(num(j.estimated_hours), (lines.get(jobId) ?? []).map((l) => ({ qty: l.qty, hoursPerUnit: l.hoursPerUnit })))
  const pal = (await loadLotPallets(admin, orgId, [jobId])).get(jobId)
  const units = pal ? pal.used ?? (pal.sold > 0 ? pal.sold : null) : null
  let money: JobLaborView['money'] = null
  if (opts.withMoney) {
    const [ledger, facts, givenUp] = await Promise.all([loadJobCostLedger(admin, orgId, [jobId]), loadJobInvoiceFacts(admin, [jobId]), loadNotCollectedCents(admin, orgId, [jobId])])
    const entry = ledger.get(jobId)
    const clockLines = (entry?.lines ?? []).filter((l) => l.source === 'time_entries')
    const directCost = jobDirectCost(ledgerSummaryFor(ledger, jobId), j.dealer_fee_amount)
    const revenue = jobRevenueDollars(j.sale_amount, facts.get(jobId))
    money = {
      laborCost: Math.round(clockLines.reduce((t, l) => t + Number(l.amount || 0), 0) * 100) / 100,
      unpricedNote: clockLines.some((l) => /not costed/i.test(l.description)),
      revenue,
      directCost,
      profitPerCrewHour: profitPerCrewHour(revenue > 0 && costsEntered(ledgerSummaryFor(ledger, jobId).total) ? revenue - (givenUp.get(jobId) ?? 0) / 100 : null, directCost, s.crewSeconds),
    }
  }
  const flags = (labor.startFlags.get(jobId) ?? []).map((n) => startFlagText(n, labor.timeZone))
  // "Finished fast": hours per SCOPE pallet far below the company's average over the last 60 days (the labor report's own average).
  if (pal && pal.sold > 0 && s.crewSeconds > 0 && s.openClocks === 0) {
    const avg = await companyHoursPerPallet(admin, orgId, labor.timeZone).catch(() => null)
    if (avg && finishedFast({ crewSeconds: s.crewSeconds, scopePallets: pal.sold, avgHoursPerPallet: avg.hoursPerUnit, averageJobs: avg.jobs })) flags.push(fastText(s.crewSeconds, pal.sold, avg.hoursPerUnit))
  }
  return {
    ready: true,
    flags,
    people: s.people.map((p) => ({ name: p.name, hours: hoursOf(p.seconds), days: p.days, onClockNow: p.onClockNow })),
    crewHours: hoursOf(s.crewSeconds),
    onSiteHours: hoursOf(s.onSiteSeconds),
    crewSize: s.crewSize,
    days: s.days,
    openClocks: s.openClocks,
    workTypes: s.byWorkType.map((w) => ({ label: w.label, hours: hoursOf(w.seconds), people: w.people })),
    crew: s.crews[0] ? labor.crewNames.get(s.crews[0].subId) ?? null : null,
    estimate,
    overHours: hoursOverEstimate(s.crewSeconds, estimate.hours),
    pallets: pal ? { sold: pal.sold, used: pal.used } : null,
    hoursPerPallet: units && s.crewSeconds > 0 ? Math.round((s.crewSeconds / 3600 / units) * 100) / 100 : null,
    money,
  }
}

const fastText = (crewSeconds: number, scopePallets: number, avg: number | null) =>
  `Finished fast: ${Math.round((crewSeconds / 3600 / scopePallets) * 100) / 100} crew hours per scope pallet vs the company’s ${avg} — check the work`

/** The company's crew hours per pallet over the last 60 days (THE average, `averageHoursPerUnit`, via the labor report). */
async function companyHoursPerPallet(admin: SupabaseClient, orgId: string, timeZone: string, now = new Date()): Promise<{ hoursPerUnit: number | null; jobs: number }> {
  const to = localYmd(now.getTime(), timeZone)
  const from = localYmd(now.getTime() - 60 * DAY_MS, timeZone)
  const r = await loadLaborReport(admin, orgId, { from, to, unit: 'pallet' }, { withMoney: false })
  return { hoursPerUnit: r.average.hoursPerUnit, jobs: r.average.jobs }
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

type SoldLine = { itemId: string | null; qty: number; hoursPerUnit: number | null }

/** Sold lot-work lines (live, not the automatic small-order charge) with their item's crew hours per unit. Missing table = none. */
export async function loadSoldLaborLines(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Map<string, SoldLine[]>> {
  const out = new Map<string, SoldLine[]>()
  const db = orgDb(admin, orgId)
  type Raw = { job_id: string; item_id: string | null; qty: number | string; auto_kind?: string | null }
  const ids = Array.from(new Set(jobIds))
  const read = (cols: string) =>
    selectIn<Raw>(ids, (chunk, from, to) => db.from('lot_work_lines').select(cols).in('job_id', chunk).is('removed_at', null).order('id').range(from, to) as unknown as PromiseLike<{ data: Raw[] | null; error: { code?: string; message: string } | null }>)
  let raw: Raw[]
  try {
    raw = await read('job_id, item_id, qty, auto_kind').catch((e) => {
      if (!isMissingColumn(e as { code?: string; message?: string }, 'auto_kind')) throw e
      return read('job_id, item_id, qty')
    })
  } catch (e) {
    if (isMissingTable(e as { code?: string })) return out
    throw e
  }
  const lines = raw.filter((l) => !l.auto_kind)
  const itemIds = Array.from(new Set(lines.map((l) => l.item_id).filter((x): x is string => !!x)))
  const hours = new Map<string, number | null>()
  for (const chunk of chunks(itemIds)) {
    const { data, error } = await db.from('pricebook_items').select('id, labor_hours_per_unit').in('id', chunk)
    if (error) {
      if (isMissingColumn(error, 'labor_hours_per_unit')) break
      throw error
    }
    for (const r of (data ?? []) as Array<{ id: string; labor_hours_per_unit: number | string | null }>) hours.set(r.id, num(r.labor_hours_per_unit))
  }
  for (const l of lines) {
    const list = out.get(l.job_id) ?? []
    list.push({ itemId: l.item_id, qty: Number(l.qty), hoursPerUnit: l.item_id ? hours.get(l.item_id) ?? null : null })
    out.set(l.job_id, list)
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------------------------------

export type LaborReportFilters = {
  /** Company-local days, inclusive (YYYY-MM-DD). A job is in when any of its job time started in the range; its hours are the job's whole total. */
  from: string
  to: string
  crewId?: string | null
  leadUserId?: string | null
  development?: string | null
  builderId?: string | null
  /** Trade slug: only jobs with time of that work type, and their hours = that work type's hours only. */
  workType?: string | null
  /** 'pallet' (pallets used, else sold) or a price-book item id (its sold quantity). */
  unit?: string | null
  /** Averages count only jobs whose actual pallets were entered. */
  actualOnly?: boolean
}

export type LaborReportRow = {
  jobId: string
  jobNumber: string | null
  address: string | null
  development: string | null
  builder: string | null
  crew: string | null
  crewSize: number
  crewHours: number
  onSiteHours: number
  people: string
  estHours: number | null
  overHours: number | null
  units: number | null
  unitSource: UnitSource | null
  hoursPerUnit: number | null
  workTypes: string
  laborCost?: number
  revenue?: number
  profitPerCrewHour?: number | null
  /** Office-only checks: started away from the lot / no location / finished fast (lib/crew-flow.ts). */
  flags: string[]
}

export type LaborReport = {
  ready: boolean
  timeZone: string
  rows: LaborReportRow[]
  average: UnitAverage
  unitLabel: string
  byWorkType: Array<{ label: string; jobs: number; crewHours: number }>
  options: { crews: Array<{ id: string; name: string }>; leads: Array<{ id: string; name: string }>; developments: string[]; builders: Array<{ id: string; name: string }>; workTypes: Array<{ slug: string; label: string }>; units: Array<{ id: string; label: string }> }
  /** Hit the job cap: the newest jobs are shown. */
  capped: boolean
}

export const LABOR_REPORT_MAX_JOBS = 1000

type JobRow = { id: string; job_number: string | null; address_text: string | null; status: string | null; job_type: string | null; customer_id: string | null; property_id: string | null; estimated_hours: number | string | null; sale_amount: number | string | null; dealer_fee_amount: number | string | null }

export async function loadLaborReport(admin: SupabaseClient, orgId: string, f: LaborReportFilters, opts: { withMoney: boolean }): Promise<LaborReport> {
  const db = orgDb(admin, orgId)
  const config = await loadClockConfig(admin, orgId)
  const tz = config.timeZone
  const trades = await loadOrgTrades(admin, orgId)
  const unitKey = f.unit && f.unit !== 'pallet' ? f.unit : 'pallet'
  const blank: LaborReport = {
    ready: false,
    timeZone: tz,
    rows: [],
    average: averageHoursPerUnit([]),
    unitLabel: 'pallet',
    byWorkType: [],
    options: { crews: [], leads: [], developments: [], builders: [], workTypes: trades.filter((t) => t.active).map((t) => ({ slug: t.slug, label: t.label })), units: [{ id: 'pallet', label: 'Pallets' }] },
    capped: false,
  }
  const start = localTimeToInstant(f.from, '00:00', tz)
  const endDay = localTimeToInstant(f.to, '00:00', tz)
  if (!start || !endDay) return blank
  // The end is the start of the day AFTER `to` (a 23 h / 25 h clock-change day stays exact).
  const nextDay = new Date(Date.parse(`${f.to}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10)
  const end = localTimeToInstant(nextDay, '00:00', tz) ?? new Date(endDay.getTime() + DAY_MS)
  const tapped = await readPaged((from, to) =>
    db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('kind', 'work').is('removed_at', null).not('production_job_id', 'is', null).gte('started_at', start.toISOString()).lt('started_at', end.toISOString()).order('started_at', { ascending: false }).order('id').range(from, to)
  )
  if (tapped === null) return blank
  // Every lot of a "several lots" entry is a job with time in the range (newest first, as before).
  const allIds = Array.from(new Set(tapped.flatMap((r) => entryStops(entryFromRow(r)).map((st) => st.jobId)).filter((j): j is string => !!j)))
  // Cancelled jobs are dropped first, then the newest LABOR_REPORT_MAX_JOBS kept (order = newest job time first).
  const byId = new Map<string, JobRow>()
  for (const chunk of chunks(allIds)) {
    const { data, error } = await db.from('production_jobs').select('id, job_number, address_text, status, job_type, customer_id, property_id, estimated_hours, sale_amount, dealer_fee_amount').in('id', chunk)
    if (error) throw error
    for (const j of (data ?? []) as JobRow[]) if (j.status !== 'cancelled') byId.set(j.id, j)
  }
  const live = allIds.map((id) => byId.get(id)).filter((j): j is JobRow => !!j)
  const capped = live.length > LABOR_REPORT_MAX_JOBS
  const jobs = live.slice(0, LABOR_REPORT_MAX_JOBS)
  const ids = jobs.map((j) => j.id)
  const labor = await loadJobLabor(admin, orgId, ids, { jobTypes: new Map(jobs.map((j) => [j.id, j.job_type])), trades })
  if (!labor) return blank
  // Lot facts: development (the property's community) and builder (the property's owner, else the job's customer).
  const propIds = Array.from(new Set(jobs.map((j) => j.property_id).filter((p): p is string => !!p)))
  const props = new Map<string, { community: string | null; customer_id: string | null }>()
  for (const chunk of chunks(propIds)) {
    const { data, error } = await db.from('properties').select('id, community, customer_id').in('id', chunk)
    if (error) {
      if (isMissingColumn(error, 'community') || isMissingTable(error)) break
      throw error
    }
    for (const r of (data ?? []) as Array<{ id: string; community: string | null; customer_id: string | null }>) props.set(r.id, { community: r.community?.trim() || null, customer_id: r.customer_id })
  }
  const builderOf = (j: JobRow) => (j.property_id ? props.get(j.property_id)?.customer_id : null) ?? j.customer_id
  const customerIds = Array.from(new Set(jobs.map(builderOf).filter((c): c is string => !!c)))
  const customerNames = new Map<string, string>()
  for (const chunk of chunks(customerIds)) {
    const { data, error } = await db.from('customers').select('id, name').in('id', chunk)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ id: string; name: string | null }>) customerNames.set(r.id, r.name?.trim() || 'Customer')
  }
  // Crew leads (crew_members.is_lead) of every crew that worked these jobs.
  const crewIds = Array.from(labor.crewNames.keys())
  const leadsByCrew = new Map<string, string[]>()
  for (const chunk of chunks(crewIds)) {
    const { data, error } = await db.from('crew_members').select('sub_id, user_id, is_lead').in('sub_id', chunk).eq('is_lead', true)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ sub_id: string; user_id: string }>) {
      const list = leadsByCrew.get(r.sub_id) ?? []
      list.push(r.user_id)
      leadsByCrew.set(r.sub_id, list)
    }
  }
  const leadNames = await loadAnyNames(admin, orgId, Array.from(leadsByCrew.values()).flat())
  const pallets = await loadLotPallets(admin, orgId, ids)
  const soldLines = opts.withMoney || unitKey !== 'pallet' ? await loadSoldLaborLines(admin, orgId, ids) : new Map<string, SoldLine[]>()
  const itemIds = Array.from(new Set(Array.from(soldLines.values()).flat().map((l) => l.itemId).filter((x): x is string => !!x)))
  const itemNames = new Map<string, string>()
  for (const chunk of chunks(itemIds)) {
    const { data, error } = await db.from('pricebook_items').select('id, name').in('id', chunk)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ id: string; name: string | null }>) itemNames.set(r.id, r.name?.trim() || 'Item')
  }
  let ledger: Awaited<ReturnType<typeof loadJobCostLedger>> | null = null
  let facts: Awaited<ReturnType<typeof loadJobInvoiceFacts>> | null = null
  let givenUp: Map<string, number> | null = null
  if (opts.withMoney && ids.length) [ledger, facts, givenUp] = await Promise.all([loadJobCostLedger(admin, orgId, ids), loadJobInvoiceFacts(admin, ids), loadNotCollectedCents(admin, orgId, ids)])

  const rows: LaborReportRow[] = []
  const unitJobs: Parameters<typeof averageHoursPerUnit>[0][number][] = []
  const typeTotals = new Map<string, { label: string; jobs: number; seconds: number }>()
  for (const j of jobs) {
    const s = labor.byJob.get(j.id)!
    const mainCrew = s.crews[0]?.subId ?? null
    const prop = j.property_id ? props.get(j.property_id) : undefined
    const builderId = builderOf(j)
    if (f.development && (prop?.community ?? null) !== f.development) continue
    if (f.builderId && builderId !== f.builderId) continue
    // Crew / crew lead / work type filters count ONLY the matching hours on the job (hours attributed per crew the tap was filed
    // under, and per work type): a job two crews worked shows just the filtered crew's hours. Without them, the whole job.
    const subs = crewFilter(f, crewIds, leadsByCrew)
    const filtered = subs !== null || !!f.workType
    const cells = s.cells.filter((c) => (subs === null || (c.subId !== null && subs.has(c.subId))) && (!f.workType || c.trade === f.workType))
    if (filtered && cells.length === 0) continue
    const seconds = filtered ? cells.reduce((t, c) => t + c.seconds, 0) : s.crewSeconds
    const size = filtered ? peopleIn(cells) : s.crewSize
    // The row's crew: the matching crew with the most hours (the job's main crew without a filter). The by-crew average uses it.
    const rowCrew = filtered ? topCrew(cells) : mainCrew
    for (const w of s.byWorkType) {
      const k = w.trade ?? ''
      const t = typeTotals.get(k) ?? { label: w.label, jobs: 0, seconds: 0 }
      t.jobs++
      t.seconds += w.seconds
      typeTotals.set(k, t)
    }
    let units: number | null = null
    let unitSource: UnitSource | null = null
    if (unitKey === 'pallet') {
      const p = pallets.get(j.id)
      if (p?.used != null) [units, unitSource] = [p.used, 'used']
      else if (p && p.sold > 0) [units, unitSource] = [p.sold, 'sold']
    } else {
      const q = (soldLines.get(j.id) ?? []).filter((l) => l.itemId === unitKey).reduce((t, l) => t + l.qty, 0)
      if (q > 0) [units, unitSource] = [q, 'sold']
    }
    const estimate = laborEstimate(num(j.estimated_hours), opts.withMoney ? (soldLines.get(j.id) ?? []).map((l) => ({ qty: l.qty, hoursPerUnit: l.hoursPerUnit })) : [])
    const row: LaborReportRow = {
      jobId: j.id,
      jobNumber: j.job_number,
      address: j.address_text,
      development: prop?.community ?? null,
      builder: builderId ? customerNames.get(builderId) ?? null : null,
      crew: rowCrew ? labor.crewNames.get(rowCrew) ?? null : null,
      crewSize: size,
      crewHours: hoursOf(seconds),
      onSiteHours: hoursOf(s.onSiteSeconds),
      people: s.people.filter((p) => p.seconds > 0).map((p) => `${p.name} ${hoursOf(p.seconds)} h`).join(', '),
      // The estimate is for the whole job: compared only when the row is the whole job.
      estHours: filtered ? null : estimate.hours,
      overHours: filtered ? null : hoursOverEstimate(seconds, estimate.hours),
      units,
      unitSource,
      hoursPerUnit: units && seconds > 0 ? Math.round((seconds / 3600 / units) * 100) / 100 : null,
      workTypes: s.byWorkType.map((w) => `${w.label} ${hoursOf(w.seconds)} h`).join(', '),
      flags: Array.from(new Set((labor.startFlags.get(j.id) ?? []).map((n) => START_FLAG_LABELS[n.flag]))),
    }
    if (opts.withMoney && ledger && facts) {
      const clock = (ledger.get(j.id)?.lines ?? []).filter((l) => l.source === 'time_entries')
      const direct = jobDirectCost(ledgerSummaryFor(ledger, j.id), j.dealer_fee_amount)
      const revenue = jobRevenueDollars(j.sale_amount, facts.get(j.id))
      row.laborCost = Math.round(clock.reduce((t, l) => t + Number(l.amount || 0), 0) * 100) / 100
      row.revenue = revenue
      row.profitPerCrewHour = profitPerCrewHour(revenue > 0 && costsEntered(ledgerSummaryFor(ledger, j.id).total) ? revenue - (givenUp?.get(j.id) ?? 0) / 100 : null, direct, s.crewSeconds)
    }
    rows.push(row)
    unitJobs.push({ jobId: j.id, crewSeconds: seconds, crewSize: size, units, unitSource, crewKey: rowCrew, crewName: row.crew })
  }
  const unitLabel = unitKey === 'pallet' ? 'pallet' : itemNames.get(unitKey) ?? 'unit'
  const average = averageHoursPerUnit(unitJobs, { actualOnly: unitKey === 'pallet' && f.actualOnly === true })
  // "Finished fast" against this report's own pallet average (scope pallets = sold; never while a clock still runs on the job).
  if (unitKey === 'pallet') {
    for (const row of rows) {
      const s = labor.byJob.get(row.jobId)
      const sold = pallets.get(row.jobId)?.sold ?? 0
      if (s && finishedFast({ crewSeconds: row.crewHours * 3600, scopePallets: sold, avgHoursPerPallet: average.hoursPerUnit, averageJobs: average.jobs, running: s.openClocks > 0 })) row.flags.push('Finished fast')
    }
  }
  return {
    ready: true,
    timeZone: tz,
    rows,
    average,
    unitLabel,
    byWorkType: Array.from(typeTotals.values()).map((t) => ({ label: t.label, jobs: t.jobs, crewHours: hoursOf(t.seconds) })).sort((a, b) => b.crewHours - a.crewHours),
    options: {
      crews: crewIds.map((id) => ({ id, name: labor.crewNames.get(id)! })).sort((a, b) => a.name.localeCompare(b.name)),
      leads: Array.from(new Set(Array.from(leadsByCrew.values()).flat())).map((id) => ({ id, name: leadNames.get(id) ?? 'Unknown person' })).sort((a, b) => a.name.localeCompare(b.name)),
      developments: Array.from(new Set(Array.from(props.values()).map((p) => p.community).filter((c): c is string => !!c))).sort(),
      builders: customerIds.map((id) => ({ id, name: customerNames.get(id)! })).sort((a, b) => a.name.localeCompare(b.name)),
      workTypes: trades.filter((t) => t.active).map((t) => ({ slug: t.slug, label: t.label })),
      units: [{ id: 'pallet', label: 'Pallets' }, ...itemIds.map((id) => ({ id, label: itemNames.get(id)! })).sort((a, b) => a.label.localeCompare(b.label))],
    },
    capped,
  }
}

/** The crews a crew / crew-lead filter allows (both = the crew, if that lead leads it); null = no crew filter. */
function crewFilter(f: LaborReportFilters, crewIds: readonly string[], leadsByCrew: ReadonlyMap<string, string[]>): Set<string> | null {
  if (!f.crewId && !f.leadUserId) return null
  let set = new Set(f.crewId ? [f.crewId] : crewIds)
  if (f.leadUserId) set = new Set(Array.from(set).filter((id) => (leadsByCrew.get(id) ?? []).includes(f.leadUserId!)))
  return set
}

/** Distinct people with time in the matching crew / work type cells. */
function peopleIn(cells: readonly JobLaborSummary['cells'][number][]): number {
  return new Set(cells.flatMap((c) => c.userIds)).size
}

function topCrew(cells: readonly JobLaborSummary['cells'][number][]): string | null {
  const by = new Map<string, number>()
  for (const c of cells) if (c.subId) by.set(c.subId, (by.get(c.subId) ?? 0) + c.seconds)
  let best: string | null = null
  by.forEach((sec, id) => {
    if (best === null || sec > (by.get(best) ?? 0) || (sec === by.get(best) && id < best)) best = id
  })
  return best
}

/** CSV of the report rows (money columns only when present). */
export function laborReportCsv(r: LaborReport, withMoney: boolean): string {
  const { columns, rows } = laborReportTable(r, withMoney)
  const note = laborCapNote(r)
  return [columns.map((c) => c.label), ...rows, ...(note ? [[note]] : [])].map((row) => row.map((v) => excelCsvCell(v)).join(',')).join('\n') + '\n'
}

/** A file cut at the job limit says so, CSV and Excel alike. */
export const laborCapNote = (r: Pick<LaborReport, 'capped'>): string | null => (r.capped ? 'Showing the newest 1,000 jobs.' : null)

/** The one list of the labor report's file columns and rows: the CSV and the Excel sheet are both made from it. */
export function laborReportTable(r: LaborReport, withMoney: boolean): { columns: { label: string; type: 'text' | 'number' | 'money' }[]; rows: Array<Array<string | number | null | undefined>> } {
  const text = (label: string) => ({ label, type: 'text' as const })
  const num = (label: string) => ({ label, type: 'number' as const })
  const money = (label: string) => ({ label, type: 'money' as const })
  const columns: { label: string; type: 'text' | 'number' | 'money' }[] = [text('Job'), text('Address'), text('Development'), text('Builder'), text('Crew'), num('Crew size'), num('Crew hours'), num('On-site hours'), num('Est. hours'), num('Over (+) / under (-) hours'), num(`Units (${r.unitLabel})`), text('Units from'), num('Hours per unit'), text('Work types'), text('People'), text('Checks')]
  if (withMoney) columns.push(money('Crew labor cost'), money('Revenue'), money('Profit before commission per crew hour'))
  const rows = r.rows.map((x) => {
    const row: Array<string | number | null | undefined> = [x.jobNumber, x.address, x.development, x.builder, x.crew, x.crewSize, x.crewHours, x.onSiteHours, x.estHours, x.overHours, x.units, x.unitSource === 'used' ? 'Actual' : x.unitSource === 'sold' ? 'Scope' : '', x.hoursPerUnit, x.workTypes, x.people, (x.flags ?? []).join('; ')]
    if (withMoney) row.push(x.laborCost, x.revenue, x.profitPerCrewHour)
    return row
  })
  return { columns, rows }
}
