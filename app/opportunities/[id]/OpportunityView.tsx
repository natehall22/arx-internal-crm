import RemindButton from '@/components/reminders/RemindButton'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import { statusPillClass } from '@/lib/status'
import { alertClass, statusClass } from '@/lib/color-code'
import { opportunityStatusColors } from '@/components/opportunities/opportunity-list-shared'
import type { ReactNode } from 'react'
import { requireAuth } from '@/lib/auth'
import DealInspectionActions from '@/components/opportunities/DealInspectionActions'
import { dealInspectionState, missingInspectionBasics } from '@/lib/deal-inspection-schedule'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { bookVisitHref } from '@/lib/appointment-outcome'
import { unbookedNextVisit } from '@/lib/close-visit'
import { formatDateTimeInTimezone, orgTimeZone, timeZoneLabel, ymdInZone } from '@/lib/timezone'
import { createServiceClient } from '@/lib/supabase/service'
import { dealInViewerScope, pageNeedsDealScopeCheck } from '@/lib/deal-scope'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import BackLink from '@/components/BackLink'
import { readApprovedNoJob } from '@/lib/customer-file/approved-no-job'
import { dealTakesNoMoreQuotes, approvedNoJobStep, saleIsByApproval } from '@/lib/customer-file/stage'
import Nav from '@/components/Nav'
import { getOrgFeatures, isOrgFeatureOn } from '@/lib/org-features-server'
import { sendFormHref } from '@/lib/signing/send-form-href'
import { hasGivenQuote, liveQuotes } from '@/lib/contracts/live-quotes'
import { builtInContractsAvailable, loadOrgProfile, outcomeLabel, pageHidden, roofSectionsAvailable, t } from '@/lib/org-profile'
import { BASE_TERMS } from '@/lib/industry-profiles'
import { markOpportunityLost } from '@/lib/opportunity-lost'
import { creditLaneWords, dealCreditIds } from '@/lib/sale-credit-words'
import RecordGutters from '@/components/area-measure/RecordGutters'
import OpportunityYardAndPlans from '@/components/opportunities/OpportunityYardAndPlans'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import ContractUpload, { ContractFiles } from '@/components/ContractUpload'
import DeleteOpportunityButton from '@/components/DeleteOpportunityButton'
import { canDeleteDeal } from '@/lib/deal-delete-guard'
import LinkCustomerButton from '@/components/customers/LinkCustomerButton'
import CreateContractButton from '@/components/contracts/CreateContractButton'
import ContractListItem from '@/components/contracts/ContractListItem'
import { newestContractFile } from '@/lib/contracts/contract-file'
import { APPROVED_QUOTE_NAME, isUnfinishedUpload, isUploadedContract } from '@/lib/contracts/terms'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { withAgreementNames } from '@/lib/contracts/agreement-names'
import CloseAppointmentStatusSection from '@/components/opportunities/CloseAppointmentStatusSection'
import DeleteRoofMeasurementButton from '@/components/opportunities/DeleteRoofMeasurementButton'
import DeleteProposalButton from '@/components/opportunities/DeleteProposalButton'
import DesignPdfUpload from '@/components/opportunities/DesignPdfUpload'
import EmptyRow from '@/components/opportunities/EmptyRow'
import MeasureMenu from '@/components/opportunities/MeasureMenu'
import InspectionResultReadOnlyCard from '@/components/inspection/InspectionResultReadOnlyCard'
import CopyShareLinkButton from '@/components/inspection-report/CopyShareLinkButton'
import { resolveCloseOutcomeLabel, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'
import { resolveOpsAccess } from '@/lib/ops-access'
import { visibleActivities } from '@/lib/threads/legacy-feed'
import {
  getInspectionOutcomeConfig,
  inspectionOutcomeDisplayLabel,
  normalizeInspectionOutcomeRows,
} from '@/lib/inspection-outcomes'
import OpportunityQueueSidebar from '@/components/opportunities/OpportunityQueueSidebar'
import ReferredByPicker from '@/components/referral-partners/ReferredByPicker'
import { assignedToLabel, canSetReferredBy, getPartnerAccess, type ReferralPartnerRow } from '@/lib/referral-partners'
import InsideSalesFollowUpDrawer from '@/components/opportunities/InsideSalesFollowUpDrawer'
import PutBackOnList from '@/components/opportunities/PutBackOnList'
import {
  canViewInsideSalesFollowUp,
  stageToPutBack,
  getInsideSalesCallability,
  getInsideSalesFollowUpKind,
  getInsideSalesFollowUpStatus,
  hasRepWorkingHandoffFollowUp,
  hasActiveInsideSalesFollowUp,
  isInsideSalesRoleLike,
} from '@/lib/inside-sales-follow-up'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isOrgSuperuserRoleSlug, isBarredFromSalesDocAccess } from '@/lib/permissions'
import { dealContractSquares } from '@/lib/sold-roof-squares'
import {
  mapLatestInspectionByLeadId,
  mapLatestInspectionByOpportunityId,
  withEffectiveInspectionFields,
} from '@/lib/effective-inspection-state'
import {
  buildOpportunityListQuery,
  filtersFromSearchParams,
} from '@/lib/opportunity-list-filters'
import PhoneLink from '@/components/PhoneLink'
import { filesObjectHref, classifyFilesPath, fieldRoleMayReadFilesPath, signFilesObject } from '@/lib/files/files-object'
import { CUSTOMERS_BOUGHT_PATH } from '@/lib/customer-tiles'
import { wonGoesToCustomers } from '@/lib/pipeline-stage-db'

/** The opportunity page body, shared by /opportunities/[id] and the Customer File's Sales tab. */
export default async function OpportunityView({
  params,
  searchParams,
  embedded = false,
  listed,
  notesBeside = false,
}: {
  params: { id: string }
  searchParams?: { [key: string]: string | string[] | undefined }
  /** Inside the Customer File (/c/…/sales): no Nav (the file provides it). */
  embedded?: boolean
  /** The Customer File's Records list already shows these, so they are not listed again here. */
  listed?: { quotes: boolean; agreements: boolean }
  /** The Customer File shows this deal's notes and history in its Notes box: don't repeat them here. */
  notesBeside?: boolean
}) {
  const { authUser, profile } = await requireAuth()
  const queueFilters = filtersFromSearchParams(searchParams || {})
  const queueQueryString = buildOpportunityListQuery(queueFilters)
  const queueEnabled = String(searchParams?.queue || '') === '1'
  const insideSalesView = String(searchParams?.view || '') === 'inside_sales'
  const backParams = new URLSearchParams(queueQueryString)
  if (insideSalesView) {
    backParams.set('view', 'inside_sales')
  }
  // Use service client to bypass RLS
  const supabase = createServiceClient()
  const { canJobBoard, canCancelJob } = await resolveOpsAccess(supabase, authUser.id, profile)

  const opportunityQuery = supabase
    .from('opportunities')
    .select('*, customers(*), leads(*)')
    .eq('id', params.id)
    .eq('org_id', profile.org_id)

  const { data: opportunity } = await opportunityQuery.single()

  if (!opportunity) {
    notFound()
  }

  // "Referred By" partner (name + who it is Assigned To), shown next to Setter / Closer.
  let referredBy: { id: string; name: string; assigned_to: string } | null = null
  if (opportunity.referral_partner_id) {
    const { data: partnerRow } = await supabase
      .from('referral_partners')
      .select('id, name, status, assignee:users!referral_partners_assigned_user_id_fkey(id, full_name)')
      .eq('id', opportunity.referral_partner_id)
      .eq('org_id', profile.org_id)
      .maybeSingle()
    if (partnerRow) {
      referredBy = {
        id: partnerRow.id,
        name: partnerRow.name,
        assigned_to: assignedToLabel(partnerRow as unknown as Pick<ReferralPartnerRow, 'status' | 'assignee'>),
      }
    }
  }

  let viewerCustomRole: { name: string | null; display_name: string | null } | null = null
  if (profile.custom_role_id) {
    const { data: customRoleData } = await supabase
      .from('custom_roles')
      .select('name, display_name')
      .eq('id', profile.custom_role_id)
      .maybeSingle()
    viewerCustomRole = customRoleData
  }

  const viewerEffective = await resolveEffectivePermissionNames(
    supabase,
    authUser.id,
    { role: profile.role, custom_role_id: profile.custom_role_id }
  )
  const { permissionNames: viewerPermissionNames } = viewerEffective
  // An old Customers-tab link (?stage=customer) goes back to the Customers page only for people whose won deals live there; others go back to the list.
  const backHref = String(searchParams?.stage || '') === 'customer' && wonGoesToCustomers(profile, viewerEffective)
    ? CUSTOMERS_BOUGHT_PATH
    : backParams.toString() ? `/opportunities?${backParams.toString()}` : '/opportunities'

  const insideSalesAccessInput = {
    role: profile.role,
    customRoleName: viewerCustomRole?.name || null,
    customRoleDisplayName: viewerCustomRole?.display_name || null,
    permissionNames: viewerPermissionNames,
  }

  const leadRow = opportunity.leads
    ? Array.isArray(opportunity.leads)
      ? opportunity.leads[0]
      : opportunity.leads
    : null
  const orgProfile = await loadOrgProfile(createServiceClient(), profile.org_id)
  const { closerId: closerUserId, setterId: setterUserId } = dealCreditIds(orgProfile.id, opportunity, leadRow)

  const setterLikeRoles = ['setter', 'canvasser'] as const
  const isSetterLikeViewer = setterLikeRoles.includes(
    profile.role as (typeof setterLikeRoles)[number]
  )
  // Setter-like base roles are gated below once queue state is known — call-center workers on a
  // permission-based Inside Sales custom role (e.g. base role 'setter'/'canvasser' + call_center_rep)
  // may open records in their working scope; everyone else setter-like gets notFound().
  const isInsideSalesWorker = isInsideSalesRoleLike(insideSalesAccessInput)
  const isSalesDocBarredViewer = isBarredFromSalesDocAccess(insideSalesAccessInput)
  if (isSetterLikeViewer && !isInsideSalesWorker) {
    notFound()
  }

  // The ONE deal scope (lib/deal-scope.ts): reps their deals, managers their team, the rest everything — same as the lists and the detail API.
  // Embedded in the Customer File, whole-company viewers and managers are already decided by loadFile's canOpenDeal (so no "not found"
  // inside a file they can open). A closer-scoped rep is ALWAYS checked: canOpenDeal's job-board bypass must not widen their deals.
  if (pageNeedsDealScopeCheck(embedded, profile as { role?: string | null; is_super_admin?: boolean | null }) && !(await dealInViewerScope(supabase, { id: profile.id, org_id: profile.org_id, role: profile.role, is_super_admin: (profile as { is_super_admin?: boolean | null }).is_super_admin }, { id: opportunity.id, owner_user_id: opportunity.owner_user_id, setter_user_id: opportunity.setter_user_id, lead_id: opportunity.lead_id }))) {
    notFound()
  }

  // Fetch setter info
  let setter = null
  if (setterUserId) {
    // org-scope-ok: the id comes from this company's own deal / lead (dealCreditIds)
    const { data: setterData } = await supabase
      .from('users')
      .select('id, full_name, email')
      .eq('id', setterUserId)
      .maybeSingle()
    setter = setterData
  }

  let closer = null
  if (closerUserId) {
    // org-scope-ok: the id comes from this company's own deal / lead (dealCreditIds)
    const { data: closerData } = await supabase
      .from('users')
      .select('id, full_name, email')
      .eq('id', closerUserId)
      .single()
    closer = closerData
  }

  let assignedInsideSalesName: string | null = null
  if (opportunity.assigned_user_id) {
    const { data: assigneeRow } = await supabase
      .from('users')
      .select('full_name')
      .eq('id', opportunity.assigned_user_id)
      .maybeSingle()
    assignedInsideSalesName = assigneeRow?.full_name ?? null
  }

  const customerName = leadRow?.homeowner_name || opportunity.customers?.name || 'Unknown Customer'
  const customerPhone = leadRow?.phone || opportunity.customers?.phone || opportunity.contact_phone || null

  const [{ data: inspectionUpdates }, { data: leadInspectionRowsForMerge }, { data: orgSettings }] = await Promise.all([
    supabase
      .from('inspection_status_updates')
      .select('*')
      .eq('opportunity_id', params.id)
      .order('created_at', { ascending: false }),
    opportunity.lead_id
      ? supabase
          .from('inspection_status_updates')
          .select('opportunity_id, lead_id, outcome, notes, created_at')
          .eq('lead_id', opportunity.lead_id)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [] as any[] }),
    supabase.from('orgs').select('settings, timezone').eq('id', profile.org_id).single(),
  ])

  const inspectionOutcomeSettings = orgSettings?.settings?.inspection_outcomes

  const inspectionByOpportunityId = mapLatestInspectionByOpportunityId(inspectionUpdates || [])
  const inspectionByLeadId = mapLatestInspectionByLeadId(leadInspectionRowsForMerge || [])
  const opportunityForInspectionUi = withEffectiveInspectionFields(
    opportunity as any,
    inspectionByOpportunityId,
    inspectionByLeadId
  )

  const hasInsideSalesFollowUp = hasActiveInsideSalesFollowUp(
    opportunityForInspectionUi,
    inspectionOutcomeSettings
  )

  // Inside-sales workers may only open records in their working scope: an active queue item
  // (the conveyor serves unassigned org-wide items), a record they own or are assigned, or an
  // inbound-channel lead (mirrors /api/leads scoping). Everything else 404s.
  if (isInsideSalesWorker) {
    const insideSalesRecordInScope =
      hasInsideSalesFollowUp ||
      opportunity.owner_user_id === profile.id ||
      opportunity.assigned_user_id === profile.id ||
      leadRow?.channel === 'inbound'
    if (!insideSalesRecordInScope) {
      notFound()
    }
  }

  const insideSalesFollowUpKind = getInsideSalesFollowUpKind(
    opportunityForInspectionUi,
    inspectionOutcomeSettings
  )
  const hasRepWorkingHandoffGrace = hasRepWorkingHandoffFollowUp(
    opportunityForInspectionUi,
    inspectionOutcomeSettings
  )
  const canViewInsideSalesQueue = hasInsideSalesFollowUp
    ? canViewInsideSalesFollowUp(insideSalesAccessInput)
    : false
  const canSelfAssignInsideSalesDetail = isInsideSalesRoleLike(insideSalesAccessInput)
  const handoffGraceDeadlineLabel =
    hasRepWorkingHandoffGrace && opportunity.follow_up_at
      ? new Date(opportunity.follow_up_at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
      : null

  const inspectionRowsForBanner = normalizeInspectionOutcomeRows(inspectionOutcomeSettings)
  const handoffInspectionLabel =
    insideSalesFollowUpKind === 'handoff'
      ? getInspectionOutcomeConfig(
          inspectionRowsForBanner,
          opportunityForInspectionUi.inspection_outcome
        )?.label ?? null
      : null

  const insideSalesCallability = hasInsideSalesFollowUp
    ? getInsideSalesCallability(opportunityForInspectionUi as any, inspectionOutcomeSettings)
    : null
  const insideSalesFollowUpStatusForDrawer = hasInsideSalesFollowUp
    ? getInsideSalesFollowUpStatus(opportunityForInspectionUi as any, inspectionOutcomeSettings)
    : null

  const { data: activitiesRaw } = await supabase
    .from('activities')
    .select('*, users(full_name)')
    .eq('opportunity_id', params.id)
    .order('created_at', { ascending: false })
  // Same audience rules as the thread (this client skips RLS).
  const activities = await visibleActivities(supabase, profile, activitiesRaw)

  const { data: files } = await supabase
    .from('files')
    .select('*')
    .eq('opportunity_id', params.id)
    .order('created_at', { ascending: false })
  // Same rule as /api/files/object: barred viewers would get a 404 on contract uploads, so don't list them.
  const visibleFiles = (files ?? []).filter((file: any) => {
    if (!isSalesDocBarredViewer) return true
    const c = classifyFilesPath(String(file?.storage_path ?? ''))
    return c ? fieldRoleMayReadFilesPath(c) : false
  })

  // Design PDFs are sales docs: barred viewers (setters / inside sales) don't get a signed link.
  const designPdfUrl = opportunity.design_pdf_path && !isSalesDocBarredViewer
    ? await signFilesObject(supabase, opportunity.design_pdf_path, 3600)
    : null

  // Pricing/sales-doc data — skip fetches for inside-sales workers (not rendered; avoids SSR leakage)
  let proposals: any[] | null = null
  let measurements: any[] | null = null
  let acceptedProposal: {
    id: string
    total: number | null
    financed_contract_total: number | null
    financing_lender_name: string | null
    scope_of_work: string | null
  } | null = null
  let orderFormContracts: any[] | null = null

  if (!isSalesDocBarredViewer) {
    const [{ data: proposalRows }, { data: measurementRows }, { data: acceptedRow }] = await Promise.all([
      supabase
        .from('proposals')
        .select(
          'id, proposal_number, title, status, total, accepted_at, created_at, created_by, measured_squares, sold_squares, sold_waste_percent, recommended_order_squares'
        )
        .eq('opportunity_id', params.id)
        .order('created_at', { ascending: false }),
      supabase
        .from('roof_measurements')
        .select('id, source, status, total_area_sqft, total_squares, predominant_pitch, facet_count, created_at')
        .eq('opportunity_id', params.id)
        .order('created_at', { ascending: false }),
      supabase
        .from('proposals')
        .select('id, total, financed_contract_total, financing_lender_name, scope_of_work')
        .eq('opportunity_id', params.id)
        .eq('status', 'accepted')
        .order('accepted_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])
    proposals = proposalRows
    measurements = measurementRows
    acceptedProposal = acceptedRow

    try {
      const { data } = await supabase
        .from('order_form_contracts')
        .select('id, status, customer_signed_at, pdf_url, created_at, agreement_type, signing_steps, signing_finalized_at, project_cost, quote_approval_id')
        .eq('opportunity_id', params.id)
        .order('created_at', { ascending: false })
      orderFormContracts = await withAgreementNames(supabase, profile.org_id, data)
    } catch (e) {
      // Table may not exist yet - migration not run
      console.log('order_form_contracts table not available')
    }
  }

  // Total Squares prefill for a new installation Order Form. Prefer the proposal the customer
  // was actually presented; falls back to the opportunity's own roof_squares, never for a no-roof quote.
  const contractTotalSquares = await dealContractSquares(supabase, profile.org_id, proposals, opportunity.roof_squares)

  // Answers of the old close visit debrief form (gone since 2026-12-28), kept readable where they exist.
  const { data: oldDebrief } = await supabase.from('inspection_results').select('outcome, both_dms_present, absent_dm_name, damage_found, roof_slopes, homeowner_emotional_state, consequence_questions_asked, insurance_mentioned, urgency_level, notes, submitted_at').eq('opportunity_id', params.id).eq('org_id', profile.org_id).maybeSingle()

  // Latest customer-facing roof report (photo documentation PDF) — photo count joined
  // so this stays a single round trip on a hot page
  const { data: inspectionReport } = await supabase
    .from('inspection_reports')
    .select(
      'id, status, share_token, pdf_generated_at, pdf_size_bytes, last_sent_to, last_sent_at, updated_at, inspection_report_photos(count)'
    )
    .eq('opportunity_id', params.id)
    .eq('org_id', profile.org_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const inspectionReportPhotoCount =
    (inspectionReport?.inspection_report_photos as { count: number }[] | undefined)?.[0]?.count ?? 0

  // The company's Roof measuring switch (Settings → Features) — the one answer (the old measure_tool_enabled is retired).
  const measureToolEnabled = await isOrgFeatureOn(profile.org_id, 'roofMeasure')
  const orgBrand = await getOrgBrand(createServiceClient(), profile.org_id)
  const orgFeatures = await getOrgFeatures(profile.org_id)
  const unfinishedUpload = !!orderFormContracts?.some((c: any) => isUnfinishedUpload(c))
  const signedSale = orderFormContracts?.find((c: any) => c.status === 'completed' && (SALE_AGREEMENT_TYPES as readonly string[]).includes(c.agreement_type)) as any
  // A signed file on the deal whose price or credit still has to be confirmed.
  // A job already runs (an old sale with no contract record): a file is only added to it, there is no sale to finish.
  const { data: liveJobs } = signedSale || isSalesDocBarredViewer ? { data: null } : await supabase.from('production_jobs').select('id, project:projects!inner(opportunity_id)').eq('org_id', profile.org_id).eq('project.opportunity_id', params.id).neq('status', 'cancelled').limit(1)
  const hasLiveJob = !!liveJobs?.length
  const waitingContract = signedSale || hasLiveJob || isSalesDocBarredViewer ? null : await newestContractFile(supabase, profile.org_id, params.id)
  const builtInContracts = builtInContractsAvailable(orgProfile, usesOriginalCompanyAssets(orgBrand))

  // Fetch the most recent inspection appointment linked to this opportunity
  const { data: inspectionAppointment } = await supabase
    .from('scheduled_appointments')
    .select('id')
    .eq('opportunity_id', params.id)
    .eq('org_id', profile.org_id)
    .eq('appointment_type', 'inspection')
    .order('scheduled_for', { ascending: false })
    .limit(1)
    .maybeSingle()

  // Inspections still on the books (booked, not cancelled / completed): drives Schedule vs the booked time + Reschedule.
  const { data: activeInspectionRows } = await supabase
    .from('scheduled_appointments')
    .select('id, scheduled_for, status, appointment_type')
    .eq('opportunity_id', params.id)
    .eq('org_id', profile.org_id)
    .eq('appointment_type', 'inspection')
    .in('status', ['scheduled', 'confirmed'])
  const dealInspection = dealInspectionState(activeInspectionRows)
  const canScheduleInspection = await userHasSchedulingCreate(supabase, profile.id, profile)

  let closeScheduledFor: string | null = null
  let closeOutcome: string | null = null
  let closeOutcomeSubmittedAt: string | null = null
  let closeAppointmentId: string | null = null
  let closeScheduledAppointmentId: string | null = null

  const { data: closeAppointmentRow, error: closeAppointmentError } = await supabase
    .from('close_appointments')
    .select('id, scheduled_for, outcome, outcome_submitted_at, scheduled_appointment_id')
    .eq('opportunity_id', params.id)
    .eq('org_id', profile.org_id)
    .order('scheduled_for', { ascending: false })
    .order('outcome_submitted_at', { ascending: false }) // a corrected visit keeps its earlier answers: the newest one shows
    .limit(1)
    .maybeSingle()

  if (closeAppointmentError) {
    console.warn('close_appointments:', closeAppointmentError.message)
  }

  if (closeAppointmentRow) {
    closeScheduledFor = closeAppointmentRow.scheduled_for
    closeOutcome = closeAppointmentRow.outcome
    closeOutcomeSubmittedAt = closeAppointmentRow.outcome_submitted_at
    closeAppointmentId = closeAppointmentRow.id
    closeScheduledAppointmentId = closeAppointmentRow.scheduled_appointment_id
  } else {
    const { data: scheduledClose } = await supabase
      .from('scheduled_appointments')
      .select('id, scheduled_for')
      .eq('opportunity_id', params.id)
      .eq('org_id', profile.org_id)
      .eq('appointment_type', 'close')
      .order('scheduled_for', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (scheduledClose) {
      closeScheduledFor = scheduledClose.scheduled_for
      closeScheduledAppointmentId = scheduledClose.id
    }
  }

  // The last visit was answered "going back" and nothing is booked: the deal says so until it is.
  const unbooked = ['won', 'lost'].includes(opportunity.status) || orderFormContracts?.some((c: any) => c.status !== 'voided')
    ? null
    : await unbookedNextVisit(supabase, { orgId: profile.org_id, opportunityId: params.id, inspectionOutcome: opportunityForInspectionUi.inspection_outcome, inspectionOutcomeAt: opportunityForInspectionUi.inspection_outcome_at, closeOutcomes: orgSettings?.settings?.close_outcomes })

  const closeOutcomeDisplayLabel =
    closeOutcome
      ? resolveCloseOutcomeLabel(
          closeOutcome,
          orgSettings?.settings?.close_outcomes as CloseOutcomeConfigRow[] | undefined
        )
      : null

  // Section gates by profile / feature (industry profile). The roofing profile (the original company) shows every section
  // exactly as before; any other company sees the roof-only sections only when its features say so — or when the record
  // already holds that data (history is never hidden).
  const roofSections = roofSectionsAvailable(orgProfile, orgFeatures)
  const isRoofing = roofSections.roofing
  const showRoofReport = roofSections.report || Boolean(inspectionReport)
  const showRoofMeasurements = roofSections.measurements || (measurements?.length ?? 0) > 0
  const showDesign = isRoofing || orgFeatures.roofMeasure || orgFeatures.projectTools || Boolean(designPdfUrl)
  const showCloseStatus = isRoofing || orgFeatures.canvassing || Boolean(closeScheduledFor)
  const inspWord = t(orgProfile, 'inspection')
  const propWord = t(orgProfile, 'proposal')
  const baseInsp = inspWord === BASE_TERMS.inspection
  const lowerInsp = inspWord.toLowerCase()
  const lowerProp = propWord.toLowerCase()
  const lane = creditLaneWords(orgFeatures.canvassing)

  const markOpportunityLostAction = async () => {
    'use server'
    await markOpportunityLost(params.id, opportunity.lead_id ?? null)
    revalidatePath(`/opportunities/${params.id}`)
  }

  // Compute "next step" guidance server-side based on current state
  const opportunityStatusBand: Record<string, string> = {
    open: statusClass('lead').solid,
    in_progress: statusClass('in_progress').solid,
    negotiation: alertClass('warning').solid,
    won: statusClass('sold').solid,
    lost: statusClass('cancelled').solid,
  }

  type NextStep = {
    icon: string
    title: string
    body: string
    bg: string
    titleColor: string
    link?: string
    linkLabel?: string
    secondaryLink?: string
    secondaryLabel?: string
    /** Render Mark as Lost in the banner (same server action as footer) */
    showMarkLost?: boolean
    /** Replaces the link buttons (the inspection step: Schedule / Reschedule / Submit results). */
    actions?: ReactNode
  }
  let nextStep: NextStep | null = null

  const proposalBuilderUrl = `/proposals/builder?opportunity_id=${params.id}&customer_name=${encodeURIComponent(customerName || '')}&customer_address=${encodeURIComponent(opportunity.address_text || '')}`

  // Direct link to the inspection feedback form (avoids two-hop: banner → section → button)
  const inspectionFeedbackUrl =
    inspectionAppointment?.id && leadRow?.id
      ? `/appointments/feedback?id=${inspectionAppointment.id}&lead_id=${leadRow.id}`
      : leadRow?.id
        ? `/appointments/feedback?lead_id=${leadRow.id}`
        : null

  // In the Customer File these cards look like the rest of its cards.
  const sentenceCase = (s: string | null) => (embedded && s === 'Moving to Close' ? 'Moving to close' : s)
  const card = embedded ? 'rounded-card border border-surface-line bg-surface p-4 mb-3' : 'bg-white shadow rounded-lg p-6 mb-6'
  const cardTitle = embedded ? 'text-ui-lg font-semibold text-ink' : 'text-xl font-bold text-gray-900'
  // A deal already sold by approval takes no more quotes: more work starts a new deal (lib/customer-file/stage.ts).
  const signedRows = (orderFormContracts ?? []).filter((c: any) => c.status === 'completed')
  const voidedApproval = !!orderFormContracts?.some((c: any) => c.status === 'voided' && c.quote_approval_id)
  const soldHere = dealTakesNoMoreQuotes(orgProfile, {
    approvedQuoteOnly: signedRows.length > 0 && signedRows.every((c: any) => c.quote_approval_id),
    signed: signedRows.length > 0,
    acceptedQuote: !voidedApproval && !!proposals?.some((p: any) => p?.status === 'accepted'),
  })
  // Quotes card: roofing keeps it after the roof sections; other companies see it above the yard measure.
  const proposalsSection = isSalesDocBarredViewer || listed?.quotes ? null : (

        <div id="proposals-section" className={`scroll-mt-20 ${card}`}>
          <div className="flex items-center justify-between mb-4">
            <h2 className={cardTitle}>{`${propWord}s`}</h2>
            {soldHere && opportunity.customer_id ? (
              <CreateAddOnOpportunityButton customerId={opportunity.customer_id} customerName={customerName} inline quoteLabel={`New ${lowerProp} for more work`} />
            ) : (
              <Link
                href={proposalBuilderUrl}
                className="px-4 py-2 bg-brand-700 text-white text-sm font-semibold rounded-lg hover:bg-brand-800 flex items-center gap-2"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                {`Create ${propWord}`}
              </Link>
            )}
          </div>
          
          {proposals && proposals.length > 0 ? (
            <div className="space-y-3">
              {proposals.map((proposal: any) => (
                <div
                  key={proposal.id}
                  className="flex items-stretch gap-2 border rounded-lg hover:border-brand-200 hover:bg-brand-50/50 transition-all"
                >
                  <Link href={`/proposals/${proposal.id}`} className="flex-1 block p-4 min-w-0">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className={embedded ? 'flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2' : 'flex items-center gap-2'}>
                          <span className="whitespace-nowrap font-medium text-gray-900">{proposal.proposal_number}</span>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            proposal.status === 'draft' ? 'bg-gray-100 text-gray-700' :
                            statusPillClass('proposal', proposal.status)
                          }`}>
                            {proposal.status.charAt(0).toUpperCase() + proposal.status.slice(1)}
                          </span>
                        </div>
                        <p className="text-sm text-gray-700 mt-1">{proposal.title || `Untitled ${propWord}`}</p>
                        <p className="text-xs text-gray-600 mt-1">
                          Created {new Date(proposal.created_at).toLocaleDateString()}
                        </p>
                        {orgFeatures.quoteApproval && proposal.status !== 'accepted' && proposal.status !== 'declined' && (
                          <p className="text-xs font-medium text-brand-800 mt-1">Open to send for online approval →</p>
                        )}
                      </div>
                      <div className="text-right shrink-0 ml-4">
                        <p className="text-lg font-bold text-brand-700">
                          ${(proposal.total || 0).toLocaleString()}
                        </p>
                      </div>
                    </div>
                  </Link>
                  {/* Nothing to delete = no cell: its border was a stray line. */}
                  <div className="flex items-center pr-2 border-l border-gray-100 empty:hidden">
                    <DeleteProposalButton
                      proposalId={proposal.id}
                      proposalNumber={proposal.proposal_number}
                      status={proposal.status}
                      createdBy={proposal.created_by}
                      currentUserId={profile.id}
                      userRole={profile.role}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8 border-2 border-dashed border-gray-200 rounded-lg">
              <svg className="w-12 h-12 text-gray-300 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <p className="text-gray-700 text-sm mb-3">{`No ${lowerProp}s created yet`}</p>
              <Link
                href={proposalBuilderUrl}
                className="inline-flex items-center gap-2 px-4 py-2 bg-brand-700 text-white text-sm font-medium rounded-lg hover:bg-brand-800"
              >
                {`Create First ${propWord}`}
              </Link>
            </div>
          )}
        </div>
        
  )

  // Flow: Inspection → Close Appointment → Contract → Won/Lost
  if (opportunity.status === 'won') {
    // The job board refuses people who may not see sales documents: no link to it for them.
    nextStep = { icon: '🎉', title: 'Deal Won!', bg: 'bg-green-50 border-green-200', titleColor: 'text-green-800', ...(isSalesDocBarredViewer ? { body: 'This deal is won.' } : { body: 'Check the Job Board to track production progress.', link: '/ops', linkLabel: 'Go to Job Board' }) }
  } else if (opportunity.status === 'lost') {
    nextStep = { icon: '📋', title: 'Marked as Lost', body: 'You can still follow up or reopen this opportunity if the customer comes back.', bg: 'bg-gray-50 border-gray-200', titleColor: 'text-gray-700' }
  } else if (!opportunityForInspectionUi.inspection_outcome) {
    // Step 1 — no inspection result yet
    const booked = dealInspection.kind === 'booked' ? dealInspection : null
    const orgZone = orgTimeZone(orgSettings?.timezone)
    const bookedLabel = booked ? `${formatDateTimeInTimezone(booked.slot.scheduled_for, orgZone)} ${timeZoneLabel(orgZone)}` : null
    const missingBasics = missingInspectionBasics({ name: customerName === 'Unknown Customer' ? null : customerName, phone: customerPhone, address: opportunity.address_text || leadRow?.address_text })
    const blockedReason = missingBasics.length > 0 ? `Save ${missingBasics.join(', ')} before scheduling.` : null
    // Nothing booked: the original wording, byte for byte, with Schedule beside Submit. Only the booked state reads new.
    nextStep = {
      icon: '🔍',
      title: baseInsp ? (booked ? 'Inspection Scheduled' : 'Inspection Needed') : booked ? `${inspWord} scheduled` : `${inspWord} needed`,
      body: booked
        ? (booked.overdue ? `The ${lowerInsp} time has passed. Submit your results, or reschedule it.` : `Run the ${lowerInsp} and submit your results when it is done.`)
        : baseInsp ? 'Run the inspection and submit your results below.' : `Do the ${lowerInsp} and submit your results below.`,
      bg: 'bg-blue-50 border-blue-200',
      titleColor: 'text-blue-800',
      actions: (
        <DealInspectionActions
          dealId={params.id}
          stepWord={lowerInsp}
          bookedLabel={bookedLabel}
          overdue={booked?.overdue}
          canSchedule={canScheduleInspection}
          blockedReason={blockedReason}
          submitHref={inspectionFeedbackUrl}
          submitLabel={booked ? 'Submit results' : baseInsp ? 'Submit Inspection' : `Submit ${lowerInsp}`}
          rescheduleHref={booked ? `/appointments?reschedule=${booked.slot.id}` : null}
        />
      ),
    }
  } else if (unbooked && !insideSalesCallability?.callableNow) {
    nextStep = {
      icon: '📅',
      title: 'Next visit not booked yet',
      body: 'The last visit ended with a plan to go back. Pick who goes and a time.',
      bg: 'bg-amber-50 border-amber-200',
      titleColor: 'text-amber-900',
      link: bookVisitHref(params.id, unbooked.visitId),
      linkLabel: 'Book the visit',
      ...(!isSalesDocBarredViewer && !proposals?.length ? { secondaryLink: proposalBuilderUrl, secondaryLabel: `Build ${propWord}` } : {}),
    }
  } else if (
    opportunityForInspectionUi.inspection_outcome === 'not_home' &&
    hasInsideSalesFollowUp &&
    insideSalesFollowUpKind === 'didnt_sit'
  ) {
    nextStep = {
      icon: '📞',
      title: 'Inside sales — your turn',
      body:
        'Customer did not sit. You can dial now — log calls or texts from the panel below or the Inside Sales queue, then reschedule when ready.',
      bg: 'bg-amber-50 border-amber-200',
      titleColor: 'text-amber-900',
      ...(canViewInsideSalesQueue
        ? {
            link: `/opportunities?view=inside_sales&q=${encodeURIComponent(customerName)}`,
            linkLabel: 'Open Inside Sales queue',
          }
        : {}),
    }
  } else if (
    hasRepWorkingHandoffGrace &&
    !hasInsideSalesFollowUp
  ) {
    nextStep = {
      icon: '🛡️',
      title: 'Rep Working Follow-Up',
      body: handoffGraceDeadlineLabel
        ? `The rep can keep working this follow-up until ${handoffGraceDeadlineLabel}. If it is still unresolved after that, inside sales takes over.`
        : 'The rep can keep working this follow-up for a limited grace period before inside sales takes over.',
      bg: 'bg-violet-50 border-violet-200',
      titleColor: 'text-violet-900',
    }
  } else if (
    hasInsideSalesFollowUp &&
    insideSalesFollowUpKind === 'knockback'
  ) {
    const knockbackReasonLabel = (opportunity as { knockback_reason?: string | null }).knockback_reason
      ?.replace(/_/g, ' ')
    const followUpLabel = opportunity.follow_up_at
      ? new Date(opportunity.follow_up_at).toLocaleString('en-US', {
          timeZone: 'America/New_York',
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : null
    const cal = insideSalesCallability
    const callableNow = cal?.callableNow ?? true
    if (callableNow) {
      nextStep = {
        icon: '📞',
        title: 'Inside sales — knockback due',
        body: knockbackReasonLabel
          ? `Follow-up queue (${knockbackReasonLabel}). Ok to call now — log touches below or from Inside Sales.${followUpLabel ? ` Scheduled follow-up: ${followUpLabel} ET.` : ''}`
          : `Follow-up queue. Ok to call now — log touches below or from Inside Sales.${followUpLabel ? ` Scheduled follow-up: ${followUpLabel} ET.` : ''}`,
        bg: 'bg-amber-50 border-amber-200',
        titleColor: 'text-amber-900',
        ...(canViewInsideSalesQueue
          ? {
              link: '/inside-sales',
              linkLabel: 'Open Inside Sales',
            }
          : {}),
      }
    } else {
      nextStep = {
        icon: '⏳',
        title: 'Inside sales — knockback scheduled',
        body: followUpLabel
          ? `Follow-up opens ${followUpLabel} ET.${knockbackReasonLabel ? ` Reason: ${knockbackReasonLabel}.` : ''}`
          : 'Follow-up is scheduled for a future date. Review notes and call when the date arrives.',
        bg: 'bg-violet-50 border-violet-200',
        titleColor: 'text-violet-900',
        ...(canViewInsideSalesQueue
          ? {
              link: '/inside-sales',
              linkLabel: 'Open Inside Sales',
            }
          : {}),
      }
    }
  } else if (
    hasInsideSalesFollowUp &&
    insideSalesFollowUpKind === 'handoff'
  ) {
    const cal = insideSalesCallability
    const callableNow = cal?.callableNow ?? true
    const opensLabel =
      cal?.eligibleAtIso &&
      new Date(cal.eligibleAtIso).toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    const delayPhrase =
      cal?.adminHandoffDelayDays != null
        ? `Admin timing: ${cal.adminHandoffDelayDays} days after inspection.`
        : ''

    if (callableNow) {
      nextStep = {
        icon: '📞',
        title: 'Inside sales — your turn',
        body: handoffInspectionLabel
          ? `Ok to call now (${handoffInspectionLabel}). Log touches below or from the queue, then schedule back when the customer is ready.`
          : 'Ok to call now. Log touches below or from the queue, then schedule back when the customer is ready.',
        bg: 'bg-amber-50 border-amber-200',
        titleColor: 'text-amber-900',
        ...(canViewInsideSalesQueue
          ? {
              link: `/opportunities?view=inside_sales&q=${encodeURIComponent(customerName)}`,
              linkLabel: 'Open Inside Sales queue',
            }
          : {}),
      }
    } else {
      nextStep = {
        icon: '⏳',
        title: 'Inside sales — call opens soon',
        body:
          opensLabel && delayPhrase
            ? `Still in the admin wait window. Calls open ${opensLabel}. ${delayPhrase}`
            : opensLabel
              ? `Calls open ${opensLabel}. Review notes now; dialing starts once this time passes.${delayPhrase ? ` ${delayPhrase}` : ''}`
              : `Timing follows your org rules from the inspection outcome. Review notes and check back, or ask a manager if this looks off.${delayPhrase ? ` ${delayPhrase}` : ''}`,
        bg: 'bg-violet-50 border-violet-200',
        titleColor: 'text-violet-900',
        ...(canViewInsideSalesQueue
          ? {
              link: `/opportunities?view=inside_sales&q=${encodeURIComponent(customerName)}`,
              linkLabel: 'Open Inside Sales queue',
            }
          : {}),
      }
    }
  } else if (opportunityForInspectionUi.inspection_outcome === 'rescheduled' || opportunityForInspectionUi.inspection_outcome === 'not_home') {
    // Inspection couldn't happen — needs reschedule
    const rescheduleHref = inspectionAppointment?.id
      ? `/appointments?reschedule=${inspectionAppointment.id}`
      : '/appointments?view=calendar'
    nextStep = {
      icon: '📞',
      title: baseInsp ? 'Reschedule the Inspection' : `Reschedule the ${lowerInsp}`,
      body: 'The customer was not home or requested a new time. Reschedule the appointment or use the calendar to get it back on the board.',
      bg: 'bg-yellow-50 border-yellow-200',
      titleColor: 'text-yellow-800',
      link: rescheduleHref,
      linkLabel: inspectionAppointment?.id ? (baseInsp ? 'Reschedule inspection' : `Reschedule ${lowerInsp}`) : 'Open calendar',
      secondaryLink: '/appointments?view=calendar',
      secondaryLabel: 'Team calendar',
    }
  } else if (['said_no', 'insurance_follow_up', 'failed_credit'].includes(opportunityForInspectionUi.inspection_outcome || '')) {
    // Stalled — offer follow-up close, calendar, and mark lost in-banner
    nextStep = {
      icon: '💬',
      title: 'Follow Up With the Customer',
      body: 'The deal is stalled. Schedule a follow-up close, use the calendar to book time, or mark the opportunity lost if they are not moving ahead.',
      bg: 'bg-red-50 border-red-200',
      titleColor: 'text-red-800',
      link: '#close-section',
      linkLabel: 'Schedule follow-up (close)',
      secondaryLink: '/appointments?view=calendar',
      secondaryLabel: 'Open calendar',
      showMarkLost: true,
    }
  } else if (!isSalesDocBarredViewer) {
    // Inspection ran — determine where we are in the proposal → close → contract flow
    if (!proposals || proposals.length === 0) {
      // Step 2 — need a proposal to bring to the close
      nextStep = isRoofing
        ? { icon: '📝', title: 'Create a Proposal', body: 'Inspection is done — build a proposal to bring to the close appointment.', bg: 'bg-brand-50 border-brand-200', titleColor: 'text-brand-900', link: proposalBuilderUrl, linkLabel: 'Build Proposal' }
        : { icon: '📝', title: `Create a ${propWord}`, body: `The ${lowerInsp} is done — build the ${lowerProp} for the customer.`, bg: 'bg-brand-50 border-brand-200', titleColor: 'text-brand-900', link: proposalBuilderUrl, linkLabel: `Build ${propWord}` }
    } else if (!isRoofing && orgFeatures.quoteApproval && !orgFeatures.canvassing && !closeScheduledFor) {
      // Quote approval companies close by the customer's own approval link (no separate close appointment).
      const approved = proposals.some((p: any) => p?.status === 'accepted')
      const latest = liveQuotes(proposals)[0] ?? proposals[0]
      nextStep = approved
        ? { icon: '✅', title: `${propWord} approved`, body: 'The customer approved. Schedule the work from the work board.', bg: 'bg-green-50 border-green-200', titleColor: 'text-green-800', link: '/ops', linkLabel: `Go to ${t(orgProfile, 'jobBoard')}` }
        : hasGivenQuote(proposals)
        ? { icon: '📨', title: `${propWord} awaiting approval`, body: `The customer has the ${lowerProp}. Open it to send it again.`, bg: 'bg-purple-50 border-purple-200', titleColor: 'text-purple-800', link: `/proposals/${latest.id}`, linkLabel: `Open ${lowerProp}` }
        : { icon: '📨', title: `Send the ${lowerProp} for approval`, body: `Send the customer their ${lowerProp} link to approve online.`, bg: 'bg-purple-50 border-purple-200', titleColor: 'text-purple-800', link: `/proposals/${latest.id}`, linkLabel: `Open ${lowerProp}` }
    } else if (!closeScheduledFor) {
      // Step 3 — proposal exists, need to schedule the close
      nextStep = { icon: '📅', title: 'Schedule the Close', body: 'Proposal is ready. Schedule the close appointment to sit down with the customer.', bg: 'bg-purple-50 border-purple-200', titleColor: 'text-purple-800', link: '#close-section', linkLabel: 'Schedule Close' }
    } else if (!orderFormContracts || !orderFormContracts.some((c: any) => c.status !== 'voided')) {
      // Step 4 — close is scheduled/ran, create the contract
      nextStep = { icon: '✍️', title: 'Create the Contract', body: closeOutcome ? 'The close ran — generate the order form for the customer to sign.' : 'Close is coming up. Have the contract ready to send once the customer says yes.', bg: 'bg-emerald-50 border-emerald-200', titleColor: 'text-emerald-800', link: '#contract-section', linkLabel: 'Create Contract' }
    } else {
      // Step 6 — contract exists, waiting on signature (or all signed — prompt to close the loop in CRM)
      // Voided contracts are superseded history, not something awaiting a signature.
      const pendingContract = orderFormContracts.find((c: any) => c.status === 'pending_customer' || c.status === 'draft')
      if (pendingContract) {
        nextStep = { icon: '⏳', title: 'Waiting for Customer Signature', body: 'Contract is out. Follow up with the customer to get it signed.', bg: 'bg-purple-50 border-purple-200', titleColor: 'text-purple-800', link: '#contract-section', linkLabel: 'View Contract' }
      } else {
        nextStep = {
          icon: '✅',
          title: 'Contract Complete',
          body: `${orderFormContracts.filter((c: any) => c.status === 'completed').every((c: any) => c.agreement_name === APPROVED_QUOTE_NAME) ? `The ${lowerProp} is approved.` : 'Paperwork is signed.'} Mark the opportunity Won when the job is sold, or review the close section if anything is still pending.`,
          bg: 'bg-green-50 border-green-200',
          titleColor: 'text-green-800',
          link: '#close-section',
          linkLabel: 'Review close',
        }
      }
    }
  }

  // Sold by approval with no job: the job board has nothing to show (same rule as the Customer File header and Sales card).
  const completedContracts = (orderFormContracts ?? []).filter((c: any) => c.status === 'completed')
  const approvalStands = completedContracts.length
    ? completedContracts.every((c: any) => c.quote_approval_id)
    : !orderFormContracts?.some((c: any) => c.status === 'voided' && c.quote_approval_id)
  if (nextStep?.link === '/ops' && saleIsByApproval(orgProfile) && approvalStands) {
    // Any job counts, a cancelled one too.
    const { data: anyJob, error: jobError } = await supabase.from('production_jobs').select('id, project:projects!inner(opportunity_id)').eq('org_id', profile.org_id).eq('project.opportunity_id', params.id).limit(1)
    // A failed read is not "no job": the step stays as it was.
    if (jobError) console.error('[deal-page] job read failed', jobError)
    const found = jobError || anyJob?.length ? null : await readApprovedNoJob(supabase, profile.org_id, proposals ?? [], completedContracts.flatMap((c: any) => (c.quote_approval_id ? [c.quote_approval_id] : [])))
    if (found) {
      const { title, body, href, label } = approvedNoJobStep(found, propWord)
      nextStep = { icon: '✅', title, body, bg: 'bg-green-50 border-green-200', titleColor: 'text-green-800', link: href, linkLabel: label }
    }
  }

  const contractButton = builtInContracts ? (
            <CreateContractButton
              opportunityId={params.id}
              proposalId={acceptedProposal?.id}
              customerName={leadRow?.homeowner_name || opportunity.customers?.name || ''}
              customerEmail={leadRow?.email || opportunity.customers?.email || ''}
              customerPhone={leadRow?.phone || opportunity.customers?.phone || ''}
              projectAddress={opportunity.address_text || ''}
              projectCost={
                acceptedProposal?.financed_contract_total != null && acceptedProposal.financed_contract_total > 0
                  ? acceptedProposal.financed_contract_total
                  : acceptedProposal?.total || 0
              }
              defaultFinanceCompany={acceptedProposal?.financing_lender_name}
              totalSquares={contractTotalSquares}
              scopeOfWork={acceptedProposal?.scope_of_work || ''}
              orgFeatures={orgFeatures}
            />
            ) : (
              <Link href={sendFormHref({ customerId: opportunity.customer_id ?? null, opportunityId: params.id, name: leadRow?.homeowner_name || opportunity.customers?.name || null, email: leadRow?.email || opportunity.customers?.email || null })} className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800">
                Send an agreement
              </Link>
            )

  return (
    <div className={embedded ? '' : 'min-h-screen bg-gray-50'}>
      {!embedded && <Nav />}
      {/* Inside the Customer File the cards sit on the file's own page: no second ground, width or padding. */}
      <div className={embedded ? '' : `${queueEnabled ? 'max-w-7xl' : 'max-w-5xl'} mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8`}>
        <div className={queueEnabled ? 'xl:flex xl:items-start xl:gap-6' : ''}>
          {queueEnabled && (
            <OpportunityQueueSidebar
              currentOpportunityId={params.id}
              filters={queueFilters}
            />
          )}

          <div className={queueEnabled ? 'min-w-0 flex-1' : ''}>
            {/* Inside the Customer File the header above already says who and where, and there is nowhere to go back to. */}
            {embedded ? null : <div className="mb-4 sm:mb-6">
              <BackLink
                href={backHref}
                label={insideSalesView ? 'Inside Sales' : queueEnabled ? 'Filtered Opportunities' : 'Opportunities'}
              />
            </div>}

        {/* Header card — customer name as title */}
        <div className={embedded ? 'rounded-card border border-surface-line bg-surface mb-3' : 'bg-white shadow rounded-xl overflow-hidden mb-4 sm:mb-6'}>
          {/* Status color band */}
          {embedded ? null : <div className={`h-1.5 ${opportunityStatusBand[opportunity.status] || 'bg-gray-300'}`} />}
          <div className={embedded ? 'p-4' : 'p-5 sm:p-6'}>
            <div className="flex items-start justify-between gap-4 mb-4">
              <div className="min-w-0">
                {embedded ? <h3 className="text-ui-lg font-semibold text-ink">Deal</h3> : <>
                <h1 className="look-h1 text-ui-title break-words text-ink">{customerName}</h1>
                <p className="text-gray-700 mt-0.5 text-sm sm:text-base break-words">{opportunity.address_text || 'No address'}</p>
                </>}
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <span className={`px-2.5 py-0.5 text-xs font-semibold rounded-full capitalize ${
                    opportunityStatusColors[opportunity.status] || 'bg-gray-100 text-gray-800'
                  }`}>
                    {opportunity.status.replace(/_/g, ' ')}
                  </span>
                  {/* Every deal was created as 'roofing' (the column default): another trade's company does not show that. */}
                  {(isRoofing || opportunity.project_type !== 'roofing') && (
                  <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-gray-100 text-gray-700 capitalize">
                    {opportunity.project_type || '—'}
                  </span>
                  )}
                  {hasRepWorkingHandoffGrace && !hasInsideSalesFollowUp && (
                    <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-violet-100 text-violet-800">
                      Rep working (grace)
                    </span>
                  )}
                  {hasInsideSalesFollowUp && insideSalesFollowUpKind && (
                    <span
                      className={`px-2.5 py-0.5 text-xs font-semibold rounded-full ${
                        insideSalesFollowUpKind === 'knockback'
                          ? insideSalesCallability && !insideSalesCallability.callableNow
                            ? 'bg-violet-100 text-violet-800'
                            : 'bg-orange-100 text-orange-900'
                          : insideSalesFollowUpKind === 'storm'
                            ? 'bg-sky-100 text-sky-900'
                          : insideSalesFollowUpKind === 'handoff' &&
                              insideSalesCallability &&
                              !insideSalesCallability.callableNow
                            ? 'bg-violet-100 text-violet-800'
                            : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {insideSalesFollowUpKind === 'knockback'
                        ? insideSalesCallability && !insideSalesCallability.callableNow
                          ? `Knockback · Opens ${insideSalesCallability.eligibleAtIso ? new Date(insideSalesCallability.eligibleAtIso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'soon'}`
                          : `Knockback · Ready for you`
                        : insideSalesFollowUpKind === 'storm'
                          ? 'Storm follow-up (est.) · Ready for you'
                        : insideSalesFollowUpKind === 'didnt_sit'
                          ? "Didn't sit · Ready for you"
                          : insideSalesCallability && !insideSalesCallability.callableNow
                            ? `${handoffInspectionLabel || 'Handoff'} · Opens ${insideSalesCallability.eligibleAtIso ? new Date(insideSalesCallability.eligibleAtIso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'soon'}`
                            : `${handoffInspectionLabel || 'Handoff'} · Ready for you`}
                    </span>
                  )}
                </div>
              </div>
              {canDeleteDeal(profile) && !embedded && (
                <div className="shrink-0">
                  <DeleteOpportunityButton
                    opportunityId={params.id}
                    customerName={customerName}
                  />
                </div>
              )}
            </div>

            {/* Info grid — compact */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 pt-4 border-t text-sm">
              {(lane.showSetter || setter) && (
              <div>
                <p className="text-xs font-medium text-gray-600 uppercase tracking-wide">Setter</p>
                <p className="text-gray-900 mt-0.5">{setter?.full_name || '—'}</p>
              </div>
              )}
              <div>
                <p className="text-xs font-medium text-gray-600 uppercase tracking-wide">{lane.closer}</p>
                <p className="text-gray-900 mt-0.5">{closer?.full_name || '—'}</p>
              </div>
              {(!pageHidden(orgProfile, '/referral-partners') || referredBy) && (
              <ReferredByPicker
                opportunityId={opportunity.id}
                current={referredBy}
                canEdit={canSetReferredBy(profile.role, await getPartnerAccess(supabase, authUser.id, profile))}
              />
              )}
              {embedded && opportunity.customer_id ? null : <div>
                <p className="text-xs font-medium text-gray-600 uppercase tracking-wide">Customer</p>
                {opportunity.customer_id ? (
                  <>
                    {viewerPermissionNames.has('customers:view') || isOrgSuperuserRoleSlug(profile.role) ? (
                      <Link href={`/customers/${opportunity.customer_id}`} className="text-brand-700 hover:text-brand-900 mt-0.5 inline-block">
                        {opportunity.customers?.name || 'View'}
                      </Link>
                    ) : (
                      <p className="text-gray-900 mt-0.5">{opportunity.customers?.name || '—'}</p>
                    )}
                    <p className="text-gray-900 mt-0.5">
                      <PhoneLink value={leadRow?.phone || opportunity.customers?.phone || opportunity.contact_phone} />
                    </p>
                  </>
                ) : (
                  <>
                    <div className="mt-0.5">
                      <LinkCustomerButton sourceType="opportunity" sourceId={opportunity.id} className="" />
                    </div>
                    <p className="text-gray-900 mt-0.5">
                      <PhoneLink value={leadRow?.phone || opportunity.customers?.phone || opportunity.contact_phone} />
                    </p>
                  </>
                )}
              </div>}
              {opportunity.lead_id && !embedded && (
                <div>
                  <p className="text-xs font-medium text-gray-600 uppercase tracking-wide">Lead</p>
                  <Link href={`/leads/${opportunity.lead_id}`} className="text-brand-700 hover:text-brand-900 mt-0.5 inline-block">
                    {leadRow?.homeowner_name || 'View lead'}
                  </Link>
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t flex flex-wrap gap-2">
              {opportunity.customer_id && !embedded && <RemindButton target={{ customerId: opportunity.customer_id }} />}
              {embedded ? (
                <MeasureMenu
                  exteriorHref={canJobBoard && measureToolEnabled ? `/opportunities/${params.id}/measure` : null}
                  roofHref={measureToolEnabled && !isSalesDocBarredViewer ? `/tools/roof-measure?opportunity_id=${params.id}&address=${encodeURIComponent(opportunity.address_text || '')}` : null}
                />
              ) : null}
              {canJobBoard && measureToolEnabled && !embedded && (
                <Link
                  href={`/opportunities/${params.id}/measure`}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
                >
                  Measure Exterior
                </Link>
              )}
              {measureToolEnabled && !isSalesDocBarredViewer && !embedded && (
                <Link
                  href={`/tools/roof-measure?opportunity_id=${params.id}&address=${encodeURIComponent(opportunity.address_text || '')}`}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50"
                >
                  Measure Roof
                </Link>
              )}
              {/* Gutters: line and button beside Measure Roof (nothing unless the company turned it on). */}
              <RecordGutters profile={profile as never} opportunityId={params.id} className="w-full" />
            </div>

            {/* Mark Lost — de-emphasized, at bottom of card */}
            {opportunity.status !== 'lost' && opportunity.status !== 'won' && (
              <div className="mt-4 pt-3 border-t flex justify-end">
                <form action={markOpportunityLostAction}>
                  <button
                    type="submit"
                    className="text-sm font-medium px-3 py-1.5 rounded-lg border border-gray-200 text-gray-700 hover:border-red-200 hover:text-red-700 hover:bg-red-50/50 transition-colors"
                  >
                    Mark as lost
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>

        {/* Next Step Banner */}
        {/* In the Customer File the header names the next step: this one is a quiet row with the same actions. */}
        {/* In the file, the Close appointment row below already asks for the close: not twice. */}
        {nextStep && !(embedded && showCloseStatus && !closeScheduledFor && nextStep.link === '#close-section' && !nextStep.actions && !nextStep.secondaryLink && !nextStep.showMarkLost) && (
          <div className={`rounded-xl border p-4 mb-4 sm:mb-6 flex items-start gap-3 ${embedded ? 'border-surface-line bg-surface' : nextStep.bg}`}>
            {embedded ? null : <span className="text-2xl shrink-0">{nextStep.icon}</span>}
            <div className="flex-1 min-w-0">
              <p className={`font-semibold text-sm sm:text-base ${embedded ? 'text-ink' : nextStep.titleColor}`}>{nextStep.title}</p>
              {embedded ? null : <p className="text-sm text-gray-600 mt-0.5">{nextStep.body}</p>}
              {nextStep.actions}
              <div className={`${nextStep.actions ? '' : 'mt-3 '}flex flex-wrap items-center gap-2`}>
                {nextStep.link && (
                  <Link
                    href={nextStep.link}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-300 text-sm font-semibold rounded-lg shadow-sm hover:bg-gray-50 text-gray-900"
                  >
                    {nextStep.linkLabel || 'Take action'} →
                  </Link>
                )}
                {nextStep.secondaryLink && (
                  <Link
                    href={nextStep.secondaryLink}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-white/80 border border-gray-200 text-sm font-medium rounded-lg hover:bg-white text-gray-800"
                  >
                    {nextStep.secondaryLabel || 'More'} →
                  </Link>
                )}
                {nextStep.showMarkLost && opportunity.status !== 'lost' && opportunity.status !== 'won' && (
                  <form action={markOpportunityLostAction} className="inline">
                    <button
                      type="submit"
                      className="inline-flex items-center px-3 py-2 text-sm font-semibold rounded-lg border border-red-300 text-red-800 bg-white hover:bg-red-50 shadow-sm"
                    >
                      Mark as lost
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>
        )}

        {!['won', 'lost'].includes(String(opportunity.status).toLowerCase()) && stageToPutBack(opportunity.pipeline_stage) && canViewInsideSalesFollowUp(insideSalesAccessInput) ? (
          <PutBackOnList opportunityId={params.id} />
        ) : null}

        {hasInsideSalesFollowUp &&
          canViewInsideSalesQueue &&
          insideSalesFollowUpKind &&
          (insideSalesFollowUpKind === 'didnt_sit' ||
            insideSalesFollowUpKind === 'handoff' ||
            insideSalesFollowUpKind === 'knockback' ||
            insideSalesFollowUpKind === 'storm') && (
            <div className="mb-4 sm:mb-6">
              <InsideSalesFollowUpDrawer
                opportunityId={params.id}
                customerName={customerName}
                customerPhone={customerPhone}
                followUpKind={insideSalesFollowUpKind}
                handoffOutcomeLabel={handoffInspectionLabel}
                knockbackReason={(opportunity as { knockback_reason?: string | null }).knockback_reason ?? null}
                assignedToName={assignedInsideSalesName}
                statusLabel={String(insideSalesFollowUpStatusForDrawer || 'new').replace(/_/g, ' ')}
                nextFollowUpAt={opportunity.follow_up_at}
                closerNotes={opportunity.inspection_notes}
                callableNow={insideSalesCallability?.callableNow ?? true}
                eligibleAtIso={insideSalesCallability?.eligibleAtIso ?? null}
                adminHandoffDelayDays={insideSalesCallability?.adminHandoffDelayDays ?? null}
                visible
                canManage={canViewInsideSalesQueue}
                canSelfAssign={canSelfAssignInsideSalesDetail}
                activities={(activities || []).map((a: any) => ({
                  id: a.id,
                  type: a.type,
                  body: a.body,
                  created_at: a.created_at,
                  users: a.users,
                }))}
              />
            </div>
          )}

        {/* Canvass Notes Section */}
        {leadRow?.canvass_notes && !(embedded && notesBeside) && (
          <div className="bg-white shadow rounded-lg p-6 mb-6">
            <h2 className="text-xl font-bold text-gray-900 mb-4">{orgFeatures.canvassing ? 'Canvass Notes' : 'Lead notes'}</h2>
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <p className="text-sm text-gray-700 whitespace-pre-wrap">{leadRow.canvass_notes}</p>
              <p className="text-xs text-gray-700 mt-2">
                {orgFeatures.canvassing ? 'Notes from initial canvass visit' : 'Notes from the first contact'}
              </p>
            </div>
          </div>
        )}

        {/* Inspection Feedback Section */}
        {(opportunityForInspectionUi.inspection_outcome || (inspectionUpdates && inspectionUpdates.length > 0)) && (
          <div className={card}>
            <h2 className={`${cardTitle} mb-4`}>{baseInsp ? 'Inspection Feedback' : `${inspWord} Feedback`}</h2>
            
            {opportunityForInspectionUi.inspection_outcome && (
              <div className="mb-4 p-4 rounded-lg bg-gray-50 border">
                <div className="flex items-center gap-3 mb-2">
                  <span className={`px-3 py-1 rounded-full text-sm font-medium ${
                    opportunityForInspectionUi.inspection_outcome === 'sale' ? 'bg-green-100 text-green-700' :
                    opportunityForInspectionUi.inspection_outcome === 'said_no' ? 'bg-red-100 text-red-700' :
                    opportunityForInspectionUi.inspection_outcome === 'not_home' ? 'bg-yellow-100 text-yellow-700' :
                    opportunityForInspectionUi.inspection_outcome === 'needs_repair' ? 'bg-orange-100 text-orange-700' :
                    opportunityForInspectionUi.inspection_outcome === 'rescheduled' ? 'bg-blue-100 text-blue-700' :
                    'bg-gray-100 text-gray-700'
                  }`}>
                    {opportunityForInspectionUi.inspection_outcome === 'sale' ? '✓ Sale' :
                     opportunityForInspectionUi.inspection_outcome === 'said_no' ? 'Said No' :
                     opportunityForInspectionUi.inspection_outcome === 'not_home' ? 'Not Home' :
                     opportunityForInspectionUi.inspection_outcome === 'needs_repair' ? outcomeLabel(orgProfile, 'needs_repair', 'Needs Repair') :
                     opportunityForInspectionUi.inspection_outcome === 'rescheduled' ? 'Rescheduled' :
                     sentenceCase(inspectionOutcomeDisplayLabel(inspectionOutcomeSettings, opportunityForInspectionUi.inspection_outcome, outcomeLabel(orgProfile, opportunityForInspectionUi.inspection_outcome, '')))}
                  </span>
                  {opportunityForInspectionUi.inspection_outcome_at && (
                    <span className="text-xs text-gray-700">
                      {new Date(opportunityForInspectionUi.inspection_outcome_at).toLocaleString()}
                    </span>
                  )}
                </div>
                {opportunityForInspectionUi.inspection_notes && (
                  <p className="text-sm text-gray-700 mt-2">{opportunityForInspectionUi.inspection_notes}</p>
                )}
              </div>
            )}

            {inspectionUpdates && inspectionUpdates.length > (embedded && opportunityForInspectionUi.inspection_outcome ? 1 : 0) && (
              <div className="space-y-3">
                <h3 className="text-sm font-medium text-gray-700">Feedback History</h3>
                {inspectionUpdates.map((update: any) => (
                  <div key={update.id} className="p-3 border rounded-lg">
                    <div className="flex items-center justify-between mb-2">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                        update.outcome === 'sale' ? 'bg-green-100 text-green-700' :
                        update.outcome === 'said_no' ? 'bg-red-100 text-red-700' :
                        update.outcome === 'not_home' ? 'bg-yellow-100 text-yellow-700' :
                        update.outcome === 'needs_repair' ? 'bg-orange-100 text-orange-700' :
                        'bg-gray-100 text-gray-700'
                      }`}>
                        {sentenceCase(inspectionOutcomeDisplayLabel(inspectionOutcomeSettings, update.outcome, outcomeLabel(orgProfile, update.outcome, '')))}
                      </span>
                      <span className="text-xs text-gray-700">
                        {new Date(update.created_at).toLocaleString()}
                      </span>
                    </div>
                    {update.notes && (
                      <p className="text-sm text-gray-700 mb-2">
                        <span className="font-medium">Notes:</span> {update.notes}
                      </p>
                    )}
                    {update.setter_feedback && (
                      <p className="text-sm text-brand-800 bg-brand-50 p-2 rounded">
                        <span className="font-medium">Setter Feedback:</span> {update.setter_feedback}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <InspectionResultReadOnlyCard result={oldDebrief} timeZone={orgTimeZone(orgSettings?.timezone)} cardClass={card} titleClass={cardTitle} />

        {/* Roof Report — customer-facing photo documentation PDF (roofing / insurance only) */}
        {showRoofReport && (
        <div id="roof-report-section" className={`scroll-mt-20 ${card}`}>
          <div className="flex items-center justify-between gap-3 mb-2">
            <h2 className={cardTitle}>Roof Report</h2>
            <Link
              href={`/opportunities/${params.id}/report`}
              prefetch={false}
              className="px-4 py-2 bg-[#B0904E] text-[#2B2A28] text-sm font-bold rounded-lg hover:brightness-105"
            >
              {inspectionReport ? 'Open Report Builder' : embedded ? 'Start report' : '📷 Start Roof Report'}
            </Link>
          </div>
          {inspectionReport ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-800">
              <span>
                <strong>{inspectionReportPhotoCount}</strong> photo{inspectionReportPhotoCount !== 1 ? 's' : ''}
              </span>
              {inspectionReport.pdf_generated_at ? (
                <span>
                  PDF built {new Date(inspectionReport.pdf_generated_at).toLocaleDateString()}
                  {inspectionReport.pdf_size_bytes
                    ? ` (${(inspectionReport.pdf_size_bytes / 1048576).toFixed(1)} MB)`
                    : ''}
                </span>
              ) : (
                <span className="text-amber-700 font-medium">No PDF built yet</span>
              )}
              {inspectionReport.last_sent_to ? (
                <span>
                  Sent to {inspectionReport.last_sent_to}
                  {inspectionReport.last_sent_at
                    ? ` on ${new Date(inspectionReport.last_sent_at).toLocaleDateString()}`
                    : ''}
                </span>
              ) : null}
              {inspectionReport.pdf_generated_at ? (
                <span className="flex gap-2 ml-auto">
                  <a
                    href={`/api/inspection-reports/${inspectionReport.id}/pdf?redirect=1`}
                    target="_blank"
                    rel="noopener"
                    className="px-4 py-2 border border-gray-300 text-gray-800 text-sm font-semibold rounded-lg hover:bg-gray-50"
                  >
                    View PDF
                  </a>
                  <CopyShareLinkButton shareToken={inspectionReport.share_token} />
                </span>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-gray-700">
              {embedded ? (
                'Photo report for the customer. Just add photos.'
              ) : (
                <>
                  Photo-documented inspection report the customer keeps and can hand to their insurance carrier.
                  Prefilled from this opportunity — the rep just adds photos.
                </>
              )}
            </p>
          )}
        </div>
        )}

        {/* Roof Measurements + Design — hidden for inside-sales viewers (closer/ops territory) */}
        {!isSalesDocBarredViewer && (
        <>
        {showRoofMeasurements ? (
        embedded && !measurements?.length ? (
          // The one Measure button above starts it.
          // roofing-ok: only with roof sections on
          <EmptyRow title="Roof measurements" />
        ) : (
        <div className="bg-white shadow rounded-lg p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold text-gray-900">Roof Measurements</h2>
            <div className="flex gap-2">
              {measureToolEnabled && !embedded && (
                <Link
                  href={`/tools/roof-measure?opportunity_id=${params.id}&address=${encodeURIComponent(opportunity.address_text || '')}`}
                  className="px-4 py-2 bg-brand-700 text-white text-sm font-semibold rounded-lg hover:bg-brand-800 flex items-center gap-2"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                  </svg>
                  Measure Roof
                </Link>
              )}
            </div>
          </div>
          
          {measurements && measurements.length > 0 ? (
            <div className="space-y-3">
              {measurements.map((measurement: any) => (
                <div
                  key={measurement.id}
                  className="p-4 border rounded-lg bg-gray-50"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          measurement.source === 'in_house' ? 'bg-brand-100 text-brand-800' :
                          measurement.source === 'eagleview' ? 'bg-orange-100 text-orange-700' :
                          measurement.source === 'roofr' ? 'bg-green-100 text-green-700' :
                          'bg-gray-100 text-gray-700'
                        }`}>
                          {measurement.source === 'in_house' ? `${orgBrand.shortName} Measure` : 
                           measurement.source.charAt(0).toUpperCase() + measurement.source.slice(1)}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          measurement.status === 'completed' ? 'bg-green-100 text-green-700' :
                          measurement.status === 'pending' ? 'bg-yellow-100 text-yellow-700' :
                          'bg-gray-100 text-gray-700'
                        }`}>
                          {measurement.status.charAt(0).toUpperCase() + measurement.status.slice(1)}
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 mt-1">
                        {new Date(measurement.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <DeleteRoofMeasurementButton measurementId={measurement.id} />
                      <div className="text-right">
                        <p className="text-2xl font-bold text-gray-900">
                          {measurement.total_squares?.toFixed(1) || '—'}
                        </p>
                        <p className="text-xs text-gray-700">squares</p>
                      </div>
                    </div>
                  </div>
                  {measurement.status === 'completed' && (
                    <div className="mt-3 pt-3 border-t grid grid-cols-3 gap-4 text-sm">
                      <div>
                        <span className="text-gray-700">Area:</span>
                        <span className="ml-1 font-medium">{measurement.total_area_sqft?.toLocaleString() || '—'} sqft</span>
                      </div>
                      <div>
                        <span className="text-gray-700">Pitch:</span>
                        <span className="ml-1 font-medium">{measurement.predominant_pitch || '—'}</span>
                      </div>
                      <div>
                        <span className="text-gray-700">Facets:</span>
                        <span className="ml-1 font-medium">{measurement.facet_count || '—'}</span>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8 border-2 border-dashed border-gray-200 rounded-lg">
              <svg className="w-12 h-12 text-gray-300 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
              </svg>
              <p className="text-gray-700 text-sm mb-3">No roof measurements yet</p>
              {measureToolEnabled ? (
                <Link
                  href={`/tools/roof-measure?opportunity_id=${params.id}&address=${encodeURIComponent(opportunity.address_text || '')}`}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-brand-700 text-white text-sm font-medium rounded-lg hover:bg-brand-800"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                  </svg>
                  Measure with {orgBrand.shortName} Tool
                </Link>
              ) : (
                <p className="text-gray-600 text-xs">
                  In-house measurement tool is disabled. Use external integrations.
                </p>
              )}
            </div>
          )}
        </div>
        )
        ) : (
          /* Lawn & landscape: quotes first (Nathan, 2026-11-23), then the property's lawn / bed areas and its plan options
             where the roof measure was. */
          <>
          {proposalsSection}
          <OpportunityYardAndPlans
            profile={profile as never}
            opportunityId={params.id}
            customerId={opportunity.customer_id ?? null}
            leadId={opportunity.lead_id ?? null}
            embedded={embedded}
          />
          </>
        )}

        {showDesign && (embedded && !designPdfUrl ? (
        <EmptyRow title="Design" open="Upload">
          <DesignPdfUpload opportunityId={params.id} />
        </EmptyRow>
        ) : (
        <div className="bg-white shadow rounded-lg p-6 mb-6">
          <h2 className="text-xl font-bold text-gray-900 mb-4">Design</h2>
          {designPdfUrl ? (
            <div className="mb-4 text-sm">
              <a
                href={designPdfUrl}
                className="text-brand-700 hover:text-brand-900"
                target="_blank"
                rel="noreferrer"
              >
                View current design PDF →
              </a>
            </div>
          ) : (
            <p className="text-sm text-gray-700 mb-4">No design PDF uploaded yet.</p>
          )}
          <DesignPdfUpload opportunityId={params.id} />
        </div>
        ))}
        </>
        )}

        {showRoofMeasurements && proposalsSection}

        {/* Contract Section — hidden for inside-sales viewers */}
        {!isSalesDocBarredViewer && (
        <>
        {embedded && !orderFormContracts?.length ? (
          <EmptyRow id="contract-section" title="Contract" action={contractButton} />
        ) : (
        <div id="contract-section" className={`scroll-mt-20 ${card}`}>
          <div className="flex items-center justify-between mb-4">
            <h2 className={cardTitle}>Contract</h2>
            {contractButton}
          </div>

          {orderFormContracts && orderFormContracts.length > 0 ? (
            <div className="space-y-3">
              {orderFormContracts.filter((c: any) => !(listed?.agreements && c.status === 'completed' && c.pdf_url)).map((contract: any) => (
                <ContractListItem key={contract.id} contract={contract} />
              ))}
              {listed?.agreements && orderFormContracts.some((c: any) => c.status === 'completed' && c.pdf_url) ? (
                <details>
                  <summary className="flex min-h-tap cursor-pointer items-center text-sm font-semibold text-gray-900">Signing records and certificates</summary>
                  <div className="space-y-3">
                    {orderFormContracts.filter((c: any) => c.status === 'completed' && c.pdf_url).map((contract: any) => (
                      <ContractListItem key={contract.id} contract={contract} />
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          ) : (
            <div className="text-center py-6 border-2 border-dashed border-gray-200 rounded-lg">
              <svg className="w-12 h-12 text-gray-300 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <p className="text-gray-700 text-sm mb-2">No contracts created yet</p>
              <p className="text-xs text-gray-600">
                {!builtInContracts
                  ? `${orgFeatures.quoteApproval ? `Send a ${propWord.toLowerCase()} for approval, or upload` : 'Upload'} the signed contract below`
                  : acceptedProposal
                  ? 'Click "Create Contract" to generate an order form for signing'
                  : 'Create and accept a proposal first, then create a contract'}
              </p>
            </div>
          )}

          </div>
        )}

        {/* Not sold yet, or an upload that still has no job: the sale. Sold by an approved quote or an upload: more pages, corrections. */}
        {(!signedSale && !hasLiveJob) || unfinishedUpload ? (
          <div data-fix={`contract:${params.id}`} className="scroll-mt-20">
          <ContractUpload
            compact={embedded}
            opportunityId={params.id}
            unfinished={unfinishedUpload}
            waitingFile={waitingContract?.name ?? null}
            today={ymdInZone(new Date(), orgTimeZone(orgSettings?.timezone))}
            defaultPrice={acceptedProposal ? Number(acceptedProposal.financed_contract_total) || Number(acceptedProposal.total) || null : null}
          />
          </div>
        ) : hasLiveJob || signedSale?.quote_approval_id || isUploadedContract(signedSale) ? (
          <ContractFiles opportunityId={params.id} recordedPrice={Number(signedSale?.project_cost) || null} canCorrect={isUploadedContract(signedSale) && canCancelJob} />
        ) : null}
        </>
        )}

        {showCloseStatus && (
        <div id="close-section" className="scroll-mt-20">
          <CloseAppointmentStatusSection
            compact={embedded}
            opportunityId={params.id}
            scheduledFor={closeScheduledFor}
            outcome={closeOutcome}
            outcomeLabel={closeOutcomeDisplayLabel}
            outcomeSubmittedAt={closeOutcomeSubmittedAt}
            closeAppointmentId={closeAppointmentId}
            scheduledAppointmentId={closeAppointmentId ? null : closeScheduledAppointmentId}
          />
        </div>
        )}

        <div className={embedded ? 'space-y-3' : 'grid grid-cols-1 lg:grid-cols-2 gap-6'}>
          {embedded && notesBeside ? null : (
          <div className="bg-white shadow rounded-lg p-6">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Activities</h2>
            <div className="space-y-4">
              {activities && activities.length > 0 ? (
                activities.map((activity: any) => (
                  <div key={activity.id} className="border-b border-gray-200 pb-3">
                    <div className="flex justify-between">
                      <span className="text-sm font-medium text-gray-900">
                        {activity.users?.full_name || 'Unknown'}
                      </span>
                      <span className="text-xs text-gray-700">
                        {new Date(activity.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600 mt-1 capitalize">
                      {activity.type.replace('_', ' ')}
                    </p>
                    <p className="text-sm text-gray-800 mt-1">{activity.body}</p>
                  </div>
                ))
              ) : (
                <p className="text-gray-700 text-sm">No activities</p>
              )}
            </div>
          </div>
          )}

          {embedded && visibleFiles.length === 0 ? null : (
          <div className={embedded ? card : 'bg-white shadow rounded-lg p-6'}>
            <h2 className={`${cardTitle} mb-4`}>{embedded ? 'Deal files' : 'Files'}</h2>
            <div className="space-y-2">
              {visibleFiles.length > 0 ? (
                visibleFiles.map((file: any) => {
                  const fileUrl = filesObjectHref(file.storage_path)
                  return (
                    <div key={file.id} className="flex items-center justify-between p-3 border rounded-lg hover:bg-gray-50">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 bg-gray-100 rounded flex items-center justify-center">
                          {file.mime_type?.startsWith('image/') ? (
                            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                            </svg>
                          ) : (
                            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                          )}
                        </div>
                        <div>
                          <p className="text-sm font-medium text-gray-900">{file.file_name}</p>
                          <p className="text-xs text-gray-700 capitalize">{file.tag}</p>
                        </div>
                      </div>
                      {fileUrl ? (
                      <a
                        href={fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-brand-700 hover:text-brand-900 text-sm font-medium flex items-center gap-1"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        Download
                      </a>
                      ) : (
                        <span className="text-sm text-[#4b4b48]">Not available</span>
                      )}
                    </div>
                  )
                })
              ) : (
                <p className="text-gray-700 text-sm">No files</p>
              )}
            </div>
          </div>
          )}
        </div>
          </div>
        </div>
      </div>
    </div>
  )
}
