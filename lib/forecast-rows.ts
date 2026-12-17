/**
 * Reports -> Forecast: the ONE definition of every pipeline row. The forecast route (counts and money) and the list a row opens
 * (`GET /api/reports/forecast/ids`, read by the Opportunities list and the job board) both call {@link loadForecastRows}, so a row can
 * never count one set of deals and open another.
 *
 *   Retail      retail_signed (jobs) · retail_contract_sent · retail_ran_pending · retail_scheduled   (deals)
 *   Insurance   ins_<claim stage> (deals and jobs; the header `insurance` = all of them)
 *   Commercial  commercial_signed (jobs) · commercial_contract_sent · commercial_ran_pending · commercial_scheduled
 *
 * Rules (probabilities are unchanged from the original forecast):
 *  - Commercial = work category `commercial` (a job's own category, else its customer's; a deal follows its customer, else its lead).
 *    Only while that category is ACTIVE for the company; commercial work is taken OUT of retail and insurance so nothing counts twice.
 *    A commercial deal of ANY source (insurance included) is counted in the four commercial rows at the retail stage rules.
 *  - A signed job counts when its status is any sold status (`SOLD_JOB_STATUSES`: everything but cancelled, collected included) and
 *    its sale date falls in the period (company calendar days).
 *  - A deal that has ANY production job (any status, any source) is already a sale: it is never counted again as pipeline.
 *  - An insurance deal counts only with a real claim stage (insurance_stage set). NULL = an insurance lead, nothing signed: not forecast.
 *    (An insurance JOB with no stage still reads as the first stage: a job exists because a sale agreement was signed.)
 *  - Rows count distinct deals (a deal with two projects or two appointments is one).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { effectiveCategory } from '@/lib/categories'
import { loadOrgCategories } from '@/lib/categories-db'
import { customerCategoryMap } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { chunks } from '@/lib/id-chunks'
import { CANCELLED_JOB_STATUS, SOLD_JOB_STATUSES } from '@/lib/job-status'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { localInstant } from '@/lib/payroll-week-schedule'
import { OPEN_DEAL_STATUSES, dealIsOpen } from '@/lib/pipeline-stage'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

import {
  COMMERCIAL_CATEGORY,
  DEAL_STEPS,
  DEAL_STEP_LABEL,
  INSURANCE_ALL_KEY,
  INSURANCE_ROW_PREFIX,
  dealRowKey,
  insuranceRowKey,
  type DealStep,
  type ForecastBucket,
  type ForecastPeriod,
} from '@/lib/forecast-row-keys'

export * from '@/lib/forecast-row-keys'

// ── Probabilities (unchanged) ──────────────────────────────────────────────────────────────────────────────────────
export const INSURANCE_STAGE_PROBABILITY: Record<string, number> = {
  contingency_signed: 0.35,
  claim_filed: 0.5,
  claim_approved: 0.88,
  acv_received: 0.95,
  job_complete: 0.95,
  depreciation_filed: 0.82,
  depreciation_received: 1.0,
  supplements_filed: 0.55,
  fully_collected: 1.0,
}
export const RETAIL_STAGE_PROBABILITY = { scheduled_inspection: 0.2, inspection_ran: 0.35, contract_sent: 0.65, won: 0.95 } as const

const DEAL_STEP_PROBABILITY: Record<DealStep, number> = {
  signed: RETAIL_STAGE_PROBABILITY.won,
  contract_sent: RETAIL_STAGE_PROBABILITY.contract_sent,
  ran_pending: RETAIL_STAGE_PROBABILITY.inspection_ran,
  scheduled: RETAIL_STAGE_PROBABILITY.scheduled_inspection,
}
const ACV_LOCKED_STAGES = ['acv_received', 'job_complete', 'depreciation_filed', 'depreciation_received', 'supplements_filed', 'fully_collected']

// ── Period (company calendar) ──────────────────────────────────────────────────────────────────────────────────────
export type ForecastBounds = { startYmd: string; endYmd: string; label: string }

function lastDayOfMonth(y: number, m1: number): number {
  return new Date(Date.UTC(y, m1, 0)).getUTCDate()
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

/** The period's first and last calendar day on the COMPANY's clock (`todayYmd` = today there), never a UTC slice. */
export function forecastBounds(period: ForecastPeriod, todayYmd: string): ForecastBounds {
  const y = Number(todayYmd.slice(0, 4))
  const m = Number(todayYmd.slice(5, 7))
  if (period === 'month') {
    const label = `${MONTHS[m - 1]} ${y}`
    return { startYmd: `${y}-${pad(m)}-01`, endYmd: `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`, label }
  }
  if (period === 'year') return { startYmd: `${y}-01-01`, endYmd: `${y}-12-31`, label: String(y) }
  const q = Math.floor((m - 1) / 3)
  const endM = q * 3 + 3
  return { startYmd: `${y}-${pad(q * 3 + 1)}-01`, endYmd: `${y}-${pad(endM)}-${pad(lastDayOfMonth(y, endM))}`, label: `Q${q + 1} ${y}` }
}

// ── Records ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ForecastJob = {
  id: string
  project_id: string | null
  opportunity_id: string | null
  status: string
  job_source: string | null
  sale_amount: number | null
  sale_date: string | null
  insurance_stage: string | null
  acv_amount: number | null
  depreciation_amount: number | null
  supplement_amount: number | null
  category: string | null // effective: the job's own, else its customer's
}
export type ForecastDeal = {
  id: string
  status: string | null
  job_source: string | null
  insurance_stage: string | null
  estimated_value: number | null
  inspection_outcome: string | null
  category: string | null // its customer's, else its lead's
  hasJob: boolean
}
export type ForecastInputs = {
  commercialOn: boolean
  bounds: ForecastBounds
  jobs: ForecastJob[] // every job incl. cancelled (cancelled never counts as a sale but still means "this deal has a job")
  deals: ForecastDeal[] // every deal that can be in a row
  contractSentDealIds: ReadonlySet<string> // deals with a project whose contract was sent
  scheduledDealIds: ReadonlySet<string> // deals with an inspection booked from now to the period's end
  /** Booked inspections that belong to no deal record (a lead's first appointment): counted and valued, but there is no deal to open. */
  unlinkedScheduled?: number
}
export type ForecastRow = { key: string; jobs: ForecastJob[]; deals: ForecastDeal[]; unlinkedAppointments?: number }
export type ForecastRows = Map<string, ForecastRow>

const isCommercial = (on: boolean, category: string | null) => on && category === COMMERCIAL_CATEGORY

/** PURE: every row's members. The route's numbers and the list a row opens both come from here. */
export function buildForecastRows(inp: ForecastInputs): ForecastRows {
  const rows: ForecastRows = new Map()
  const row = (key: string): ForecastRow => {
    let r = rows.get(key)
    if (!r) rows.set(key, (r = { key, jobs: [], deals: [] }))
    return r
  }
  for (const b of ['retail', 'commercial'] as const) for (const s of DEAL_STEPS) row(dealRowKey(b, s))
  const sold = new Set<string>(SOLD_JOB_STATUSES)

  for (const j of inp.jobs) {
    if (j.status === CANCELLED_JOB_STATUS) continue
    const commercial = isCommercial(inp.commercialOn, j.category)
    // Signed / active: a sold job with its sale date in the period.
    if (sold.has(j.status) && j.sale_date && j.sale_date >= inp.bounds.startYmd && j.sale_date <= inp.bounds.endYmd) {
      if (commercial) row(dealRowKey('commercial', 'signed')).jobs.push(j)
      else if (j.job_source === 'retail') row(dealRowKey('retail', 'signed')).jobs.push(j)
    }
    // Insurance job still in the claim (not collected / cancelled): by its stage (no stage = the first). A COMMERCIAL insurance job
    // is not counted here on purpose (the original company has none): it is in commercial_signed when its sale date is in the period, and is not
    // otherwise forecast by claim progress; the claim stage probabilities are the insurance card's.
    if (!commercial && j.job_source === 'insurance' && j.status !== 'collected') {
      const stage = j.insurance_stage || 'contingency_signed'
      row(insuranceRowKey(stage)).jobs.push(j)
    }
  }

  for (const d of inp.deals) {
    if (d.hasJob) continue // already a sale (its job is counted above); never pipeline again
    const commercial = isCommercial(inp.commercialOn, d.category)
    const bucket: ForecastBucket = commercial ? 'commercial' : 'retail'
    const open = dealIsOpen(d.status)
    if (d.job_source === 'insurance' && !commercial) {
      if ((open || d.status === 'won') && d.insurance_stage) row(insuranceRowKey(d.insurance_stage)).deals.push(d)
      continue
    }
    if (inp.contractSentDealIds.has(d.id) && open) row(dealRowKey(bucket, 'contract_sent')).deals.push(d)
    if (d.status === 'in_progress' && !d.inspection_outcome) row(dealRowKey(bucket, 'ran_pending')).deals.push(d)
    // Only OPEN deals: a won deal is already a sale (its job counts) and a lost deal is not pipeline. (The old rule counted booked
    // inspections of won and lost deals too.)
    if (inp.scheduledDealIds.has(d.id) && open) row(dealRowKey(bucket, 'scheduled')).deals.push(d)
  }
  // Booked inspections with no deal record keep counting as before (retail: no deal means no category), as a count-only line.
  if (inp.unlinkedScheduled && inp.unlinkedScheduled > 0) row(dealRowKey('retail', 'scheduled')).unlinkedAppointments = inp.unlinkedScheduled
  return rows
}

/** The deals (opportunity ids) a row stands for. A job counts as the deal it came from; `unlinkedJobs` have no deal record to open. */
export function rowListIds(rows: ForecastRows, key: string): { jobIds: string[]; dealIds: string[]; unlinkedJobs: number; unlinkedAppointments: number } {
  const members = (k: string) => rows.get(k) ?? { key: k, jobs: [], deals: [] }
  const picked = key === INSURANCE_ALL_KEY ? Array.from(rows.values()).filter((r) => r.key.startsWith(INSURANCE_ROW_PREFIX)) : [members(key)]
  const jobIds = new Set<string>()
  const dealIds = new Set<string>()
  let unlinked = 0
  let unlinkedAppointments = 0
  for (const r of picked) {
    unlinkedAppointments += r.unlinkedAppointments ?? 0
    for (const j of r.jobs) {
      jobIds.add(j.id)
      if (j.opportunity_id) dealIds.add(j.opportunity_id)
      else unlinked++
    }
    for (const d of r.deals) dealIds.add(d.id)
  }
  return { jobIds: Array.from(jobIds), dealIds: Array.from(dealIds), unlinkedJobs: unlinked, unlinkedAppointments }
}

// ── Money (probabilities unchanged) ────────────────────────────────────────────────────────────────────────────────
export type RowMoney = { count: number; expectedRevenue: number; lockedRevenue: number }

export function dealStepMoney(step: DealStep, r: ForecastRow, avgDealValue: number): RowMoney {
  if (step === 'signed') {
    const locked = r.jobs.reduce((s, j) => s + (j.sale_amount || avgDealValue), 0)
    return { count: r.jobs.length, expectedRevenue: locked, lockedRevenue: locked }
  }
  const n = r.deals.length + (r.unlinkedAppointments ?? 0)
  return { count: n, expectedRevenue: n * avgDealValue * DEAL_STEP_PROBABILITY[step], lockedRevenue: 0 }
}

export function insuranceStageMoney(stage: string, r: ForecastRow, avgDealValue: number): RowMoney {
  const prob = INSURANCE_STAGE_PROBABILITY[stage] ?? 0.35
  let expected = 0
  let locked = 0
  for (const d of r.deals) {
    const value = d.estimated_value && d.estimated_value > 0 ? d.estimated_value : avgDealValue
    expected += value * prob
  }
  for (const j of r.jobs) {
    const totalExpected = (j.acv_amount || 0) + (j.depreciation_amount || 0) + (j.supplement_amount || 0)
    const jobValue = totalExpected > 0 ? totalExpected : j.sale_amount || avgDealValue
    const acvLocked = ACV_LOCKED_STAGES.includes(stage)
    const lockedAmount = acvLocked ? j.acv_amount || 0 : 0
    const pending = acvLocked ? ((j.depreciation_amount || 0) + (j.supplement_amount || 0)) * prob : jobValue * prob
    expected += lockedAmount + pending
    locked += lockedAmount
  }
  return { count: r.deals.length + r.jobs.length, expectedRevenue: expected, lockedRevenue: locked }
}

// ── Loading ────────────────────────────────────────────────────────────────────────────────────────────────────────
type Admin = SupabaseClient

async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await read(from, from + 999)
    if (error) throw Object.assign(new Error(`forecast: ${error.message}`), { code: error.code })
    out.push(...(data ?? []))
    if ((data ?? []).length < 1000) break
  }
  return out
}

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (const chunk of chunks(Array.from(new Set(ids)))) {
    const { data, error } = await read(chunk)
    if (error) throw Object.assign(new Error(`forecast: ${error.message}`), { code: error.code })
    out.push(...(data ?? []))
  }
  return out
}

const JOB_COLS = 'id, project_id, customer_id, status, job_source, sale_amount, sale_date, insurance_stage, acv_amount, depreciation_amount, supplement_amount'

/** Reads everything the rows need (company-scoped, paged, chunked) and builds them. Throws on a failed read: never a short list. */
export async function loadForecastRows(
  admin: Admin,
  orgId: string,
  period: ForecastPeriod,
  now: Date = new Date()
): Promise<{ rows: ForecastRows; bounds: ForecastBounds; commercialOn: boolean; timeZone: string; todayYmd: string }> {
  const db = orgDb(admin, orgId)
  const timeZone = await loadOrgTimeZone(admin, orgId)
  const todayYmd = ymdInZone(now, timeZone)
  const bounds = forecastBounds(period, todayYmd)
  const categories = await loadOrgCategories(admin, orgId)
  const commercialOn = categories.some((c) => c.slug === COMMERCIAL_CATEGORY && c.active)

  // Jobs: every one (the ones with a cancelled status only mark "this deal has a job").
  let jobCategoryOn = true
  let rawJobs: Array<Record<string, unknown>>
  try {
    rawJobs = await pageAll((a, b) => db.from('production_jobs').select(`${JOB_COLS}, category`).order('id').range(a, b))
  } catch (e) {
    if (!isMissingColumn(e as { code?: string; message?: string }, 'category')) throw e
    jobCategoryOn = false
    rawJobs = await pageAll((a, b) => db.from('production_jobs').select(JOB_COLS).order('id').range(a, b))
  }

  // Projects: the deal behind each job, and the deals whose contract has gone out.
  const jobProjectIds = rawJobs.map((j) => j.project_id as string | null).filter((x): x is string => !!x)
  const projectOpp = new Map<string, string | null>()
  for (const p of await inChunks<{ id: string; opportunity_id: string | null }>(jobProjectIds, (c) => db.from('projects').select('id, opportunity_id').in('id', c))) projectOpp.set(p.id, p.opportunity_id)
  const sentProjects = await pageAll<{ id: string; opportunity_id: string | null }>((a, b) => db.from('projects').select('id, opportunity_id').not('contract_sent_at', 'is', null).order('id').range(a, b))
  const contractSentDealIds = new Set(sentProjects.map((p) => p.opportunity_id).filter((x): x is string => !!x))
  const dealIdsWithJob = new Set<string>()
  for (const j of rawJobs) {
    // A cancelled job does not make its deal a sale: a reopened deal whose only job was cancelled is pipeline again.
    if (j.status === CANCELLED_JOB_STATUS) continue
    const opp = j.project_id ? projectOpp.get(j.project_id as string) : null
    if (opp) dealIdsWithJob.add(opp)
  }

  // Inspections booked from now to the end of the period (company calendar day).
  const endExclusive = localInstant(addDaysYmd(bounds.endYmd, 1), '00:00', timeZone)
  const appts = await pageAll<{ id: string; opportunity_id: string | null }>((a, b) =>
    db.from('scheduled_appointments').select('id, opportunity_id').gte('scheduled_for', now.toISOString()).lt('scheduled_for', endExclusive.toISOString()).order('id').range(a, b)
  )
  const scheduledDealIds = new Set(appts.map((x) => x.opportunity_id).filter((x): x is string => !!x))
  const unlinkedScheduled = appts.filter((x) => !x.opportunity_id).length

  // Deals: open ones, insurance ones, and the ones behind a sent contract or a booked inspection.
  const DEAL_COLS = 'id, customer_id, lead_id, status, job_source, insurance_stage, estimated_value, inspection_outcome'
  type RawDeal = { id: string; customer_id: string | null; lead_id: string | null; status: string | null; job_source: string | null; insurance_stage: string | null; estimated_value: number | null; inspection_outcome: string | null }
  const dealMap = new Map<string, RawDeal>()
  for (const d of await pageAll<RawDeal>((a, b) => db.from('opportunities').select(DEAL_COLS).in('status', [...OPEN_DEAL_STATUSES]).order('id').range(a, b))) dealMap.set(d.id, d)
  for (const d of await pageAll<RawDeal>((a, b) => db.from('opportunities').select(DEAL_COLS).eq('job_source', 'insurance').eq('status', 'won').order('id').range(a, b))) dealMap.set(d.id, d)
  const missing = Array.from(scheduledDealIds).filter((id) => !dealMap.has(id))
  for (const d of await inChunks<RawDeal>(missing, (c) => db.from('opportunities').select(DEAL_COLS).in('id', c))) dealMap.set(d.id, d)

  // Categories (only when commercial is on: nothing else reads them).
  let customerCat = new Map<string, string | null>()
  const leadCat = new Map<string, string | null>()
  if (commercialOn) {
    const custIds = [...rawJobs.map((j) => j.customer_id as string | null), ...Array.from(dealMap.values()).map((d) => d.customer_id)].filter((x): x is string => !!x)
    customerCat = await customerCategoryMap(admin, orgId, custIds)
    const leadIds = Array.from(dealMap.values()).filter((d) => !d.customer_id && d.lead_id).map((d) => d.lead_id as string)
    try {
      for (const l of await inChunks<{ id: string; category: string | null }>(leadIds, (c) => db.from('leads').select('id, category').in('id', c))) leadCat.set(l.id, l.category || null)
    } catch (e) {
      // leads.category not there yet (migration pending): a deal with no customer reads as Not set; the customer category still applies.
      if (!isMissingColumn(e as { code?: string; message?: string }, 'category')) throw e
    }
  }

  const jobs: ForecastJob[] = rawJobs.map((j) => ({
    id: j.id as string,
    project_id: (j.project_id as string | null) ?? null,
    opportunity_id: j.project_id ? projectOpp.get(j.project_id as string) ?? null : null,
    status: String(j.status ?? ''),
    job_source: (j.job_source as string | null) ?? null,
    sale_amount: (j.sale_amount as number | null) ?? null,
    sale_date: j.sale_date ? String(j.sale_date).slice(0, 10) : null,
    insurance_stage: (j.insurance_stage as string | null) ?? null,
    acv_amount: (j.acv_amount as number | null) ?? null,
    depreciation_amount: (j.depreciation_amount as number | null) ?? null,
    supplement_amount: (j.supplement_amount as number | null) ?? null,
    category: commercialOn ? effectiveCategory(jobCategoryOn ? (j.category as string | null) : null, j.customer_id ? customerCat.get(j.customer_id as string) : null).slug : null,
  }))
  const deals: ForecastDeal[] = Array.from(dealMap.values()).map((d) => ({
    id: d.id,
    status: d.status,
    job_source: d.job_source,
    insurance_stage: d.insurance_stage,
    estimated_value: d.estimated_value,
    inspection_outcome: d.inspection_outcome,
    category: commercialOn ? (d.customer_id ? customerCat.get(d.customer_id) ?? null : d.lead_id ? leadCat.get(d.lead_id) ?? null : null) : null,
    hasJob: dealIdsWithJob.has(d.id),
  }))

  return { rows: buildForecastRows({ commercialOn, bounds, jobs, deals, contractSentDealIds, scheduledDealIds, unlinkedScheduled }), bounds, commercialOn, timeZone, todayYmd }
}
