import { mayQuote } from '@/lib/customer-file/quote-href'
import { lastLinkSends } from '@/lib/quotes/last-sent'
import { cache } from 'react'
import { jobFileNext, jobNextNeedsReads, loadUpload, uploadNext, type Next, type Upload } from '@/lib/customer-file/job-next'
import { pickDefaultDealRow } from '@/lib/customer-file/default-deal'
import { notFound } from 'next/navigation'
import { hasGivenQuote } from '@/lib/contracts/live-quotes'
import { isUnfinishedUpload } from '@/lib/contracts/terms'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'

import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { fileDb } from '@/lib/customer-file/db'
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
import { approvedNoJobNext, buildStages, dealTakesNoMoreQuotes, nextAction, quoteStanding, quotesToFollowUp, saleIsByApproval, visitDone, visitSkipped, type ApprovedNoJob, type StageStep } from '@/lib/customer-file/stage'
import { dealRefOf, dealRefsFor, getPinned, loadDeal, type ThreadMessage } from '@/lib/threads/get-thread'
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
  /**
   * A job whose next step has to read trades, materials or payments: the answer, on its way (`next` is null meanwhile). The
   * header streams it in, so the rest of the file does not wait for it.
   */
  nextLater?: Promise<Next>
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
  /** Set when this deal takes no more quotes (`dealTakesNoMoreQuotes`): "New quote" starts a new deal first, for who may make one. */
  newWork?: { mayStart: boolean }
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
  const { profile } = await requireAuth({ next: `/c/${encodeURIComponent(customerId)}/d/${encodeURIComponent(dealId)}` })
  const admin = fileDb()
  const viewer = await resolveThreadViewer(admin, profile)
  const orgId = viewer.orgId

  // Reads that do not depend on each other go together; nothing is returned unless the access checks below pass.
  const [dealRow, customerRes, dealsRes] = await Promise.all([
    loadDeal(admin, orgId, dealId, viewer.categoryScope),
    admin.from('customers').select('id, name, phone, email, address_text').eq('id', customerId).eq('org_id', orgId).maybeSingle(),
    admin.from('opportunities').select('id, address_text, status, created_at, owner_user_id, setter_user_id, inspection_outcome').eq('customer_id', customerId).eq('org_id', orgId).order('created_at', { ascending: false }),
  ])
  if (!dealRow || dealRow.customer_id !== customerId || !canOpenDeal(viewer, dealRow)) notFound()
  if (!customerRes.data) notFound()

  const allDeals = (dealsRes.data ?? []) as Array<FileDealSummary & { owner_user_id: string | null; setter_user_id: string | null; inspection_outcome?: string | null }>
  // Category limits are per job and customer, so a limited viewer's list stays on this deal (whose job is checked below).
  const readIds = viewer.categoryScope?.limited ? [dealId] : Array.from(new Set([dealId, ...allDeals.map((d) => d.id)]))
  const [dealRefs, projectRes, proposals, contracts, orgProfile, visits] = await Promise.all([
    // This deal's people came with loadDeal: only other deals need a read.
    dealRefsFor(admin, orgId, allDeals.map((d) => d.id).filter((id) => id !== dealId)),
    admin.from('projects').select('id, opportunity_id').in('opportunity_id', readIds).eq('org_id', orgId).order('created_at', { ascending: false }),
    admin.from('proposals').select('id, status, accepted_at, total, opportunity_id, proposal_number, title, created_at, sent_at').in('opportunity_id', readIds).eq('org_id', orgId).limit(500),
    admin.from('order_form_contracts').select('id, quote_approval_id, status, agreement_type, signing_steps, signing_finalized_at, opportunity_id, created_at, customer_signed_at, pdf_url').in('opportunity_id', readIds).eq('org_id', orgId).limit(500),
    loadOrgProfile(admin, orgId),
    loadInspectionVisits(admin, orgId, dealId),
  ])
  dealRefs.set(dealId, dealRefOf(dealRow))
  const deals = allDeals.filter((d) => canOpenDeal(viewer, dealRefs.get(d.id) ?? d)).map(({ id, address_text, status, created_at }) => ({ id, address_text, status, created_at }))

  // The list's deals: every deal of this customer the viewer may open. Rows of any other deal are dropped here.
  const listDealIds = viewer.categoryScope?.limited ? [dealId] : Array.from(new Set([dealId, ...deals.map((d) => d.id)]))
  const onDeals = new Set(listDealIds)
  const onList = <T extends { opportunity_id?: string | null }>(rows: T[]) => rows.filter((r) => !r.opportunity_id || onDeals.has(r.opportunity_id))
  const projects = ((projectRes.data ?? []) as Array<{ id: string; opportunity_id: string }>).filter((p) => onDeals.has(p.opportunity_id))
  const projectId = projects.find((p) => p.opportunity_id === dealId)?.id ?? null

  // ONE read: the jobs of these deals, and this customer's jobs with no deal at all (a builder's lot jobs hang on a bare project).
  const inProjects = projects.length ? `project_id.in.(${projects.map((p) => p.id).join(',')}),` : ''
  const { data: jobData } = await admin
    .from('production_jobs')
    .select('id, job_number, status, project_id, customer_id, linked_proposal_id, accepted_proposal_id, sale_amount, scheduled_date, completed_at, payroll_sent_at, allow_close_with_balance, close_balance_by, materials_status, materials_eta, job_source, created_at, billing_mode, property_id, wrapper:projects(opportunity_id)')
    .or(`${inProjects}customer_id.eq.${customerId}`)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  type Read = FileJob & { allow_close_with_balance?: boolean | null; close_balance_by?: string | null; created_at?: string | null; customer_id?: string | null; wrapper?: { opportunity_id: string | null } | null }
  const all = (jobData ?? []) as unknown as Read[]
  const oppOf = new Map(projects.map((p) => [p.id, p.opportunity_id]))
  const rows = all.filter((r) => oppOf.has(r.project_id ?? ''))
  // A job on a deal this viewer may not open is not "no deal": only a job whose project names no deal at all.
  const dealless = all.filter((r) => !oppOf.has(r.project_id ?? '') && !r.wrapper?.opportunity_id)
  const dealProjects = new Set(projects.filter((p) => p.opportunity_id === dealId).map((p) => p.id))
  // Every job of THIS deal (getPinned reads job notes by them: already read here).
  const dealJobIds = rows.filter((r) => dealProjects.has(r.project_id ?? '')).map((r) => r.id)
  let job: FileJob | null = rows.find((r) => r.project_id === projectId) ?? null
  // A job outside the person's categories is hidden below, but it exists.
  const jobMade = !!job

  // Everything below is about THIS deal.
  const listQuotes = onList((proposals.data ?? []) as QuoteRow[])
  const listAgreements = onList((contracts.data ?? []) as AgreementRow[])
  const proposalRows = listQuotes.filter((p) => !p.opportunity_id || p.opportunity_id === dealId) as Array<{ id: string; status: string | null; accepted_at?: string | null; total?: number | null }>
  const dealContracts = listAgreements.filter((c) => (!c.opportunity_id || c.opportunity_id === dealId) && c.status === 'completed')
  const proposalCount = proposalRows.length
  const acceptedProposalCount = proposalRows.filter((p) => p.status === 'accepted').length
  const declinedProposalCount = proposalRows.filter((p) => p.status === 'declined').length
  const contractRows = dealContracts as Array<{ quote_approval_id?: string | null }>
  const signedContract = contractRows.length > 0
  const approvedQuoteOnly = signedContract && contractRows.every((c) => !!c.quote_approval_id)

  const [need, jobOk, loose, otherWork, canBill, pinned, categories, categoryByCustomer, customerPerms] = await Promise.all([
    job ? loadMaterialsNeed(admin, orgId, [{ ...job } as unknown as { id: string } & Record<string, unknown>]) : null,
    // The job may carry its own category (override); outside the person's categories it is not shown on the file.
    job && viewer.categoryScope?.limited ? jobInScope(admin, orgId, viewer.categoryScope, job.id) : true,
    viewer.categoryScope?.limited ? filterJobsToScope(admin, orgId, viewer.categoryScope, dealless) : dealless,
    // Closers: other reps' work on this customer, exists only (no query for anyone else).
    otherWorkLinesOn(admin, ownScopeOfViewer(viewer), customerId, orgProfile.terms.job),
    callerCanAccessJobBilling(admin, profile),
    getPinned(admin, viewer, dealRow, Date.now(), dealJobIds),
    // Work category (customers.category): read separately so a missing column can never break the file.
    loadOrgCategories(admin, orgId),
    loadCustomerCategories(admin, orgId, [customerId]),
    resolveEffectivePermissionNames(admin, profile.id, profile),
  ])
  if (job && need) job = { ...job, materials_step: jobHasMaterialsStep(need, job.id) }
  if (!jobOk) job = null
  const listed = viewer.categoryScope?.limited ? rows.filter((r) => r.id === job?.id) : rows

  const cancelled = job?.status === 'cancelled'
  const byApproval = approvedQuoteOnly || (!signedContract && saleIsByApproval(orgProfile))
  // An accepted quote with no completed approval reads "Approved", unless the office voided the approval. Asked only then.
  let quote = quoteStanding(proposalRows, { cancelled, voidedApproval: false })
  const [ownJobs, plans, voided, upload] = await Promise.all([
    // Closers: only the jobs they sold (no read for anyone else).
    filterJobsToOwn(admin, ownScopeOfViewer(viewer), [...listed, ...loose]),
    // Won, no job: an active recurring plan on the customer means it is sold and running (plans link to the customer, not the deal).
    dealRow.status === 'won' && !job
      ? admin.from('service_plans').select('id', { count: 'exact', head: true }).eq('customer_id', customerId).eq('org_id', orgId).eq('status', 'active').is('one_off_key', null).or('one_off.is.null,one_off.eq.false')
      : null,
    byApproval && !signedContract && quote === 'accepted'
      ? admin.from('order_form_contracts').select('id', { count: 'exact', head: true }).eq('opportunity_id', dealId).eq('org_id', orgId).eq('status', 'voided').not('quote_approval_id', 'is', null)
      : null,
    // Never on a deal that has a job or was given up.
    job || dealRow.status === 'lost'
      ? null
      : loadUpload(admin, orgId, dealId, { userId: profile.id, profile }, {
          unfinished: (dealContracts as unknown as Array<Parameters<typeof isUnfinishedUpload>[0]>).some(isUnfinishedUpload),
          signed: (dealContracts as Array<{ agreement_type?: string | null }>).some((c) => (SALE_AGREEMENT_TYPES as readonly string[]).includes(c.agreement_type ?? '')),
          quoteGiven: hasGivenQuote(proposalRows),
        }),
  ])
  const listJobs: JobRow[] = ownJobs.map((r) => ({ id: r.id, opportunity_id: oppOf.get(r.project_id ?? '') ?? null, job_number: r.job_number, status: r.status, sale_amount: r.sale_amount, scheduled_date: r.scheduled_date, created_at: r.created_at, allow_close_with_balance: r.allow_close_with_balance, close_balance_by: r.close_balance_by, billing_mode: (r as { billing_mode?: string | null }).billing_mode ?? null, property_id: (r as { property_id?: string | null }).property_id ?? null }))
  const activePlan = (plans?.count ?? 0) > 0
  if (voided && (voided.error || (voided.count ?? 0) > 0)) quote = quoteStanding(proposalRows, { cancelled, voidedApproval: true })

  const stages = buildStages({
    // The same answer the Sales tab's Deal card reads (visitDone): done once an outcome is logged or the deal is past it.
    inspectionSet: visitDone({ outcome: allDeals.find((d) => d.id === dealId)?.inspection_outcome, hasProposal: proposalCount > 0, signed: signedContract, hasJob: !!job, appointmentCompleted: visits.completed }),
    inspectionSkipped: visitSkipped({ outcome: allDeals.find((d) => d.id === dealId)?.inspection_outcome, hasProposal: proposalCount > 0, signed: signedContract, hasJob: !!job, appointmentCompleted: visits.completed, appointmentBooked: visits.booked }),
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
    const found = await readApprovedNoJob(admin, orgId, proposalRows, contractRows.flatMap((c) => (c.quote_approval_id ? [c.quote_approval_id] : [])))
    unbooked = found && { ...found, barred: viewer.pricingBarred }
  }
  // "Follow up" only when the quote alone is out on an open deal: an agreement out for signature is still "Get it signed".
  const waiting = quotesToFollowUp(listQuotes as Array<{ id: string; opportunity_id?: string | null; status: string | null; accepted_at?: string | null; sent_at?: string | null; created_at?: string | null }>, listAgreements as Array<{ opportunity_id?: string | null; status?: string | null; agreement_type?: string | null }>, { id: dealId, status: dealRow.status })
  const followUp = waiting.length > 0 && stages.some((s) => s.sent)
  const steps = followUp ? stages : stages.map(({ sent: _sent, ...s }) => s)
  let stageNext: Next = unbooked ? approvedNoJobNext(unbooked, orgProfile.terms) : nextAction(steps, cancelled, orgProfile.terms)
  // "Follow up" opens the quote that was sent last (send it again, see whether it was opened), for someone who may open quotes.
  if (stageNext && !unbooked && followUp && mayQuote(tabsFor(viewer, { hasJob }), viewer)) {
    const sends = waiting.length > 1 ? await lastLinkSends(admin, orgId, waiting.map((q) => q.id)) : new Map<string, string>()
    const at = (q: (typeof waiting)[number]) => Date.parse(sends.get(q.id) || q.sent_at || q.created_at || '') || 0
    stageNext = { ...stageNext, href: `/proposals/${[...waiting].sort((a, b) => at(b) - at(a))[0].id}` }
  }
  // With a job, the step's own button runs in the job section (schedule dialog / Mark Job Complete).
  const openStep = steps.find((s) => s.state === 'current')?.key
  if (job && stageNext && (openStep === 'scheduled' || openStep === 'installed')) stageNext = { ...stageNext, act: openStep === 'scheduled' ? 'schedule' : 'complete' }
  const prefs = (profile as { ui_prefs?: Record<string, unknown> | null }).ui_prefs ?? null
  const jobNext = job ? jobFileNext(admin, orgId, job, stageNext, canBill) : null
  const waits = !!job && jobNextNeedsReads(job.status, stageNext)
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
    next: jobNext ? (waits ? null : await jobNext) : uploadNext(upload, stageNext, `/c/${customerId}/d/${dealId}`),
    ...(jobNext && waits ? { nextLater: jobNext } : {}),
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
    ...(dealTakesNoMoreQuotes(orgProfile, { approvedQuoteOnly, signed: signedContract, acceptedQuote: quote === 'accepted' }) ? { newWork: { mayStart: canEditCustomerRecordsFromPermissionNames(customerPerms) } } : {}),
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
  const { profile } = await requireAuth({ next: `/c/${encodeURIComponent(customerId)}` })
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
