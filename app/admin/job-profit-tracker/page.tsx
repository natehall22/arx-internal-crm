import { evaluateJobCollection } from '@/lib/job-collection'
import { loadClosedShort, type ClosedShortJob } from '@/lib/job-collection-db'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { redirect } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import JobProfitTable from '@/components/admin/JobProfitTable'
import { requireAuth } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canExportReportsFromPermissionNames } from '@/lib/permissions'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { createServiceClient } from '@/lib/supabase/service'
import { CANCELLED_JOB_STATUS, paymentStatusChip } from '@/lib/job-status'
import { loadBoardPayments } from '@/lib/ops-board-money'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { jobGroup, WORK_GROUPS } from '@/lib/ops-groups'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import { profitStateFromParams } from '@/lib/job-profit-tiles'
import { canOpenSettingsHub } from '@/lib/settings-registry'
import { tickerMonthDays } from '@/lib/ticker-windows'
import { hasProfit, jobCostState } from '@/lib/job-cost-state'
import { jobDirectCost, ledgerSummaryFor, loadJobCostLedger, type JobCostLedger } from '@/lib/job-cost-ledger'
import { COMMISSION_SOURCE_LABEL, jobProfitCents, loadJobCommissions, type JobCommission } from '@/lib/job-commission-actual'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

// Old links (?status= ?from= ?to= ?source= ?q=) open the one filter bar on the same filters (lib/job-profit-tiles.ts profitStateFromParams).
type SearchParams = Record<string, string | string[] | undefined>

/** Newest jobs loaded; every filter and the previous-period ticker run over these rows in the browser. */
const JOB_LIMIT = 500

type JobRow = {
  id: string
  job_number: string
  status: string
  address_text: string | null
  sale_amount: number | string | null
  sale_date: string | null
  completed_at: string | null
  scheduled_date?: string | null
  started_at?: string | null
  materials_status?: string | null
  dealer_fee_amount?: number | string | null
  commission_comp_base?: number | string | null
  internal_notes?: string | null
  allow_close_with_balance?: boolean | null
  close_balance_by?: string | null
  customer?: { name: string | null } | null
  project?: {
    customers?: { name: string | null } | null
    leads?: { homeowner_name: string | null; source: string | null } | null
  } | null
}

function moneyValue(value: number | string | null | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function humanStatus(status: string): string {
  return status
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function customerNameFor(job: JobRow): string {
  return (
    job.customer?.name ||
    job.project?.customers?.name ||
    job.project?.leads?.homeowner_name ||
    ''
  ).trim()
}

export default async function AdminJobProfitTrackerPage({
  searchParams,
}: {
  searchParams?: SearchParams
}) {
  const { profile } = await requireAuth()
  const permissions = await resolveEffectivePermissionNames(createServiceClient(), profile.id, profile)
  // Profit, cost and commissions are company financials: the ONE rule the menu and Settings read too (lib/job-profit-access.ts).
  if (!mayOpenJobProfit(profile, permissions)) {
    redirect('/dashboard')
  }
  await requireOrgFeaturePage(profile.org_id, 'jobCosts')

  const supabase = createServiceClient()
  // The company's name heads an exported file.
  const { data: org } = await supabase.from('orgs').select('name').eq('id', profile.org_id).maybeSingle()
  const initial = profitStateFromParams(searchParams)

  // Every job, cancelled ones included: the bar's Job status choice decides what shows (cancelled only when asked for by name).
  const { data: jobsData, error } = await supabase
    .from('production_jobs')
    .select(
      `
        id,
        job_number,
        status,
        address_text,
        sale_amount,
        sale_date,
        completed_at,
        scheduled_date,
        started_at,
        materials_status,
        dealer_fee_amount,
        commission_comp_base,
        internal_notes,
        allow_close_with_balance,
        close_balance_by,
        customer:customers(name),
        project:projects(customers(name), leads(homeowner_name, source))
      `
    )
    .eq('org_id', profile.org_id)
    .order('sale_date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(JOB_LIMIT)
  if (error) {
    throw new Error(`Failed to load job profit tracker: ${error.message}`)
  }

  const jobs = (jobsData || []) as unknown as JobRow[]
  const isCallCenter = (job: JobRow) => {
    const leads = job.project?.leads
    if (!leads) return false
    if (Array.isArray(leads)) return leads.some((l) => l?.source === 'call_center')
    return leads.source === 'call_center'
  }
  const month = tickerMonthDays(await loadOrgTimeZone(supabase, profile.org_id))

  const jobIds = jobs.map((job) => job.id)
  const collectedCentsByJob = new Map<string, number>()
  // Costs come from the one job cost ledger (lib/job-cost-ledger.ts) — the same numbers the
  // job page, ops board, goals and payroll use. The old production_jobs.material_cost /
  // labor_cost columns and job_product_orders are no longer read (Known Redundancy #11).
  let ledger: JobCostLedger = new Map()
  // Sales tax billed on invoices is owed on top of the sale amount (lib/job-invoice-tax.ts); 0 for most jobs.
  let invoiceTaxByJob = new Map<string, JobInvoiceFacts>()
  // Commission = what payroll paid, or computes for the job (lib/job-commission-actual.ts) — never a percentage typed here.
  let commissions = new Map<string, JobCommission>()
  let commissionError = false
  // Money given up on jobs an owner closed short (lib/job-collection.ts): off profit, never off the contract column.
  let closedShort = new Map<string, ClosedShortJob>()

  if (jobIds.length > 0) {
    const [loadedLedger, payments, loadedInvoiceTax, loadedClosedShort, loadedCommissions] = await Promise.all([
      loadJobCostLedger(supabase, profile.org_id, jobIds),
      loadBoardPayments(supabase, jobIds),
      loadJobInvoiceFacts(supabase, jobIds),
      loadClosedShort(supabase, profile.org_id, jobIds),
      loadJobCommissions(supabase, profile.org_id, jobIds, new Date(), new Set(jobs.filter((j) => j.status === CANCELLED_JOB_STATUS).map((j) => j.id))).catch((e) => {
        // Payroll could not price the unpaid jobs: said out loud below, never shown as $0.
        commissionError = true
        console.error('job profit tracker: commissions failed', e)
        return new Map<string, JobCommission>()
      }),
    ])
    ledger = loadedLedger
    closedShort = loadedClosedShort
    commissions = loadedCommissions
    invoiceTaxByJob = loadedInvoiceTax

    // A failed read is an error, never jobs shown as unpaid.
    if (!payments) throw new Error('Failed to load job profit tracker: could not read payments')
    for (const [jobId, cents] of Object.entries(payments.collected)) collectedCentsByJob.set(jobId, cents)
  }

  const rows = jobs.map((job, index) => {
    const facts = invoiceTaxByJob.get(job.id)
    // A time & materials job's revenue is what it was invoiced (issued invoices, tax out), not its estimate.
    // A priced builder's lot also bills its lot-work invoices (before tax) on top of the contract (the same figure rpt_revenue bills).
    const saleAmount = jobRevenueDollars(job.sale_amount, facts)
    const financeCost = moneyValue(job.dealer_fee_amount)
    // The commission base is the stored one (signed contract + change orders, sales tax out; the dealer fee is never deducted).
    const commissionBase = moneyValue(job.commission_comp_base)
    const costs = ledgerSummaryFor(ledger, job.id)
    const hasUnreviewedCostLines = costs.hasUnreviewed
    const materials = costs.materials
    const labor = costs.labor
    const misc = costs.other
    const totalExpenses = costs.total
    // The finance (dealer) fee is subtracted exactly once, from dealer_fee_amount. Before the
    // one-ledger change it was only subtracted on jobs that happened to carry a mirrored
    // "Lender / dealer fee" cost line, so older financed jobs overstated profit.
    const directCost = jobDirectCost(costs, financeCost)
    const commission = commissions.get(job.id) ?? null
    const collected = (collectedCentsByJob.get(job.id) || 0) / 100
    // The one paid-in-full rule (lib/job-collection.ts): sale amount + invoice tax, or — billed by the hour — what was
    // invoiced (tax included), and never paid while hours are still being billed.
    const collection = evaluateJobCollection({
      saleAmount: job.sale_amount,
      ...collectionInvoiceFields(facts),
      collectedCents: collectedCentsByJob.get(job.id) || 0,
      allowCloseWithBalance: job.allow_close_with_balance,
      closeBalanceBy: job.close_balance_by,
    })
    const short = closedShort.get(job.id)
    const notCollected = short?.cents ?? 0
    // No costs entered (or no price yet) = no profit to show; unfinished work shows profit so far (lib/job-cost-state.ts).
    const costState = jobCostState({ status: job.status, costs: costs.total, price: saleAmount })
    const profit = !hasProfit(costState) ? null : jobProfitCents({ saleCents: Math.round(saleAmount * 100), directCostCents: Math.round(directCost * 100), commissionCents: commission?.cents ?? null, notCollectedCents: notCollected })
    const grossProfit = profit ? profit.profitCents / 100 : null
    const grossProfitPercent = profit?.percent ?? null
    // The same sum with no commission: it equals Reports' profit for this job (lib/reporting/job-profit.ts), priced by payroll or not.
    const before = !hasProfit(costState) ? null : jobProfitCents({ saleCents: Math.round(saleAmount * 100), directCostCents: Math.round(directCost * 100), commissionCents: 0, notCollectedCents: notCollected })
    const balance = Math.max(0, collection.remainingCents / 100)
    const customerName = customerNameFor(job)
    const trackerStatus =
      facts?.timeAndMaterials && collection.missingSaleAmount
        ? 'Not billed yet'
        : collection.paidByPayments
          ? 'Reconciled & Closed'
          : collected > 0
            ? 'Deposit Received'
            : humanStatus(job.status)
    // Shown as two separate things: where the job stands (the Job board's own rule, lib/ops-groups.ts) and what has been paid
    // (the board's payment words). `trackerStatus` above still drives the filters, search and sorting.
    const invoiced = collectionInvoiceFields(facts)
    const boardJob = {
      status: job.status as OpsBoardJob['status'],
      scheduled_date: job.scheduled_date ?? null,
      started_at: job.started_at ?? null,
      materials_status: (job.materials_status ?? 'not_ordered') as OpsBoardJob['materials_status'],
      sale_amount: job.sale_amount == null ? null : moneyValue(job.sale_amount),
      collected_cents: collectedCentsByJob.get(job.id) || 0,
      allow_close_with_balance: job.allow_close_with_balance ?? null,
      close_balance_by: job.close_balance_by ?? null,
      invoice_tax_cents: invoiced.invoiceTaxCents ?? null,
      tm_invoiced_cents: invoiced.timeAndMaterialsInvoicedCents ?? null,
      tm_pending: invoiced.timeAndMaterialsPending ?? null,
    }
    const group = jobGroup(boardJob as Parameters<typeof jobGroup>[0], true)
    const stage = job.status === 'on_hold' ? 'On hold' : WORK_GROUPS.find((g) => g.key === group)?.label ?? humanStatus(job.status)
    // A cancelled job nobody paid on is not "Unpaid": nothing is owed.
    const payment =
      facts?.timeAndMaterials && collection.missingSaleAmount
        ? 'Not billed yet'
        : job.status === CANCELLED_JOB_STATUS && collected === 0
          ? null
          : paymentStatusChip(boardJob)?.label ?? null

    return {
      index: index + 1,
      job,
      // Billed by the hour: the "contract" column is what has been invoiced so far (issued, tax out), not the estimate.
      billedSoFar: facts?.timeAndMaterials === true,
      customerName,
      saleAmount,
      financeCost,
      commissionBase,
      materials,
      labor,
      misc,
      totalExpenses,
      commission: commission?.cents != null ? commission.cents / 100 : null,
      commissionNote: commission ? COMMISSION_SOURCE_LABEL[commission.source] : null,
      commissionUnrecorded: commission?.source === 'unrecorded',
      costState,
      notCollected: notCollected / 100,
      noPayments: short?.noPayments ?? false,
      grossProfit,
      grossProfitPercent,
      profitBeforeCommission: before ? before.profitCents / 100 : null,
      collected,
      balance,
      trackerStatus,
      stage,
      payment,
      hasUnreviewedCostLines,
    }
  })

  // The oldest sale date held, only when the cap was hit: an earlier previous-period window is not fully loaded (no change line then).
  const capped = jobs.length >= JOB_LIMIT
  const oldestLoaded = capped ? jobs.reduce<string | null>((min, j) => (j.sale_date && (!min || j.sale_date < min) ? j.sale_date : min), null) : null

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6 sm:py-8 lg:px-8">
        {/* Accounting comes here from the menu and cannot open Settings: no link back to it. */}
        {canOpenSettingsHub(profile.role) ? (
          <div className="mb-2 sm:mb-6">
            <SettingsBackLink />
          </div>
        ) : null}

        <JobProfitTable
          key={JSON.stringify(initial)}
          month={month}
          oldestLoaded={oldestLoaded}
          capped={capped}
          canApprove={isPayrollAdminRole(profile.role)}
          // A file needs reports:export on top of the page's own rule above.
          canExport={canExportReportsFromPermissionNames(permissions)}
          company={(org as { name?: string | null } | null)?.name ?? null}
          commissionError={commissionError}
          initialFilters={initial.filters}
          initialSearch={initial.search}
          rows={rows.map((r) => ({
            id: r.job.id,
            jobNumber: r.job.job_number,
            customerName: r.customerName,
            address: r.job.address_text,
            saleDate: r.job.sale_date,
            saleAmount: r.saleAmount,
            billedSoFar: r.billedSoFar,
            financeCost: r.financeCost,
            commissionBase: r.commissionBase,
            materials: r.materials,
            labor: r.labor,
            misc: r.misc,
            totalExpenses: r.totalExpenses,
            commission: r.commission,
            commissionNote: r.commissionNote,
            commissionUnrecorded: r.commissionUnrecorded,
            costState: r.costState,
            notCollected: r.notCollected,
            noPayments: r.noPayments,
            grossProfit: r.grossProfit,
            grossPercent: r.grossProfitPercent,
            profitBeforeCommission: r.profitBeforeCommission,
            notes: r.job.internal_notes ?? null,
            status: r.trackerStatus,
            stage: r.stage,
            payment: r.payment,
            unreviewed: r.hasUnreviewedCostLines,
            jobStatus: r.job.status,
            callCenter: isCallCenter(r.job),
          }))}
        />
      </main>
    </div>
  )
}
