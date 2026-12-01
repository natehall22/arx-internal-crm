export const dynamic = 'force-dynamic'

import { categoryScopeOf, filterJobsToScope } from '@/lib/category-scope'
import { enrichJobsWithCategory, loadOrgCategories } from '@/lib/categories-db'
import { sumCollectedCents } from '@/lib/job-collection'
import { collectionInvoiceFields, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import OpsClient from './OpsClient'
import { enrichJobsWithDevelopment } from '@/lib/lot-jobs-queue'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'
import { hasFinancials } from '@/lib/financials-access'
import { redactProductionJobFinancialSummaryFields, resolveOpsAccess } from '@/lib/ops-access'
import { opsBoardJobsSelectEmbedded } from '@/lib/ops-board-query'
import { enrichOpsJobsWithPayrollSentAt } from '@/lib/ops-payroll-enrich'
import { enrichJobsWithCostLedger } from '@/lib/job-cost-ledger'
import { enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { attachBoardCatchUps } from '@/lib/job-catch-up-db'
import {
  enrichOpsJobsWithMeasureSoldSquaresFallback,
  enrichOpsJobsWithSoldSquares,
} from '@/lib/ops-board-sold-squares'

export default async function OpsPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const ops = await resolveOpsAccess(admin, authUser.id, profile)

  if (!ops.canJobBoard) {
    redirect('/dashboard')
  }

  const supabase = createClient()

  const jobsRes = await supabase
    .from('production_jobs')
    .select(opsBoardJobsSelectEmbedded())
    .eq('org_id', profile.org_id)
    .order('scheduled_date', { ascending: true, nullsFirst: false })

  // Limited to some work categories: jobs outside them are not on the board (no-op for everyone else).
  const rawJobs = await filterJobsToScope(admin, profile.org_id, categoryScopeOf(profile), (jobsRes.data ?? []) as unknown as Array<{ id: string; customer_id?: string | null } & Record<string, unknown>>)
  await enrichOpsJobsWithPayrollSentAt(supabase, profile.org_id, rawJobs)
  await enrichOpsJobsWithSoldSquares(supabase, profile.org_id, rawJobs)
  await enrichOpsJobsWithMeasureSoldSquaresFallback(supabase, profile.org_id, rawJobs)
  // Work category (job override, else customer's) for the board's filter; its own read, never fails the board.
  await enrichJobsWithCategory(admin, profile.org_id, rawJobs)
  // A builder's lots: one card per development on the board (no-op when no job is on a lot — every roofing job today).
  await enrichJobsWithDevelopment(admin, profile.org_id, rawJobs)
  // Which jobs have a materials step (a lawn job only when what it sold needs an order; roofing: all). Sets `needs_materials` only for such companies.
  await enrichJobsWithMaterialsNeed(admin, profile.org_id, rawJobs)
  const categories = await loadOrgCategories(admin, profile.org_id)
  if (ops.canViewJobFinancials) await enrichJobsWithCostLedger(admin, profile.org_id, rawJobs)
  // Off by default (org setting): when off this is one settings read and the board renders exactly as before.
  const catchUp = await attachBoardCatchUps(admin, profile.org_id, profile, rawJobs)
  const jobIds = rawJobs.map((j) => j.id)
  const collectedByJob: Record<string, number> = {}
  // Invoice sales tax owed on top of the sale amount (lib/job-invoice-tax.ts) — feeds the board's paid chip.
  const invoiceTaxByJob = jobIds.length > 0 ? await loadJobInvoiceFacts(admin, jobIds) : new Map<string, JobInvoiceFacts>()
  if (jobIds.length > 0) {
    const { data: paymentRows } = await supabase
      .from('job_payments')
      .select('job_id, amount_cents, funding_status')
      .in('job_id', jobIds)
    // One rule for "collected" (pending payments are not money in hand): lib/job-collection.ts
    for (const row of paymentRows || []) {
      collectedByJob[row.job_id] = (collectedByJob[row.job_id] || 0) + sumCollectedCents([row])
    }
  }

  const boardFinancials = hasFinancials(ops.permissions)

  // Transform data to handle Supabase's array returns for joins
  const transformedJobs = rawJobs.map((job: any) => {
    const rawProject = Array.isArray(job.project) ? job.project[0] : job.project
    const rawCustomer = Array.isArray(job.customer) ? job.customer[0] : job.customer
    
    // Try to get customer from: 1) direct customer link, 2) project's customer, 3) project's lead
    let customer = rawCustomer
    if (!customer && rawProject) {
      const projectCustomer = Array.isArray(rawProject.customers) ? rawProject.customers[0] : rawProject.customers
      const projectLead = Array.isArray(rawProject.leads) ? rawProject.leads[0] : rawProject.leads
      
      if (projectCustomer) {
        customer = projectCustomer
      } else if (projectLead) {
        customer = {
          id: projectLead.id,
          name: projectLead.homeowner_name,
          phone: projectLead.phone,
        }
      }
    }

    const transformed = {
      ...job,
      collected_cents: collectedByJob[job.id] || 0,
      invoice_tax_cents: invoiceTaxByJob.get(job.id)?.taxCents ?? 0,
      tm_invoiced_cents: collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsInvoicedCents, tm_pending: collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsPending,
      assigned_crew: Array.isArray(job.assigned_crew) ? job.assigned_crew[0] : job.assigned_crew,
      assigned_sub: Array.isArray(job.assigned_sub) ? job.assigned_sub[0] : job.assigned_sub,
      customer: customer,
      salesperson: Array.isArray(job.salesperson) ? job.salesperson[0] : job.salesperson,
      project: rawProject,
    }

    return redactProductionJobFinancialSummaryFields(
      transformed as Record<string, unknown>,
      ops.canViewJobFinancials,
      // books stays true here: the board's paid chip reads collected_cents (TODO: server-side paid flag, then gate it on money:record).
      { financials: boardFinancials, books: true }
    )
  })

  return (
    <OpsClient 
      initialJobs={transformedJobs as unknown as OpsBoardJob[]}
      orgId={profile.org_id}
      canViewProfitability={ops.canViewJobFinancials}
      canViewCompanyTotals={boardFinancials}
      catchUp={catchUp.enabled ? { ...catchUp, viewerId: profile.id } : undefined}
      orgProfile={clientOrgProfile(await loadOrgProfile(admin, profile.org_id))}
      categories={categories}
    />
  )
}
