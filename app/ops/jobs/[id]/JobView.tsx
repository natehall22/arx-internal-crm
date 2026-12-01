import { jobHiddenFrom } from '@/lib/category-scope'
import { sumCollectedCents } from '@/lib/job-collection'
import { requireAuth } from '@/lib/auth'
import { clientOrgProfile, loadOrgProfile, t } from '@/lib/org-profile'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import CustomFieldsCard from '@/components/custom-fields/CustomFieldsCard'
import { fieldsToShow } from '@/lib/custom-fields'
import { customFieldRecordAccess } from '@/lib/custom-fields-access'
import { loadCustomFieldDefinitions, loadCustomFieldValues } from '@/lib/custom-fields-db'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { notFound, redirect } from 'next/navigation'
import JobDetailClient from './JobDetailClient'
import { livePlanCountForProposal } from '@/lib/quotes/recurring-plans'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { redactProductionJobFinancialSummaryFields, resolveOpsAccess } from '@/lib/ops-access'
import { buildJobSoldScope, type JobSoldScope } from '@/lib/job-sold-scope'
import { isSuperAdmin } from '@/lib/super-admin'
import {
  resolveMaterialsCoverageOverrides,
  type MaterialsCoverageOverrides,
} from '@/lib/materials-coverage-overrides'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import JobClockCard from '@/components/time/JobClockCard'
import JobHourlyCard from '@/components/billing/JobHourlyCard'
import { resolveHourlyAccess } from '@/lib/hourly-billing-access'
import { loadJobCatchUpSettings, loadJobCatchUps } from '@/lib/job-catch-up-db'
import type { JobCatchUpResult } from '@/lib/job-catch-up'
import { getOrgBrand } from '@/lib/org-brand'
import { lotLabel } from '@/lib/properties'
import { loadLotJobInfo, type LotJobInfo } from '@/lib/lot-job-info'
import { MIXED_JOB_TYPE, loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { orgDb } from '@/lib/supabase/org-db'
import { loadMaterialsNeed } from '@/lib/job-materials-need'

interface PageProps {
  params: { id: string }
  /** Inside the Customer File (/c/…/job): no Nav, no legacy notes card. */
  embedded?: boolean
  /** Deep link: which of the five job tabs to open (the route segment). */
  initialTab?: string | null
  /** The Customer File thread, shown as the Notes tab on a phone (the file's side panel carries it on a desktop). */
  notesSlot?: React.ReactNode
}

type FinancialSourceProposalOption = {
  id: string
  proposal_number: string | null
  financing_lender_name: string | null
  financing_term_months: number | null
  financing_rate: number | null
  dealer_fee_percent: number | null
  dealer_fee_amount: number | null
  subtotal: number | null
  accepted_at: string | null
  updated_at: string | null
}

const jobSelectWithPaymentMethod = `
  *,
  assigned_crew:crews(id, name, color, phone),
  assigned_sub:sub_contractors(id, company_name, contact_name, phone),
  customer:customers(id, name, phone, email),
  salesperson:users!production_jobs_salesperson_id_fkey(id, full_name),
  project:projects(id, opportunity_id, scope_of_work, product_summary, ops_notes, permits_status, install_date, project_review, payment_method, sold_roof_squares, customers(id, name, phone, email), leads(id, homeowner_name, phone, email))
`

const jobSelectWithoutPaymentMethod = `
  *,
  assigned_crew:crews(id, name, color, phone),
  assigned_sub:sub_contractors(id, company_name, contact_name, phone),
  customer:customers(id, name, phone, email),
  salesperson:users!production_jobs_salesperson_id_fkey(id, full_name),
  project:projects(id, opportunity_id, scope_of_work, product_summary, ops_notes, permits_status, install_date, project_review, sold_roof_squares, customers(id, name, phone, email), leads(id, homeowner_name, phone, email))
`

/** The job page body, shared by /ops/jobs/[id] and the Customer File's Job tab. */
export default async function JobView({ params, embedded = false, initialTab = null, notesSlot }: PageProps) {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const { canJobBoard, canViewJobFinancials, canDeleteProductionJob, canEditJobs } = await resolveOpsAccess(
    admin,
    authUser.id,
    profile
  )
  if (!canJobBoard) {
    redirect('/dashboard')
  }

  /** Matches PATCH /financial-source RBAC once user can reach this page with job-board access */
  const canEditFinancialSource = canViewJobFinancials
  const supabase = createClient()

  const canViewJobBilling = await callerCanAccessJobBilling(admin, profile)

  const jobQueryWithPaymentMethod = supabase
    .from('production_jobs')
    .select(jobSelectWithPaymentMethod)
    .eq('id', params.id)
    .eq('org_id', profile.org_id)
    .single()

  const jobResWithPaymentMethod = await jobQueryWithPaymentMethod
  const shouldFallbackToLegacyProjectShape = !!jobResWithPaymentMethod.error

  const jobResult = shouldFallbackToLegacyProjectShape
    ? await supabase
        .from('production_jobs')
        .select(jobSelectWithoutPaymentMethod)
        .eq('id', params.id)
        .eq('org_id', profile.org_id)
        .single()
    : jobResWithPaymentMethod

  const [jobRes, orgCoverageRes] = await Promise.all([
    Promise.resolve(jobResult),
    supabase
      .from('orgs')
      .select(
        'starter_lf_per_bundle, cap_lf_per_bundle, underlayment_sq_per_roll, ridge_vent_lf_per_piece, ridge_vent_end_setback_ft, ice_water_lf_per_roll'
      )
      .eq('id', profile.org_id)
      .maybeSingle(),
  ])

  if (!jobRes.data) {
    notFound()
  }
  // Limited to some work categories: a job outside them is "not found".
  if (await jobHiddenFrom(admin, profile, params.id)) notFound()

  const rawProject = Array.isArray(jobRes.data.project) ? jobRes.data.project[0] : jobRes.data.project
  const rawCustomer = Array.isArray(jobRes.data.customer) ? jobRes.data.customer[0] : jobRes.data.customer
  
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
        email: projectLead.email,
      }
    }
  }

  // Find the opportunity_id for this job - needed to find accepted proposals
  let opportunityId: string | null = null
  // Also track the signed sale agreement PDF URL
  let installationAgreement: { pdf_url: string | null; status: string; agreement_type?: string | null } | null = null
  
  if (jobRes.data.project_id) {
    // Check order_form_contracts for the opportunity that created this project
    try {
      const { data: contracts } = await supabase
        .from('order_form_contracts')
        .select('opportunity_id, pdf_url, status, agreement_type')
        .eq('status', 'completed')
        .in('agreement_type', ['installation', 'repair'])
        .not('opportunity_id', 'is', null)
      
      if (contracts && contracts.length > 0) {
        // Find which contract's opportunity matches this job's address
        for (const contract of contracts) {
          if (contract.opportunity_id) {
            const { data: opp } = await supabase
              .from('opportunities')
              .select('id, address_text')
              .eq('id', contract.opportunity_id)
              .single()
            
            if (opp && opp.address_text === jobRes.data.address_text) {
              opportunityId = opp.id
              // Found the matching contract - store the PDF URL
              installationAgreement = {
                pdf_url: contract.pdf_url,
                status: contract.status,
                agreement_type: contract.agreement_type,
              }
              break
            }
          }
        }
      }
    } catch (e) {
      // order_form_contracts table might not exist
    }
    
    // Fallback: Find opportunity by matching address
    if (!opportunityId && jobRes.data.address_text) {
      const { data: opportunities } = await supabase
        .from('opportunities')
        .select('id')
        .eq('org_id', profile.org_id)
        .eq('address_text', jobRes.data.address_text)
        .limit(1)
      
      if (opportunities && opportunities.length > 0) {
        opportunityId = opportunities[0].id
        
        // Also try to get the signed sale agreement for this opportunity
        if (!installationAgreement) {
          try {
            const { data: contractData } = await supabase
              .from('order_form_contracts')
              .select('pdf_url, status, agreement_type')
              .eq('opportunity_id', opportunityId)
              .eq('status', 'completed')
              .in('agreement_type', ['installation', 'repair'])
              .order('created_at', { ascending: false })
              .limit(1)
            
            if (contractData && contractData.length > 0) {
              installationAgreement = {
                pdf_url: contractData[0].pdf_url,
                status: contractData[0].status,
                agreement_type: contractData[0].agreement_type,
              }
            }
          } catch (e) {
            // Ignore errors
          }
        }
      }
    }
  }

  const supabaseService = createServiceClient()

  // Original contract + change orders (same sources as /projects/[id])
  let originalContract: {
    id: string
    project_cost: number
    created_at: string
    payment_method: string | null
  } | null = null
  let changeOrders: {
    id: string
    co_number: string
    signed_at: string
    customer_signed_at: string | null
    updated_total: number
    pdf_url: string | null
    pdf_storage_path?: string | null
    status: string
    signing_token: string | null
  }[] = []
  let amountCollected = 0

  if (jobRes.data.address_text) {
    try {
      const { data: contractByAddress } = await supabaseService
        .from('order_form_contracts')
        .select('id, project_cost, created_at, payment_method')
        .eq('org_id', profile.org_id)
        .eq('project_address', jobRes.data.address_text)
        .eq('status', 'completed')
        .order('created_at', { ascending: false })
        .limit(1)

      if (contractByAddress && contractByAddress.length > 0) {
        originalContract = contractByAddress[0]
      }

      if (!originalContract) {
        const { data: opportunities } = await supabaseService
          .from('opportunities')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('address_text', jobRes.data.address_text)
          .limit(1)

        if (opportunities && opportunities.length > 0) {
          const { data: contractByOpp } = await supabaseService
            .from('order_form_contracts')
            .select('id, project_cost, created_at, payment_method')
            .eq('opportunity_id', opportunities[0].id)
            .eq('status', 'completed')
            .order('created_at', { ascending: false })
            .limit(1)

          if (contractByOpp && contractByOpp.length > 0) {
            originalContract = contractByOpp[0]
          }
        }
      }
    } catch {
      // order_form_contracts may be unavailable
    }
  }

  if (jobRes.data.project_id) {
    try {
      const { data: coData } = await supabaseService
        .from('job_change_orders')
        .select(
          'id, co_number, signed_at, updated_total, pdf_url, pdf_storage_path, status, signing_token, customer_signed_at'
        )
        .eq('org_id', profile.org_id)
        .eq('project_id', jobRes.data.project_id)
        .neq('status', 'voided') // an unsigned change order that was replaced or cancelled (project tools) is not part of the contract
        .order('created_at', { ascending: true })

      if (coData) {
        changeOrders = coData as typeof changeOrders
      }
    } catch {
      // ignore
    }

    try {
      const { data: payments } = await supabaseService
        // org-scope-ok: job_payments gained org_id only for payments without a job (202611110060); jobRes is the job loaded with .eq(org_id, profile.org_id)
        .from('job_payments')
        .select('amount_cents, funding_status')
        .eq('job_id', jobRes.data.id)

      if (payments) {
        amountCollected = sumCollectedCents(payments) / 100
      }
    } catch {
      // ignore
    }
  }

  const projectCustomer = rawProject
    ? (Array.isArray(rawProject.customers) ? rawProject.customers[0] : rawProject.customers)
    : null
  const projectLead = rawProject
    ? (Array.isArray(rawProject.leads) ? rawProject.leads[0] : rawProject.leads)
    : null
  const customerName =
    customer?.name || projectCustomer?.name || projectLead?.homeowner_name || 'Customer'
  const customerEmail = customer?.email || projectCustomer?.email || projectLead?.email || null

  const currentContractTotal =
    changeOrders.length > 0
      ? changeOrders[changeOrders.length - 1].updated_total
      : (originalContract?.project_cost ?? jobRes.data.sale_amount ?? 0)

  const showChangeOrdersSection = Boolean(
    jobRes.data.project_id && (originalContract || jobRes.data.sale_amount != null)
  )

  // Financing metadata can live on proposal even when the job has core numbers already synced.
  let proposalFinancing:
    | {
        dealer_fee_amount: number | null
        dealer_fee_percent: number | null
        financing_program_id: string | null
        financing_lender_name: string | null
        financed_contract_total: number | null
        financing_term_months: number | null
        financing_rate: number | null
      }
    | undefined
  const jobRow = jobRes.data
  const missingDealerFeeOnJob =
    jobRow.dealer_fee_amount == null || Number(jobRow.dealer_fee_amount) === 0
  const explicitProposalId = jobRow.linked_proposal_id || jobRow.accepted_proposal_id || null
  const explicitPaymentMethod = jobRow.project?.payment_method || null
  const shouldTreatAsFinance =
    explicitPaymentMethod === 'finance' ||
    (explicitPaymentMethod == null && Boolean(jobRow.financing_program_id))
  const projectOppId =
    rawProject && typeof rawProject === 'object' && 'opportunity_id' in rawProject
      ? (rawProject as { opportunity_id?: string | null }).opportunity_id
      : null
  const resolvedOppId = opportunityId || projectOppId || null
  const shouldLoadProposalFinancing =
    shouldTreatAsFinance && (missingDealerFeeOnJob || Boolean(jobRow.financing_program_id) || explicitProposalId != null)
  if (shouldLoadProposalFinancing) {
    try {
      if (explicitProposalId) {
        const { data: prop } = await supabaseService
          .from('proposals')
          .select('dealer_fee_amount, dealer_fee_percent, financing_program_id, financing_lender_name, financed_contract_total, financing_term_months, financing_rate')
          .eq('org_id', profile.org_id)
          .eq('id', explicitProposalId)
          .maybeSingle()
        if (prop) proposalFinancing = prop
      }
      if (!proposalFinancing && !explicitProposalId && resolvedOppId) {
        const { data: prop } = await supabaseService
          .from('proposals')
          .select('dealer_fee_amount, dealer_fee_percent, financing_program_id, financing_lender_name, financed_contract_total, financing_term_months, financing_rate')
          .eq('org_id', profile.org_id)
          .eq('opportunity_id', resolvedOppId)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (prop) proposalFinancing = prop
      }
      if (!proposalFinancing && !explicitProposalId && jobRow.project_id) {
        const { data: prop } = await supabaseService
          .from('proposals')
          .select('dealer_fee_amount, dealer_fee_percent, financing_program_id, financing_lender_name, financed_contract_total, financing_term_months, financing_rate')
          .eq('org_id', profile.org_id)
          .eq('project_id', jobRow.project_id)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (prop) proposalFinancing = prop
      }
    } catch {
      // proposals table / RLS
    }
  }

  let payrollAttribution: {
    opportunity_id: string
    setter_user_id: string | null
    closer_user_id: string | null
    setter_name: string | null
    closer_name: string | null
  } | null = null

  if (resolvedOppId) {
    const { data: opp } = await supabaseService
      .from('opportunities')
      .select('setter_user_id, owner_user_id')
      .eq('id', resolvedOppId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (opp) {
      const setterId = opp.setter_user_id ?? null
      const closerId = opp.owner_user_id ?? null
      const ids = [setterId, closerId].filter((x): x is string => typeof x === 'string')
      const nameById = new Map<string, string>()
      if (ids.length > 0) {
        const { data: nameRows } = await supabaseService
          .from('users')
          .select('id, full_name')
          .eq('org_id', profile.org_id)
          .in('id', ids)
        for (const u of nameRows || []) {
          nameById.set(u.id, u.full_name || u.id)
        }
      }
      payrollAttribution = {
        opportunity_id: resolvedOppId,
        setter_user_id: setterId,
        closer_user_id: closerId,
        setter_name: setterId ? nameById.get(setterId) || null : null,
        closer_name: closerId ? nameById.get(closerId) || null : null,
      }
    }
  }

  // Customer-facing roof report (photo documentation PDF), if the field rep built one on the opportunity.
  let roofReport: { id: string; pdf_generated_at: string | null } | null = null
  if (resolvedOppId) {
    const { data: report } = await supabaseService
      .from('inspection_reports')
      .select('id, pdf_generated_at')
      .eq('opportunity_id', resolvedOppId)
      .eq('org_id', profile.org_id)
      .not('pdf_generated_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    roofReport = report ?? null
  }

  let soldScope: JobSoldScope | null = null
  let financialSourceProposalOptions: FinancialSourceProposalOption[] = []

  if (canEditFinancialSource) {
    try {
      const proposalMap = new Map<string, FinancialSourceProposalOption>()
      const selectColumns =
        'id, proposal_number, financing_lender_name, financing_term_months, financing_rate, dealer_fee_percent, dealer_fee_amount, subtotal, accepted_at, updated_at'

      if (resolvedOppId) {
        const { data: opportunityProposals } = await supabaseService
          .from('proposals')
          .select(selectColumns)
          .eq('org_id', profile.org_id)
          .eq('opportunity_id', resolvedOppId)
          .order('updated_at', { ascending: false })
        for (const proposal of opportunityProposals || []) {
          proposalMap.set(proposal.id, proposal)
        }
      }

      if (jobRow.project_id) {
        const { data: projectProposals } = await supabaseService
          .from('proposals')
          .select(selectColumns)
          .eq('org_id', profile.org_id)
          .eq('project_id', jobRow.project_id)
          .order('updated_at', { ascending: false })
        for (const proposal of projectProposals || []) {
          proposalMap.set(proposal.id, proposal)
        }
      }

      if (explicitProposalId && !proposalMap.has(explicitProposalId)) {
        const { data: explicitProposal } = await supabaseService
          .from('proposals')
          .select(selectColumns)
          .eq('org_id', profile.org_id)
          .eq('id', explicitProposalId)
          .maybeSingle()
        if (explicitProposal) {
          proposalMap.set(explicitProposal.id, explicitProposal)
        }
      }

      financialSourceProposalOptions = Array.from(proposalMap.values()).sort((a, b) => {
        const left = new Date(a.accepted_at || a.updated_at || 0).getTime()
        const right = new Date(b.accepted_at || b.updated_at || 0).getTime()
        return right - left
      })
    } catch {
      financialSourceProposalOptions = []
    }
  }

  try {
    soldScope = await buildJobSoldScope({
      admin: supabaseService,
      orgId: profile.org_id,
      job: jobRes.data,
      // This page resolves the opportunity from the signed contract / address match before
      // falling back to the project, which is richer than the shared default chain.
      opportunityId: resolvedOppId,
    })
  } catch {
    soldScope = null
  }

  const materialsNeed = await loadMaterialsNeed(admin, profile.org_id, [jobRes.data as { id: string } & Record<string, unknown>])
  const transformedJob = redactProductionJobFinancialSummaryFields(
    {
      ...jobRes.data,
      collected_cents: Math.round(amountCollected * 100),
      dealer_fee_amount: shouldTreatAsFinance
        ? (proposalFinancing?.dealer_fee_amount ?? jobRes.data.dealer_fee_amount)
        : jobRes.data.dealer_fee_amount,
      dealer_fee_percent: shouldTreatAsFinance
        ? (proposalFinancing?.dealer_fee_percent ?? jobRes.data.dealer_fee_percent)
        : jobRes.data.dealer_fee_percent,
      financing_program_id: shouldTreatAsFinance
        ? (proposalFinancing?.financing_program_id ?? jobRes.data.financing_program_id)
        : null,
      financing_lender_name: shouldTreatAsFinance ? (proposalFinancing?.financing_lender_name ?? null) : null,
      financed_contract_total: shouldTreatAsFinance ? (proposalFinancing?.financed_contract_total ?? null) : null,
      financing_term_months: shouldTreatAsFinance ? (proposalFinancing?.financing_term_months ?? null) : null,
      financing_rate: shouldTreatAsFinance ? (proposalFinancing?.financing_rate ?? null) : null,
      assigned_crew: Array.isArray(jobRes.data.assigned_crew) ? jobRes.data.assigned_crew[0] : jobRes.data.assigned_crew,
      assigned_sub: Array.isArray(jobRes.data.assigned_sub) ? jobRes.data.assigned_sub[0] : jobRes.data.assigned_sub,
      customer: customer,
      salesperson: Array.isArray(jobRes.data.salesperson) ? jobRes.data.salesperson[0] : jobRes.data.salesperson,
      project: rawProject,
      opportunity_id: resolvedOppId,
      installation_agreement: installationAgreement,
      payroll_attribution: payrollAttribution,
      roof_report: roofReport,
      sold_scope: soldScope,
      // false = no materials step on this job (a lawn job that sold nothing needing an order). Left out for roofing.
      ...(materialsNeed.policy === 'per_job' ? { needs_materials: materialsNeed.jobIds.has(jobRes.data.id) } : {}),
    } as Record<string, unknown>,
    canViewJobFinancials
  )

  // Sale credit is confirmed at contract signing; afterwards only an owner (super admin) may
  // change it, with a reason (enforced again in PATCH /api/opportunities/[id]).
  const canEditPayrollAttribution = isSuperAdmin(profile)

  const materialsCoverageOverrides: MaterialsCoverageOverrides = resolveMaterialsCoverageOverrides(
    orgCoverageRes.data
  )

  /**
   * Payment method for the top-of-job stripe. `projects.payment_method` wins because that is what
   * the "Edit source" control writes — otherwise changing the source would not move the stripe.
   * It is null on most rows today, so the signed contract is the real fallback. Deliberately
   * resolves to null rather than assuming cash: a wrong stripe is worse than an honest blank.
   */
  const resolvedPaymentMethod: string | null =
    (rawProject && typeof rawProject === 'object' && 'payment_method' in rawProject
      ? (rawProject as { payment_method?: string | null }).payment_method ?? null
      : null) ??
    originalContract?.payment_method ??
    (jobRes.data.financing_program_id ? 'finance' : null)

  // "Where this stands" (org setting, off by default). Paid / waiting on payment only for people who see billing today.
  let catchUp: JobCatchUpResult | null = null
  const catchUpSettings = await loadJobCatchUpSettings(admin, profile.org_id)
  if (catchUpSettings.enabled) {
    try {
      const byJob = await loadJobCatchUps(admin, profile.org_id, profile, [jobRes.data.id], { stuckDays: catchUpSettings.stuckDays, showPayment: canViewJobBilling })
      catchUp = byJob.get(jobRes.data.id) ?? null
    } catch (error) {
      console.error('[job-catch-up] job page load failed', error)
    }
  }

  // Industry profile (lib/org-profile.ts): its feature map is the same rule getOrgFeatures used; its words paint first time.
  const orgProfile = await loadOrgProfile(createServiceClient(), profile.org_id)
  const orgBrand = await getOrgBrand(createServiceClient(), profile.org_id)

  // The company's own job fields (Settings → Custom fields). Nothing loads or renders for a company without any.
  let detailsSlot: React.ReactNode = null
  const jobFieldDefs = (await loadCustomFieldDefinitions(admin, profile.org_id, 'job')).definitions
  if (jobFieldDefs.length > 0) {
    const values = (await loadCustomFieldValues(admin, profile.org_id, 'job', jobRes.data.id)) ?? {}
    if (fieldsToShow(jobFieldDefs, 'job', values).length > 0) {
      const access = await customFieldRecordAccess(admin, await resolveThreadViewer(admin, profile), 'job', jobRes.data.id)
      detailsSlot = <CustomFieldsCard entity="job" recordId={jobRes.data.id} definitions={jobFieldDefs} initialValues={values} canEdit={access.edit} title={`${t(orgProfile, 'job')} details`} />
    }
  }

  // The time clock card (company switch on): clock yourself / your crew in on this job.
  if (orgProfile.features.timeTracking) {
    const jobNumber = (jobRes.data as { job_number?: string | null }).job_number
    const clockCard = <JobClockCard jobId={jobRes.data.id} jobLabel={jobNumber ? `job ${jobNumber}` : 'this job'} />
    detailsSlot = detailsSlot ? (
      <div className="flex flex-col gap-4">
        {clockCard}
        {detailsSlot}
      </div>
    ) : (
      clockCard
    )
  }

  // Billed by the hour (company switch on): this job's billing setup — as sold, or time & materials (lib/hourly-billing.ts).
  // It lives in the Money tab (billingSlot), never on the overview, for the people the hourly module itself lets see a job's billing setup
  // (resolveHourlyAccess.viewJob: money:record, or jobs:edit with reports:financials) — one rule, the card's own API uses it too.
  const billingSlot: React.ReactNode = orgProfile.features.hourlyBilling && (await resolveHourlyAccess(admin, profile)).viewJob ? <JobHourlyCard jobId={jobRes.data.id} /> : null

  // Property tools: "Lot 14 · Oak Ridge" under the customer name when the job's property is a builder's lot.
  let lot: string | null = null
  const propertyId = (jobRes.data as { property_id?: string | null }).property_id
  if (orgProfile.features.projectTools && propertyId) {
    const { data: prop } = await orgDb(admin, profile.org_id).from('properties').select('community, lot').eq('id', propertyId).maybeSingle()
    lot = lotLabel(prop as { community: string | null; lot: string | null } | null)
  }

  // A builder's lot job: its development agreement, PO # and four-step progress (lib/lot-job-info.ts). Only with property tools on.
  let lotJob: LotJobInfo | null = null
  if (orgProfile.features.projectTools && propertyId) {
    lotJob = await loadLotJobInfo(admin, profile.org_id, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id }, jobRes.data as { id: string; status: string | null; scheduled_date: string | null; completed_at: string | null }).catch((e) => {
      console.error('[lot-job] load failed', e)
      return null
    })
  }
  // The type tag: the original company keeps the raw type. Other industries show the trade's own name, and a job of several trades shows nothing (no raw "mixed").
  const jobTypeLabel: string | null | undefined =
    orgProfile.id === 'roofing' ? undefined : (jobRes.data as { job_type?: string | null }).job_type === MIXED_JOB_TYPE ? null : tradeLabel((jobRes.data as { job_type?: string | null }).job_type, await loadOrgTrades(admin, profile.org_id))

  return (
    <JobDetailClient
      lotJob={lotJob}
      jobTypeLabel={jobTypeLabel}
      lotLabel={lot}
      detailsSlot={detailsSlot}
      billingSlot={billingSlot}
      orgFeatures={orgProfile.features}
      quotePlanCount={orgProfile.features.servicePlans ? await livePlanCountForProposal(admin, profile.org_id, jobRow.accepted_proposal_id ?? null) : 0}
      orgProfile={clientOrgProfile(orgProfile)}
      catchUp={catchUp}
      embedded={embedded}
      v2={(profile as { ui_prefs?: { jobPageV2?: unknown } | null }).ui_prefs?.jobPageV2 === true}
      initialTab={initialTab}
      notesSlot={notesSlot}
      initialJob={transformedJob as any}
      paymentMethod={resolvedPaymentMethod}
      materialsCoverageOverrides={materialsCoverageOverrides}
      userRole={profile.role}
      canViewProfitability={canViewJobFinancials}
      canViewReportFinancials={hasFinancials(await resolveEffectivePermissionNames(admin, authUser.id, profile))}
      companyShortName={orgBrand.shortName || orgBrand.name}
      canDeleteProductionJob={canDeleteProductionJob}
      canEditJobs={canEditJobs}
      canViewJobBilling={canViewJobBilling}
      canEditPayrollAttribution={canEditPayrollAttribution}
      isSuperAdmin={isSuperAdmin(profile)}
      canEditFinancialSource={canEditFinancialSource}
      financialSourceProposalOptions={financialSourceProposalOptions}
      changeOrdersSection={
        showChangeOrdersSection
          ? {
              projectId: jobRes.data.project_id,
              projectAddress: jobRes.data.address_text || '',
              customerName,
              customerEmail,
              originalContractAmount: currentContractTotal,
              originalContractDate: originalContract?.created_at?.split('T')[0] ?? null,
              originalContractId: originalContract?.id ?? null,
              paymentMethod:
                originalContract?.payment_method ??
                (rawProject && typeof rawProject === 'object' && 'payment_method' in rawProject
                  ? (rawProject as { payment_method?: string | null }).payment_method ?? null
                  : null),
              amountCollected,
              jobId: jobRes.data.id,
              repName: profile.full_name || '',
              changeOrders,
            }
          : null
      }
    />
  )
}
