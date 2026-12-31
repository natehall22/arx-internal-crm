import type { SupabaseClient } from '@supabase/supabase-js'

import { enrichJobsWithCategory } from '@/lib/categories-db'
import { filterJobsForPerson } from '@/lib/closer-scope'
import { hasFinancials } from '@/lib/financials-access'
import { attachBoardCatchUps, selectJobsWithOwner } from '@/lib/job-catch-up-db'
import { enrichJobsWithCostLedger } from '@/lib/job-cost-ledger'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import { enrichJobsWithTrades } from '@/lib/job-trades-db'
import { enrichJobsWithDevelopment } from '@/lib/lot-jobs-queue'
import { redactProductionJobFinancialSummaryFields, type resolveOpsAccess } from '@/lib/ops-access'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { opsBoardJobsSelectEmbedded } from '@/lib/ops-board-query'
import { enrichOpsJobsWithMeasureSoldSquaresFallback, enrichOpsJobsWithSoldSquares } from '@/lib/ops-board-sold-squares'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { loadOrgFeatures } from '@/lib/org-features'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { loadJobRollCounts } from '@/lib/work-order-moves-db'

/** Requests the whole Jobs page, or one refresh, may have out at a time (every client it reads with shares it: `capReads`). */
export const BOARD_READS_AT_ONCE = 12

type Viewer = Parameters<typeof attachBoardCatchUps>[2] & Parameters<typeof filterJobsForPerson>[1]
type RawJob = { id: string; customer_id?: string | null } & Record<string, any>

export type OpsBoardLoad = {
  jobs: OpsBoardJob[]
  /** The job list itself could not be read (`jobs` is empty and must not be shown as "no jobs"). */
  loadFailed: boolean
  /** Payments could not be read: `collected_cents` / `last_payment_at` are left off, so a screen keeps what it had and says so. */
  paymentsFailed: boolean
  /** The company's trades in the order the color coding counts. */
  tradeList: Array<{ slug: string; label: string }>
  /** null when it was not asked for. */
  catchUp: Awaited<ReturnType<typeof attachBoardCatchUps>> | null
}

const one = <T,>(v: T | T[] | null | undefined): T | null | undefined => (Array.isArray(v) ? v[0] : v)

/** The job's own customer, else its project's customer, else its project's lead. */
function customerOf(job: RawJob) {
  const project = one(job.project)
  const own = one(job.customer)
  if (own || !project) return own
  const customer = one(project.customers) as { id: string } | null | undefined
  if (customer) return customer
  const lead = one(project.leads) as { id: string; homeowner_name: string; phone: string | null } | null | undefined
  return lead ? { id: lead.id, name: lead.homeowner_name, phone: lead.phone } : own
}

/**
 * The jobs of the Jobs board / list as this person may see them, with everything a card, a row and the header figures need. The page
 * (app/ops/page.tsx), its refresh and the schedule's side panel (GET /api/ops/jobs) all load through here, so they can never disagree.
 * The caller has already checked `access.canJobBoard`.
 *
 * Who sees what: rows outside the person's work categories, or not their own for a closer, are dropped before anything else is read
 * (`filterJobsForPerson`); costs are read only with job-financials access; `redactProductionJobFinancialSummaryFields` takes the money
 * fields off last. `db` = the client the job list, quotes and payments are read with: the page passes the signed-in person's own.
 */
export async function loadOpsBoardJobs(
  admin: SupabaseClient,
  profile: Viewer,
  access: Pick<Awaited<ReturnType<typeof resolveOpsAccess>>, 'permissions' | 'canViewJobFinancials'>,
  opts: {
    db?: SupabaseClient
    catchUp: boolean
    order: 'scheduled' | 'newest'
    only?: { id?: string | null; status?: string | null; crewId?: string | null; dateFrom?: string | null; dateTo?: string | null }
  }
): Promise<OpsBoardLoad> {
  const db = opts.db ?? admin
  const orgId = profile.org_id
  const only = opts.only ?? {}

  // Every job, past the database's 1,000-row stop: the totals add them up.
  let loadFailed = false
  const rows = await fetchSupabaseAllPages<RawJob>((from, to) => {
    let q = db.from('production_jobs').select(opsBoardJobsSelectEmbedded()).eq('org_id', orgId)
    if (only.id) q = q.eq('id', only.id)
    if (only.status) q = q.eq('status', only.status)
    if (only.crewId) q = q.eq('assigned_crew_id', only.crewId)
    if (only.dateFrom) q = q.gte('scheduled_date', only.dateFrom)
    if (only.dateTo) q = q.lte('scheduled_date', only.dateTo)
    q = opts.order === 'scheduled' ? q.order('scheduled_date', { ascending: true, nullsFirst: false }) : q.order('created_at', { ascending: false })
    return q.order('id').range(from, to)
  }).catch((error) => {
    console.error('[ops board] could not read jobs', error)
    loadFailed = true
    return [] as RawJob[]
  })
  const jobs = await filterJobsForPerson(admin, profile, rows)
  const jobIds = jobs.map((j) => j.id)

  // Each step writes its own fields on the jobs and reads only what the jobs read brought, so they run side by side. The exception:
  // the measured-squares fallback reads the sold squares the step before it writes, so those two stay in order.
  const features = loadOrgFeatures(admin, orgId)
  const [catchUp, invoiceFacts, payments, ownerById, rollCounts, tradeList] = await Promise.all([
    // Off by default (company setting): when off this is one settings read.
    opts.catchUp ? attachBoardCatchUps(admin, orgId, profile, jobs) : null,
    // Invoice sales tax owed on top of the sale amount, hourly and builder billing (lib/job-invoice-tax.ts): the paid chip.
    loadJobInvoiceFacts(admin, jobIds),
    loadBoardPayments(db, jobIds),
    // Undefined when the owner cannot be read: the board then falls back to the company's default owner. Never fails the board.
    selectJobsWithOwner<{ id: string }>(admin, orgId, jobIds, 'id').then(
      (owners) => new Map(owners.map((r) => [r.id, r.owner_user_id])),
      (error) => {
        console.warn('[ops board] could not read job owners; using the company default', error)
        return new Map<string, string | null | undefined>()
      }
    ),
    // "Rolled N×" per job, one bulk read for the page, only where rolls are on. A failed read just shows none.
    features.then((f) => (f.servicePlans ? loadJobRollCounts(admin, orgId, jobIds) : null)).catch((e) => {
      console.warn('[ops board] could not read roll counts', e)
      return null
    }),
    enrichJobsWithTrades(admin, orgId, jobs),
    enrichOpsJobsWithSoldSquares(db, orgId, jobs).then(() => enrichOpsJobsWithMeasureSoldSquaresFallback(db, orgId, jobs)),
    enrichJobsWithCategory(admin, orgId, jobs),
    // A builder's lots: one card per development on the board (nothing when no job is on a lot).
    enrichJobsWithDevelopment(admin, orgId, jobs),
    // `needs_materials`, only for companies where it depends on what was sold.
    enrichJobsWithMaterialsNeed(admin, orgId, jobs),
    // Costs only for a company that has job costs: nothing about them reaches the board otherwise.
    access.canViewJobFinancials ? features.then((f) => (f.jobCosts ? enrichJobsWithCostLedger(admin, orgId, jobs) : null)) : null,
  ])

  // books stays true: the board's paid chip reads collected_cents (TODO: server-side paid flag, then gate it on money:record).
  const gates = { financials: hasFinancials(access.permissions), books: true }
  return {
    jobs: jobs.map((job) => {
      const facts = invoiceFacts.get(job.id)
      const billed = collectionInvoiceFields(facts)
      const row: Record<string, unknown> = {
        ...job,
        owner_user_id: ownerById.get(job.id),
        ...(payments ? { collected_cents: payments.collected[job.id] || 0, last_payment_at: payments.lastPayment[job.id] ?? null } : {}),
        ...(rollCounts?.get(job.id) ? { roll_count: rollCounts.get(job.id) } : {}),
        invoice_tax_cents: facts?.taxCents ?? 0,
        job_price: jobRevenueDollars(job.sale_amount, facts),
        tm_invoiced_cents: billed.timeAndMaterialsInvoicedCents,
        tm_pending: billed.timeAndMaterialsPending,
        assigned_crew: one(job.assigned_crew),
        assigned_sub: one(job.assigned_sub),
        customer: customerOf(job),
        salesperson: one(job.salesperson),
        project: one(job.project),
      }
      return redactProductionJobFinancialSummaryFields(row, access.canViewJobFinancials, gates) as unknown as OpsBoardJob
    }),
    loadFailed,
    paymentsFailed: payments === null,
    tradeList,
    catchUp,
  }
}
