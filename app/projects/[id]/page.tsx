export const dynamic = 'force-dynamic'

import { categoryScopeOf } from '@/lib/category-scope'
import { sumCollectedCents } from '@/lib/job-collection'
import { requireAuth } from '@/lib/auth'
import { agreementTitle } from '@/lib/contracts/terms'
import { agreementNamesForScreen } from '@/lib/contracts/agreement-names'
import { visibleActivities } from '@/lib/threads/legacy-feed'
import { createServiceClient } from '@/lib/supabase/service'
import { projectTradeNames } from '@/lib/projects-list-db'
import { notFound } from 'next/navigation'
import ProjectDetailView from '@/components/projects/ProjectDetailView'
import { revalidatePath } from 'next/cache'
import { parseProjectReviewStored } from '@/lib/project-review'
import {
  canAccessProjectsFromPermissionNames,
  canViewAllProjects,
  canViewManagedProjects,
  isBarredFromProjectsUi,
  isOrgSuperuserRoleSlug,
  isRepLikeCustomerRecordRole,
} from '@/lib/permissions'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveOpsAccess } from '@/lib/ops-access'
import type { PayrollAttributionData } from '@/components/payroll/PayrollAttributionEditor'
import { isSuperAdmin } from '@/lib/super-admin'
import { redirectProjectToFile } from '@/lib/customer-file/redirects'
import { isReviewEligibleStatus } from '@/lib/review-requests'
import { resolveJobOpportunityId, resolveJobProposalId } from '@/lib/job-sold-scope'
import { findJobSaleContracts, jobContractSeedTotal } from '@/lib/job-contract'

export default async function ProjectDetailPage({
  params,
}: {
  params: { id: string }
}) {
  await redirectProjectToFile(params.id)
  const { profile, authUser } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  const supabase = createServiceClient()
  const { canJobBoard: showOpsJobLinks } = await resolveOpsAccess(supabase, authUser.id, profile)
  const projectPermissions = await resolveEffectivePermissionNames(supabase, authUser.id, profile)
  if (
    isBarredFromProjectsUi(profile.role) ||
    !canAccessProjectsFromPermissionNames(projectPermissions)
  ) {
    notFound()
  }

  const viewAllProjects = canViewAllProjects(profile.role)
  const viewManagedProjects = !viewAllProjects && canViewManagedProjects(profile.role)

  let scopedUserIds: string[] = []
  if (viewManagedProjects) {
    const roleNorm = String(profile.role || '').toLowerCase()
    let usersQuery = supabase
      .from('users')
      .select('id')
      .eq('org_id', profile.org_id)

    if (roleNorm === 'regional_manager' && profile.region_id) {
      usersQuery = usersQuery.eq('region_id', profile.region_id)
    } else if ((roleNorm === 'manager' || roleNorm === 'sales_manager') && profile.team_id) {
      usersQuery = usersQuery.eq('team_id', profile.team_id)
    } else if (roleNorm !== 'operations') {
      usersQuery = usersQuery.eq('id', profile.id)
    }

    const { data: scopedUsers } = await usersQuery
    scopedUserIds = Array.from(new Set([profile.id, ...(scopedUsers || []).map((u) => u.id as string)]))
  } else if (!viewAllProjects) {
    scopedUserIds = [profile.id]
  }

  let oppIdsOwnedByMe: string[] = []
  if (!viewAllProjects) {
    let oppQuery = supabase
      .from('opportunities')
      .select('id')
      .eq('org_id', profile.org_id)
    if (scopedUserIds.length > 0) {
      if (!viewManagedProjects && isRepLikeCustomerRecordRole(profile.role)) {
        oppQuery = oppQuery.in('owner_user_id', scopedUserIds)
      } else {
        oppQuery = oppQuery.or(
          `owner_user_id.in.(${scopedUserIds.join(',')}),setter_user_id.in.(${scopedUserIds.join(',')})`
        )
      }
    } else {
      oppQuery = oppQuery.eq('owner_user_id', profile.id)
    }
    const { data: scopedOpps } = await oppQuery
    oppIdsOwnedByMe = (scopedOpps || []).map((o) => o.id).filter(Boolean)
  }

  let projectQuery = supabase
    .from('projects')
    .select('*, customers(*), leads(*)')
    .eq('id', params.id)
    .eq('org_id', profile.org_id)

  // Match /projects list: admins see all, managers see team/region, closers see own.
  if (!viewAllProjects) {
    const filters = [
      scopedUserIds.length > 0 ? `owner_user_id.in.(${scopedUserIds.join(',')})` : null,
      oppIdsOwnedByMe.length > 0 ? `opportunity_id.in.(${oppIdsOwnedByMe.join(',')})` : null,
    ].filter(Boolean)

    if (filters.length > 0) {
      projectQuery = projectQuery.or(
        filters.join(',')
      )
    } else {
      projectQuery = projectQuery.eq('owner_user_id', profile.id)
    }
  }

  const { data: project } = await projectQuery.single()

  if (!project) {
    notFound()
  }

  const { data: activitiesRaw } = await supabase
    .from('activities')
    .select('*, users(full_name)')
    .eq('project_id', params.id)
    .order('created_at', { ascending: false })
  // Same audience rules as the thread (this client skips RLS).
  const activities = await visibleActivities(supabase, profile, activitiesRaw)

  const { data: files } = await supabase
    .from('files')
    .select('*')
    .eq('project_id', params.id)
    .order('created_at', { ascending: false })

  // Check if production job exists for this project
  const { data: productionJob } = await supabase
    .from('production_jobs')
    .select('id, job_number, sale_amount, status, linked_proposal_id, accepted_proposal_id')
    .eq('project_id', params.id)
    .eq('org_id', profile.org_id)
    .single()

  // The project's signed sale agreements: the same rule as the job page (lib/job-contract.ts) — its proposal, then its
  // opportunity. Never an address match (two deals at one address showed the other deal's agreement and amount).
  const contractProposalId = await resolveJobProposalId(supabase, profile.org_id, {
    linked_proposal_id: productionJob?.linked_proposal_id ?? null,
    accepted_proposal_id: productionJob?.accepted_proposal_id ?? null,
    project_id: project.id,
  })
  const contractOppId = await resolveJobOpportunityId(supabase, profile.org_id, contractProposalId, project.id, project.address_text ?? null)
  const saleContracts = await findJobSaleContracts(supabase, profile.org_id, { proposalId: contractProposalId, opportunityId: contractOppId })
  const newestSaleContract = saleContracts.length > 0 ? saleContracts[saleContracts.length - 1] : null
  const installationAgreement: { pdf_url: string | null; status: string; agreement_type?: string | null; agreement_name?: string } | null = newestSaleContract
    ? { pdf_url: newestSaleContract.pdfUrl, status: newestSaleContract.status, agreement_type: newestSaleContract.agreementType, agreement_name: (await agreementNamesForScreen(supabase, profile.org_id, [newestSaleContract.id])).get(newestSaleContract.id) }
    : null
  const firstSaleContract = saleContracts[0] ?? null
  const originalContract: { id: string; created_at: string; payment_method: string | null } | null = firstSaleContract
    ? {
        id: firstSaleContract.id,
        created_at: firstSaleContract.createdAt,
        payment_method: firstSaleContract.paymentMethod,
      }
    : null

  // Fetch change orders for this project
  let changeOrders: any[] = []
  try {
    const { data: coData } = await supabase
      .from('job_change_orders')
      .select('id, co_number, signed_at, updated_total, pdf_url, pdf_storage_path, status, signing_token, customer_signed_at')
      .eq('project_id', params.id)
      .neq('status', 'voided') // replaced or cancelled unsigned change orders (project tools) are not part of the contract
      .order('created_at', { ascending: true })

    if (coData) {
      changeOrders = coData
    }
  } catch (e) {
    console.log('Could not fetch change orders:', e)
  }

  // What the customer has paid is the job's books: read and sent only to people the job page shows it to.
  const canViewJobBilling = await callerCanAccessJobBilling(createServiceClient(), profile)
  let amountCollected: number | null = canViewJobBilling ? 0 : null
  if (canViewJobBilling && productionJob?.id) {
    try {
      const { data: payments } = await supabase
        .from('job_payments')
        .select('amount_cents, funding_status')
        .eq('job_id', productionJob.id)

      if (payments) {
        amountCollected = sumCollectedCents(payments) / 100
      }
    } catch (e) {
      console.log('Could not fetch payments:', e)
    }
  }

  // Get customer name for change orders
  const customerName = project.customers?.name || project.leads?.homeowner_name || 'Customer'
  const customerEmail = project.customers?.email || project.leads?.email || null

  // Sale credit is confirmed at contract signing; afterwards only an owner (super admin) may
  // change it, with a reason (enforced again in PATCH /api/opportunities/[id]).
  const canEditPayrollAttribution = isSuperAdmin(profile)

  let payrollAttribution: PayrollAttributionData | null = null
  const linkedOpportunityId = project.opportunity_id as string | null | undefined
  if (linkedOpportunityId) {
    const { data: oppRow } = await supabase
      .from('opportunities')
      .select('setter_user_id, owner_user_id')
      .eq('id', linkedOpportunityId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (oppRow) {
      const setterId = oppRow.setter_user_id ?? null
      const closerId = oppRow.owner_user_id ?? null
      const ids = [setterId, closerId].filter((x): x is string => typeof x === 'string')
      const nameById = new Map<string, string>()
      if (ids.length > 0) {
        const { data: nameRows } = await supabase
          .from('users')
          .select('id, full_name')
          .eq('org_id', profile.org_id)
          .in('id', ids)
        for (const u of nameRows || []) {
          nameById.set(u.id, u.full_name || u.id)
        }
      }
      payrollAttribution = {
        opportunity_id: linkedOpportunityId,
        setter_user_id: setterId,
        closer_user_id: closerId,
        setter_name: setterId ? nameById.get(setterId) ?? null : null,
        closer_name: closerId ? nameById.get(closerId) ?? null : null,
      }
    }
  }

  const showPayrollAttribution =
    payrollAttribution && (canViewJobBilling || canEditPayrollAttribution)

  const projectReviewStored = parseProjectReviewStored(
    (project as { project_review?: unknown }).project_review
  )

  // Get the current contract total (latest change order or original).
  // Same rule as the job page: latest change order, else the sale amount, else the agreements (lib/job-contract.ts).
  const currentContractTotal = jobContractSeedTotal({
    latestChangeOrderTotal: changeOrders.length > 0 ? changeOrders[changeOrders.length - 1].updated_total : null,
    saleAmount: productionJob?.sale_amount,
    saleContracts,
  })

  const suggestedSendToOpsSale =
    currentContractTotal != null && Number(currentContractTotal) > 0
      ? Number(currentContractTotal)
      : null
  const agreementLabel = agreementTitle(
    installationAgreement?.agreement_type === 'repair' ? 'repair' : 'installation',
    installationAgreement?.agreement_name
  )

  const updateAddress = async (formData: FormData) => {
    'use server'
    const { profile } = await requireAuth()
    const supabase = createServiceClient()

    if (
      !(isOrgSuperuserRoleSlug(profile.role) || ['operations', 'regional_manager'].includes(profile.role))
    ) {
      return
    }

    const address = String(formData.get('address') ?? '').trim()
    if (!address) return

    await supabase
      .from('projects')
      .update({ address_text: address })
      .eq('id', params.id)
      .eq('org_id', profile.org_id)

    await supabase.from('activities').insert({
      org_id: profile.org_id,
      project_id: params.id,
      user_id: profile.id,
      type: 'note',
      body: 'Project job site address updated.',
    })

    revalidatePath(`/projects/${params.id}`)
  }

  const canEditProjectAddress =
    isOrgSuperuserRoleSlug(profile.role) ||
    ['operations', 'regional_manager'].includes(profile.role)

  return ProjectDetailView({
    project,
    productionJob,
    profile: { role: profile.role, full_name: profile.full_name },
    showOpsJobLinks,
    canViewJobBilling,
    canEditProjectAddress,
    updateAddress,
    suggestedSendToOpsSale,
    projectReviewStored,
    tradeNames: await projectTradeNames(createServiceClient(), profile.org_id, project),
    showPayrollAttribution: showPayrollAttribution ? payrollAttribution : null,
    canEditPayrollAttribution,
    installationAgreement,
    agreementLabel,
    originalContract,
    currentContractTotal,
    amountCollected,
    changeOrders,
    customerName,
    customerEmail,
    reviewEligible: isReviewEligibleStatus(productionJob?.status),
    activities,
    files,
  })
}
