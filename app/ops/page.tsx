export const dynamic = 'force-dynamic'

import { enrichJobsWithCategory, loadOrgCategories } from '@/lib/categories-db'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { loadContractTaxByJob } from '@/lib/job-contract-tax'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import OpsClient from './OpsClient'
import { enrichJobsWithDevelopment } from '@/lib/lot-jobs-queue'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'
import { hasFinancials } from '@/lib/financials-access'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { redactProductionJobFinancialSummaryFields, resolveJobMoneyGates, resolveOpsAccess } from '@/lib/ops-access'
import { opsBoardJobsSelectEmbedded } from '@/lib/ops-board-query'
import { enrichOpsJobsWithPayrollSentAt } from '@/lib/ops-payroll-enrich'
import { enrichJobsWithCostLedger } from '@/lib/job-cost-ledger'
import { enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { attachBoardCatchUps, selectJobsWithOwner } from '@/lib/job-catch-up-db'
import { loadJobOwnerCandidates } from '@/lib/job-owner'
import { enrichJobsWithTrades } from '@/lib/job-trades-db'
import { getOrgBrand } from '@/lib/org-brand'
import { stateOf } from '@/lib/dispatch-week'
import { loadWorkBoardSettings } from '@/lib/work-board-settings'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { filterJobsForPerson } from '@/lib/closer-scope'
import { jobChecklistsReady } from '@/lib/job-checklist-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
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

  // Company-level reads that do not depend on the jobs start now, alongside the jobs read (one wait at the end, not one each).
  const categoriesPromise = loadOrgCategories(admin, profile.org_id)
  const boardSettingsPromise = Promise.all([
    loadWorkBoardSettings(admin, profile.org_id),
    loadJobOwnerCandidates(admin, profile.org_id).catch(() => []),
    loadOrgTimeZone(admin, profile.org_id),
    loadCrewDaySettings(admin, profile.org_id),
  ])
  const orgProfilePromise = loadOrgProfile(admin, profile.org_id)
  // The company's saved office address: its state is left off the job addresses.
  const brandPromise = getOrgBrand(admin, profile.org_id)
  // The job panel's Checklist tab: crews see job checklists on the crew day page (service plans on) once the database update is in.
  const checklistsPromise = isOrgFeatureOn(profile.org_id, 'servicePlans').then((on) => (on ? jobChecklistsReady(admin, profile.org_id) : false)).catch(() => false)
  // Settle the early reads even if the jobs read below throws first (no unobserved rejection); they are awaited for real further down.
  for (const p of [categoriesPromise, boardSettingsPromise, orgProfilePromise] as Promise<unknown>[]) p.catch(() => undefined)

  // Every job (paged past the database's 1,000-row stop): the totals add them up. A failed or partial read is said, never shown.
  let loadFailed = false
  const jobRows = await fetchSupabaseAllPages((from, to) =>
    supabase
      .from('production_jobs')
      .select(opsBoardJobsSelectEmbedded())
      .eq('org_id', profile.org_id)
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .order('id')
      .range(from, to)
  ).catch((error) => {
    console.error('[ops board] could not read jobs', error)
    loadFailed = true
    return []
  })

  // Limited to some work categories: jobs outside them are not on the board (no-op for everyone else).
  const rawJobs = await filterJobsForPerson(admin, profile, jobRows as unknown as Array<{ id: string; customer_id?: string | null } & Record<string, unknown>>)
  const jobIds = rawJobs.map((j) => j.id)
  // Job owner (production_jobs.owner_user_id): its own tolerant read — undefined when the column isn't applied yet (the board then
  // falls back to the company's default owner). Never fails the board.
  const ownerById = new Map<string, string | null | undefined>()

  // Each enricher writes its own fields on the jobs and reads only fields the jobs query loaded (ids, project, proposal links,
  // status, property, materials status), so they run side by side. The one exception, the measured-squares fallback, reads the
  // sold squares the first enricher writes, so those two stay in order inside one chain.
  const [taxByJob, catchUp, invoiceTaxByJob, moneyGates, , , , tradeList, , , , payments] = await Promise.all([
    // Sales tax inside the signed price: profit leaves it out. Only for people who see the job's money; a failed read shows no profit (job_price null).
    ops.canViewJobFinancials ? loadContractTaxByJob(admin, profile.org_id, jobIds).catch((e) => { console.error('[ops board] sales tax read failed', e); return null }) : Promise.resolve(null),
    // Off by default (org setting): when off this is one settings read and the board renders exactly as before.
    attachBoardCatchUps(admin, profile.org_id, profile, rawJobs),
    // Invoice sales tax owed on top of the sale amount (lib/job-invoice-tax.ts) — feeds the board's paid chip.
    jobIds.length > 0 ? loadJobInvoiceFacts(admin, jobIds) : Promise.resolve(new Map<string, JobInvoiceFacts>()),
    // The job page's own billing gate, for the panel's Money tab.
    resolveJobMoneyGates(admin, profile, ops),
    enrichOpsJobsWithPayrollSentAt(supabase, profile.org_id, rawJobs),
    enrichOpsJobsWithSoldSquares(supabase, profile.org_id, rawJobs).then(() => enrichOpsJobsWithMeasureSoldSquaresFallback(supabase, profile.org_id, rawJobs)),
    // Work category (job override, else customer's) for the board's filter; its own read, never fails the board.
    enrichJobsWithCategory(admin, profile.org_id, rawJobs),
    enrichJobsWithTrades(admin, profile.org_id, rawJobs),
    // A builder's lots: one card per development on the board (no-op when no job is on a lot — every roofing job today).
    enrichJobsWithDevelopment(admin, profile.org_id, rawJobs),
    // Which jobs have a materials step (a lawn job only when what it sold needs an order; roofing: all). Sets `needs_materials` only for such companies.
    enrichJobsWithMaterialsNeed(admin, profile.org_id, rawJobs),
    ops.canViewJobFinancials ? enrichJobsWithCostLedger(admin, profile.org_id, rawJobs) : Promise.resolve(),
    loadBoardPayments(supabase, jobIds),
    (async () => {
      try {
        const rows = await selectJobsWithOwner<{ id: string }>(admin, profile.org_id, jobIds, 'id')
        for (const r of rows) ownerById.set(r.id, r.owner_user_id)
      } catch (error) {
        console.warn('[ops board] could not read job owners; using the company default', error)
      }
    })(),
  ])
  const categories = await categoriesPromise

  const boardFinancials = hasFinancials(ops.permissions)

  const [workBoard, ownerPeople, timeZone, crewDay] = await boardSettingsPromise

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
      owner_user_id: ownerById.get(job.id),
      collected_cents: payments?.collected[job.id] || 0,
      last_payment_at: payments?.lastPayment[job.id] ?? null,
      invoice_tax_cents: invoiceTaxByJob.get(job.id)?.taxCents ?? 0,
      job_price: taxByJob === null ? null : jobRevenueDollars(job.sale_amount, invoiceTaxByJob.get(job.id), taxByJob.get(job.id)),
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

  // Owners who are not in the picker list (a person who left): load their names so the row says who, not a blank.
  const pickable = new Set(ownerPeople.map((p) => p.id))
  const strayIds = Array.from(new Set([...Array.from(ownerById.values()), workBoard.defaultOwnerId].filter((v): v is string => !!v && !pickable.has(v))))
  const ownerOthers = strayIds.length
    ? ((await admin.from('users').select('id, full_name').eq('org_id', profile.org_id).in('id', strayIds)).data ?? []).map((u) => ({ id: u.id as string, name: (u.full_name as string | null) || 'Former user' }))
    : []

  return (
    <OpsClient 
      initialJobs={transformedJobs as unknown as OpsBoardJob[]}
      orgId={profile.org_id}
      canViewProfitability={ops.canViewJobFinancials}
      canViewCompanyTotals={boardFinancials}
      canViewJobBilling={moneyGates.books}
      catchUp={catchUp.enabled ? { ...catchUp, viewerId: profile.id } : undefined}
      orgProfile={clientOrgProfile(await orgProfilePromise)}
      categories={categories}
      viewerId={profile.id}
      jobOwners={{ people: ownerPeople, others: ownerOthers, defaultOwnerId: workBoard.defaultOwnerId }}
      canEditJobs={ops.canEditJobs}
      canEditCustomer={canEditCustomerRecordsFromPermissionNames(ops.permissions)}
      workBoardTargets={workBoard.targets}
      timeZone={timeZone}
      weekStartDay={crewDay.weekStartDay}
      loadFailed={loadFailed}
      paymentsFailed={payments === null}
      checklists={await checklistsPromise}
      tradeList={tradeList}
      homeState={stateOf((await brandPromise).address)}
      quoteHref={ops.permissions.fullAccess || ops.permissions.permissionNames.has('proposals:create') ? '/proposals/builder' : null}
      // Board or List, as this person left it on this device (OpsClient writes the cookie).
      initialView={cookies().get(`ops_view_${profile.id}`)?.value === 'list' ? 'list' : 'board'}
    />
  )
}
