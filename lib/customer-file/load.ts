import { cache } from 'react'
import { jobFileNext, loadUpload, uploadNext, type Next, type Upload } from '@/lib/customer-file/job-next'
import { pickDefaultDealRow } from '@/lib/customer-file/default-deal'
import { notFound } from 'next/navigation'
import { hasGivenQuote } from '@/lib/contracts/live-quotes'
import { isUnfinishedUpload } from '@/lib/contracts/terms'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'

import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { defaultTab, tabLabelsFor, tabsFor, type FileTab } from '@/lib/customer-file/access'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadCustomerCategories, loadOrgCategories } from '@/lib/categories-db'
import type { Category } from '@/lib/categories'
import { filterJobsToScope, jobInScope } from '@/lib/category-scope'
import type { AgreementRow, JobRow, QuoteRow } from '@/lib/customer-file/records'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canEditCustomerRecordsFromPermissionNames, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { loadInspectionVisits } from '@/lib/customer-file/visit'
import { readApprovedNoJob } from '@/lib/customer-file/approved-no-job'
import { approvedNoJobNext, buildStages, nextAction, quoteStanding, saleIsByApproval, visitDone, type ApprovedNoJob, type StageStep } from '@/lib/customer-file/stage'
import { dealRefsFor, getPinned, loadDeal, type ThreadMessage } from '@/lib/threads/get-thread'
import { canOpenDeal } from '@/lib/threads/api'
import { loadMaterialsNeed } from '@/lib/job-materials-need'
import { jobHasMaterialsStep } from '@/lib/job-materials-state'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import type { ThreadViewer } from '@/lib/threads/visibility'
import { filterJobsToOwn, otherWorkLinesOn, ownScopeOfViewer } from '@/lib/closer-scope'

export type FileCustomer = { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }
export type FileDealSummary = { id: string; address_text: string | null; status: string | null; created_at: string }
export type FileJob = {
  id: string
  job_number: string | null
  status: string
  project_id: string | null
  sale_amount: number | null
  scheduled_date: string | null
  completed_at: string | null
  payroll_sent_at: string | null
  materials_status: string | null
  materials_eta: string | null
  /** 'insurance' = the job's photos and files are claim evidence (uploaded as the original file). Left out = retail. */
  job_source?: string | null
  /** false = no materials step on this job (switch off, or nothing sold needs ordering): the overview shows no Materials row. Left out = shown. */
  materials_step?: boolean
}

export type FileContext = {
  viewer: ThreadViewer
  profile: { id: string; org_id: string; role: string; full_name: string | null; ui_prefs?: Record<string, unknown> | null }
  customer: FileCustomer
  deal: { id: string; owner_user_id: string | null; setter_user_id: string | null; customer_id: string | null; lead_id: string | null; address_text: string | null; status: string | null }
  deals: FileDealSummary[]
  job: FileJob | null
  projectId: string | null
  stages: StageStep[]
  /** The deal has a live inspection appointment (booked or completed): a builder's one-off deal that has started its own pipeline. */
  hasAppointment: boolean
  next: Next
  /** A saved signed contract whose job was not made (the header asks to finish it). Null = none. */
  upload: Upload | null
  tabs: FileTab[]
  /** Tab names in the company's words (industry profile). */
  tabLabels: Record<FileTab, string>
  /** The company's word for a proposal (industry profile: Proposal / Quote / Bid). */
  proposalWord: string
  /** The company's word for the install step (roofing: 'Install'). */
  installWord?: string
  landing: FileTab
  pinned: ThreadMessage[]
  canViewJobBilling: boolean
  signedContract: boolean
  /** The sale is an approved quote and nothing was signed. */
  approvedQuoteOnly: boolean
  /** Sold by approval and no job was made: what to open instead of a schedule that has nothing on it. */
  approvedNoJob?: ApprovedNoJob | null
  /** Won deal with no job but an active recurring service plan on the customer (no step is current; shown as "Active plan"). */
  activePlan?: boolean
  proposalCount: number
  /** Quotes with status accepted (a signed contract also reads as accepted on the Overview: lib/customer-file/stage.ts). */
  acceptedProposalCount: number
  declinedProposalCount: number
  /** The customer's work category slug (null = not set) and the company's list; edit follows PATCH /api/customers/[id]. */
  category: string | null
  categories: Category[]
  canEditCategory: boolean
  /**
   * Closers only: other reps' work on this customer, "exists only" (lib/closer-scope.ts): the kind of work in the company's words
   * ("Gutters"), nothing else — no id, amount, status, date or file. Empty for everyone else.
   */
  otherWork: string[]
  /**
   * The customer's quotes, agreements and jobs across the deals this viewer may open (a category-limited viewer: this deal
   * only), for the one list on the file. Raw rows: lib/customer-file/records.ts decides what is listed.
   */
  records?: { quotes: QuoteRow[]; agreements: AgreementRow[]; jobs: JobRow[] }
}

/**
 * Everything the file shell needs, once per request (React cache: the layout and the tab page
 * share it). Access is decided here: an unreadable deal is a 404, never a redirect that leaks it exists.
 */
export const loadFile = cache(async (customerId: string, dealId: string): Promise<FileContext> => {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)

  const dealRow = await loadDeal(admin, viewer.orgId, dealId, viewer.categoryScope)
  if (!dealRow || dealRow.customer_id !== customerId || !canOpenDeal(viewer, dealRow)) notFound()

  const [customerRes, dealsRes] = await Promise.all([
    admin.from('customers').select('id, name, phone, email, address_text').eq('id', customerId).eq('org_id', viewer.orgId).maybeSingle(),
    admin.from('opportunities').select('id, address_text, status, created_at, owner_user_id, setter_user_id, inspection_outcome').eq('customer_id', customerId).eq('org_id', viewer.orgId).order('created_at', { ascending: false }),
  ])
  if (!customerRes.data) notFound()

  const dealRefs = await dealRefsFor(admin, viewer.orgId, ((dealsRes.data ?? []) as Array<{ id: string }>).map((d) => d.id))
  const deals = ((dealsRes.data ?? []) as Array<FileDealSummary & { owner_user_id: string | null; setter_user_id: string | null }>)
    .filter((d) => canOpenDeal(viewer, dealRefs.get(d.id) ?? d))
    .map(({ id, address_text, status, created_at }) => ({ id, address_text, status, created_at }))

  // The list's deals: every deal of this customer the viewer may open. Category limits are per job and customer, so a limited
  // viewer's list stays on this deal (whose job is checked below).
  const listDealIds = viewer.categoryScope?.limited ? [dealId] : Array.from(new Set([dealId, ...deals.map((d) => d.id)]))
  const { data: projectData } = await admin.from('projects').select('id, opportunity_id').in('opportunity_id', listDealIds).eq('org_id', viewer.orgId).order('created_at', { ascending: false })
  const projects = (projectData ?? []) as Array<{ id: string; opportunity_id: string }>
  const projectId = projects.find((p) => p.opportunity_id === dealId)?.id ?? null
  let job: FileJob | null = null
  // A job outside the person's categories is hidden below, but it exists.
  let jobMade = false
  let listJobs: JobRow[] = []
  // Every job of THIS deal (getPinned reads job notes by them: already read here).
  let dealJobIds: string[] = []
  // ONE read: the jobs of these deals, and this customer's jobs with no deal at all (a builder's lot jobs hang on a bare project).
  const inProjects = projects.length ? `project_id.in.(${projects.map((p) => p.id).join(',')}),` : ''
  {
    const { data } = await admin
      .from('production_jobs')
      .select('id, job_number, status, project_id, customer_id, linked_proposal_id, accepted_proposal_id, sale_amount, scheduled_date, completed_at, payroll_sent_at, allow_close_with_balance, close_balance_by, materials_status, materials_eta, job_source, created_at, billing_mode, property_id, wrapper:projects(opportunity_id)')
      .or(`${inProjects}customer_id.eq.${customerId}`)
      .eq('org_id', viewer.orgId)
      .order('created_at', { ascending: false })
    type Read = FileJob & { allow_close_with_balance?: boolean | null; close_balance_by?: string | null; created_at?: string | null; customer_id?: string | null; wrapper?: { opportunity_id: string | null } | null }
    const all = (data ?? []) as unknown as Read[]
    const oppOf = new Map(projects.map((p) => [p.id, p.opportunity_id]))
    const rows = all.filter((r) => oppOf.has(r.project_id ?? ''))
    // A job on a deal this viewer may not open is not "no deal": only a job whose project names no deal at all.
    const dealless = all.filter((r) => !oppOf.has(r.project_id ?? '') && !r.wrapper?.opportunity_id)
    const dealProjects = new Set(projects.filter((p) => p.opportunity_id === dealId).map((p) => p.id))
    dealJobIds = rows.filter((r) => dealProjects.has(r.project_id ?? '')).map((r) => r.id)
    job = rows.find((r) => r.project_id === projectId) ?? null
    jobMade = !!job
    if (job) {
      const need = await loadMaterialsNeed(admin, viewer.orgId, [{ ...job, id: job.id } as unknown as { id: string } & Record<string, unknown>])
      job = { ...job, materials_step: jobHasMaterialsStep(need, job.id) }
    }
    // The job may carry its own category (override); outside the person's categories it is not shown on the file.
    if (job && viewer.categoryScope?.limited && !(await jobInScope(admin, viewer.orgId, viewer.categoryScope, job.id))) job = null
    const listed = viewer.categoryScope?.limited ? rows.filter((r) => r.id === job?.id) : rows
    const loose = viewer.categoryScope?.limited ? await filterJobsToScope(admin, viewer.orgId, viewer.categoryScope, dealless) : dealless
    // Closers: only the jobs they sold (no read for anyone else).
    listJobs = (await filterJobsToOwn(admin, ownScopeOfViewer(viewer), [...listed, ...loose])).map((r) => ({ id: r.id, opportunity_id: oppOf.get(r.project_id ?? '') ?? null, job_number: r.job_number, status: r.status, sale_amount: r.sale_amount, scheduled_date: r.scheduled_date, created_at: r.created_at, allow_close_with_balance: r.allow_close_with_balance, close_balance_by: r.close_balance_by, billing_mode: (r as { billing_mode?: string | null }).billing_mode ?? null, property_id: (r as { property_id?: string | null }).property_id ?? null }))
  }

  const [proposals, contracts, orgProfile, visits] = await Promise.all([
    admin.from('proposals').select('id, status, accepted_at, total, opportunity_id, proposal_number, title, created_at, sent_at').in('opportunity_id', listDealIds).eq('org_id', viewer.orgId).limit(500),
    admin.from('order_form_contracts').select('id, quote_approval_id, status, agreement_type, signing_steps, signing_finalized_at, opportunity_id, created_at, customer_signed_at, pdf_url').in('opportunity_id', listDealIds).eq('org_id', viewer.orgId).limit(500),
    loadOrgProfile(admin, viewer.orgId),
    loadInspectionVisits(admin, viewer.orgId, dealId),
  ])
  // Closers: other reps' work on this customer, exists only (no query for anyone else).
  const otherWork = await otherWorkLinesOn(admin, ownScopeOfViewer(viewer), customerId, orgProfile.terms.job)
  const listQuotes = (proposals.data ?? []) as QuoteRow[]
  const listAgreements = (contracts.data ?? []) as AgreementRow[]
  // Everything below is about THIS deal.
  const proposalRows = listQuotes.filter((p) => !p.opportunity_id || p.opportunity_id === dealId) as Array<{ id: string; status: string | null; accepted_at?: string | null; total?: number | null }>
  const dealContracts = listAgreements.filter((c) => (!c.opportunity_id || c.opportunity_id === dealId) && c.status === 'completed')
  const proposalCount = proposalRows.length
  const acceptedProposalCount = proposalRows.filter((p) => p.status === 'accepted').length
  const declinedProposalCount = proposalRows.filter((p) => p.status === 'declined').length
  const contractRows = dealContracts as Array<{ quote_approval_id?: string | null }>
  const signedContract = contractRows.length > 0
  const approvedQuoteOnly = signedContract && contractRows.every((c) => !!c.quote_approval_id)

  const cancelled = job?.status === 'cancelled'
  // Won, no job: an active recurring plan on the customer means it is sold and running (plans link to the customer, not the deal).
  const won = dealRow.status === 'won'
  let activePlan = false
  if (won && !job) {
    const { count } = await admin.from('service_plans').select('id', { count: 'exact', head: true }).eq('customer_id', customerId).eq('org_id', viewer.orgId).eq('status', 'active').is('one_off_key', null).or('one_off.is.null,one_off.eq.false')
    activePlan = (count ?? 0) > 0
  }
  const byApproval = approvedQuoteOnly || (!signedContract && saleIsByApproval(orgProfile))
  // An accepted quote with no completed approval reads "Approved", unless the office voided the approval. Asked only then.
  let quote = quoteStanding(proposalRows, { cancelled, voidedApproval: false })
  if (byApproval && !signedContract && quote === 'accepted') {
    const { count, error } = await admin.from('order_form_contracts').select('id', { count: 'exact', head: true }).eq('opportunity_id', dealId).eq('org_id', viewer.orgId).eq('status', 'voided').not('quote_approval_id', 'is', null)
    if (error || (count ?? 0) > 0) quote = quoteStanding(proposalRows, { cancelled, voidedApproval: true })
  }
  const stages = buildStages({
    // The same answer the Sales tab's Deal card reads (visitDone): done once an outcome is logged or the deal is past it.
    inspectionSet: visitDone({ outcome: ((dealsRes.data ?? []) as Array<{ id: string; inspection_outcome?: string | null }>).find((d) => d.id === dealId)?.inspection_outcome, hasProposal: proposalCount > 0, signed: signedContract, hasJob: !!job, appointmentCompleted: visits.completed }),
    hasProposal: proposalCount > 0,
    signed: signedContract,
    byApproval,
    quote,
    recurring: activePlan,
    job: job
      ? {
          status: job.status,
          scheduled: !!job.scheduled_date,
          completed: !!job.completed_at,
          paid: job.status === 'collected' || !!job.payroll_sent_at,
          cancelled,
        }
      : null,
  }, orgProfile.terms)

  const hasJob = !!job
  // Approved (the quote, or its completed approval) with no job: there is nothing to schedule, so never point at scheduling.
  // Display only: this creates no job and writes nothing.
  let unbooked: ApprovedNoJob | null = null
  if (saleIsByApproval(orgProfile) && !jobMade && dealRow.status !== 'lost' && (approvedQuoteOnly || (!signedContract && quote === 'accepted'))) {
    const found = await readApprovedNoJob(admin, viewer.orgId, proposalRows, contractRows.flatMap((c) => (c.quote_approval_id ? [c.quote_approval_id] : [])))
    unbooked = found && { ...found, barred: viewer.pricingBarred }
  }
  const stageNext = unbooked ? approvedNoJobNext(unbooked, orgProfile.terms) : nextAction(stages, cancelled, orgProfile.terms)
  // Never on a deal that has a job or was given up.
  const upload = job || dealRow.status === 'lost' ? null : await loadUpload(admin, viewer.orgId, dealId, { userId: profile.id, profile }, {
    unfinished: (dealContracts as unknown as Array<Parameters<typeof isUnfinishedUpload>[0]>).some(isUnfinishedUpload),
    signed: (dealContracts as Array<{ agreement_type?: string | null }>).some((c) => (SALE_AGREEMENT_TYPES as readonly string[]).includes(c.agreement_type ?? '')),
    quoteGiven: hasGivenQuote(proposalRows),
  })
  const canBill = await callerCanAccessJobBilling(admin, profile)
  const prefs = (profile as { ui_prefs?: Record<string, unknown> | null }).ui_prefs ?? null
  const pinned = await getPinned(admin, viewer, dealRow, Date.now(), dealJobIds)
  // Work category (customers.category): read separately so a missing column can never break the file.
  const [categories, categoryByCustomer, customerPerms] = await Promise.all([
    loadOrgCategories(admin, viewer.orgId),
    loadCustomerCategories(admin, viewer.orgId, [customerId]),
    resolveEffectivePermissionNames(admin, profile.id, profile),
  ])
  const canEditCategory =
    canEditCustomerRecordsFromPermissionNames(customerPerms) && (!isRepLikeCustomerRecordRole(profile.role) || dealRow.owner_user_id === profile.id)

  return {
    viewer,
    profile: { id: profile.id, org_id: profile.org_id, role: profile.role, full_name: profile.full_name ?? null, ui_prefs: prefs },
    customer: customerRes.data as FileCustomer,
    deal: dealRow,
    deals,
    job,
    projectId,
    stages,
    activePlan,
    hasAppointment: visits.booked,
    next: job ? await jobFileNext(admin, viewer.orgId, job, stageNext, canBill) : uploadNext(upload, stageNext, `/c/${customerId}/d/${dealId}`),
    upload,
    tabs: tabsFor(viewer, { hasJob }),
    tabLabels: tabLabelsFor(orgProfile.terms),
    proposalWord: orgProfile.terms.proposal,
    installWord: orgProfile.terms.install,
    landing: defaultTab(viewer, { hasJob }),
    pinned,
    canViewJobBilling: canBill,
    signedContract,
    approvedQuoteOnly,
    approvedNoJob: unbooked,
    proposalCount,
    acceptedProposalCount,
    declinedProposalCount,
    category: categoryByCustomer.get(customerId) ?? null,
    categories,
    canEditCategory,
    otherWork,
    records: { quotes: listQuotes, agreements: listAgreements, jobs: listJobs },
  }
})

/** The deal a customer's file should open on: the active one (job in flight), else the newest. */
export async function pickDefaultDeal(customerId: string): Promise<string | null> {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const { data } = await admin
    .from('opportunities')
    .select('id, status, created_at, owner_user_id, setter_user_id')
    .eq('customer_id', customerId)
    .eq('org_id', viewer.orgId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
  const refs = await dealRefsFor(admin, viewer.orgId, (data ?? []).map((d) => (d as { id: string }).id))
  const readable = (data ?? []).filter((d) => canOpenDeal(viewer, refs.get((d as { id: string }).id) ?? (d as never))) as Array<{ id: string; status: string }>
  return pickDefaultDealRow(readable)?.id ?? null
}
