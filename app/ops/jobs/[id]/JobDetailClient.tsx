'use client'

import { TradeChip } from '@/components/ui/trade-chip'
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import JobHistoryButton from '@/components/ops/JobHistoryButton'
import BackLink from '@/components/BackLink'
import {
  JOB_STATUS_CONFIG,
  jobStatusConfig,
  resumeStatusForJob,
  JOB_CANCELLATION_REASONS,
  isJobCancellationReason,
  jobCancellationReasonLabel,
  type JobCancellationReason,
  type JobStatus,
} from '@/lib/job-status'
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import Link from 'next/link'
import FixSpotlight from '@/components/needs-you/FixSpotlight'
import JobTradesCard, { type JobTradeView } from '@/components/ops/JobTradesCard'
import JobPaymentsCard from '@/components/ops/JobPaymentsCard'
import JobInvoicesCard from '@/components/ops/JobInvoicesCard'
import CompleteJobModal from '@/components/ops/CompleteJobModal'
import { PAID_IN_FULL_TOLERANCE_CENTS } from '@/lib/job-collection'
import JobPaymentMethodBanner, { normalizeJobPaymentMethod } from '@/components/ops/JobPaymentMethodBanner'
import JobCustomerRow from '@/components/job/JobCustomerRow'
import DesktopOnly from '@/components/customer-file/DesktopOnly'
import RemindButton from '@/components/reminders/RemindButton'
import JobCategory from '@/components/categories/JobCategory'
import { JobSectionHeader, JobProgressNext, JobPhoneBar } from '@/components/job/JobSections'
import JobRunSheetRow from '@/components/job/JobRunSheetRow'
import JobQuickLinks from '@/components/job/JobQuickLinks'
import { deriveMaterialsState, type MaterialsState } from '@/lib/job-materials-state'
import { JobCatchUpBox, JobOwnerBanner } from '@/components/ops/JobCatchUp'
import type { JobCatchUpResult } from '@/lib/job-catch-up'
import { isJobTab, jobNextStep, jobTabForAnchor, pickDefaultJobTab, tabsNeedingAttention, JOB_SECTION_BASE, type JobTab } from '@/lib/job-tabs'
import JobReadyToPayBanner from '@/components/ops/JobReadyToPayBanner'
import SettledExternallyCard from '@/components/ops/SettledExternallyCard'
import AINoteSummary from '@/components/jobs/AINoteSummary'
import JobWorkOrdersCard from '@/components/ops/JobWorkOrdersCard'
import { pipelineFor } from '@/lib/job-pipeline'
import JobLaborCard from '@/components/ops/JobLaborCard'
import LotJobCard from '@/components/ops/LotJobCard'
import AgreementFormLine from '@/components/signing/AgreementFormLine'
import type { AgreementFormView } from '@/lib/signing/agreement-form'
import type { LotJobInfo } from '@/lib/lot-job-info'
import { LOT_STAGE_LABELS, LOT_STAGE_STEPS } from '@/lib/lot-stage'
import SoldScopeCard, { type SoldProposalMeta } from '@/components/ops/SoldScopeCard'
import { noteMentionHighlightRegex } from '@/lib/note-mentions'
import JobMaterialsCard from '@/components/ops/JobMaterialsCard'
import SupplierOrdersCard from '@/components/ops/SupplierOrdersCard'
import PurchaseOrdersCard from '@/components/ops/PurchaseOrdersCard'
import { type JobSoldScope } from '@/components/ops/JobSoldScopeSummary'
import MaterialsOrderCard from '@/components/ops/MaterialsOrderCard'
import { dispatchMaterialOrderUpdated } from '@/lib/materials-order-overrides'
import FinalPhotosCard from '@/components/ops/FinalPhotosCard'
import type { MaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import JobFileWorkspaceCard from '@/components/ops/JobFileWorkspaceCard'
import OperationsSnapshotCard from '@/components/ops/OperationsSnapshotCard'
import ChangeOrdersSection from '@/components/change-orders/ChangeOrdersSection'
import JobProjectTools from '@/components/project-tools/JobProjectTools'
import PayrollAttributionEditor from '@/components/payroll/PayrollAttributionEditor'
import { JobPaymentSummary } from '@/lib/types/job-payments'
import { COMMISSION_SOURCE_LABEL, jobProfitCents, type JobCommission } from '@/lib/job-commission-actual-shared'
import { computeFinancedContractTotal, netCommissionableFromJob } from '@/lib/financing'
import { canShowCompletionCertificateBoardLink } from '@/lib/ops-completion-cert-link'
import { jobDirectCost, type JobCostSummary } from '@/lib/job-cost-ledger'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { filesDocHref } from '@/lib/files/files-object'
import { useOrgFeatures, useOrgProfile, useRoofingWord } from '@/hooks/useOrgFeatures'
import { agreementTitle, APPROVED_QUOTE_NAME } from '@/lib/contracts/terms'
import { profileHasRoofMaterials, roofingOr, type ClientOrgProfile } from '@/lib/org-profile'
import type { OrgFeatures } from '@/lib/org-features'
import InsuranceClaimCard from '@/components/insurance/InsuranceClaimCard'
import { CLAIM_STAGE_LABELS } from '@/lib/insurance-claims/rules'


interface Job {
  id: string
  org_id: string
  project_id: string
  job_number: string
  status: JobStatus
  job_type: string
  address_text: string
  sale_amount: number | null
  collected_cents?: number | null
  deposit: number | null
  deposit_required_percent: number | null
  cancelled_at?: string | null
  cancellation_reason?: string | null
  cancellation_notes?: string | null
  finance_submitted_at: string | null
  payroll_sent_at?: string | null
  payroll_settled_externally_at?: string | null
  settled_externally_reason?: string | null
  sale_date: string | null
  materials_status: string
  /** false = this job has no materials step (a lawn job that sold nothing needing an order); left out = it has one (lib/job-materials-need.ts). */
  needs_materials?: boolean
  materials_ordered_at: string | null
  materials_eta: string | null
  materials_notes: string | null
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_duration_hours: number | null
  permit_required: boolean
  permit_status: string
  permit_number: string | null
  started_at: string | null
  completed_at: string | null
  completion_notes: string | null
  priority: string
  internal_notes: string | null
  /** Ops acknowledged closing despite contract balance (complete and/or collected short). */
  allow_close_with_balance?: boolean | null
  close_balance_reason?: string | null
  /** Super admin who forced paid-in-full (lib/job-collection.ts); null = legacy flag, not forced. */
  close_balance_by?: string | null
  dealer_fee_amount?: number | null
  dealer_fee_percent?: number | null
  financing_program_id?: string | null
  financing_lender_name?: string | null
  financed_contract_total?: number | null
  financing_term_months?: number | null
  financing_rate?: number | null
  // Insurance
  job_source?: 'retail' | 'insurance'
  insurance_stage?: string | null
  acv_amount?: number | null
  depreciation_amount?: number | null
  supplement_amount?: number | null
  claim_number?: string | null
  insurance_company?: string | null
  final_front: boolean
  final_back: boolean
  final_left: boolean
  final_right: boolean
  final_slope_1: boolean
  final_slope_2: boolean
  flashing_detail: boolean
  pipe_boots: boolean
  before_photos: string[]
  progress_photos: string[]
  after_photos: string[]
  created_at: string
  accepted_proposal_id?: string | null
  accepted_estimate_id?: string | null
  linked_proposal_id?: string | null
  opportunity_id?: string | null
  payroll_attribution?: {
    opportunity_id: string
    setter_user_id: string | null
    closer_user_id: string | null
    setter_name: string | null
    closer_name: string | null
  } | null
  special_instructions?: string | null
  assigned_crew?: { id: string; name: string; color: string; phone: string } | null
  assigned_sub?: { id: string; company_name: string; contact_name: string; phone: string } | null
  customer?: { id: string; name: string; phone: string; email: string } | null
  salesperson?: { id: string; full_name: string } | null
  project?: {
    id: string
    scope_of_work: string | null
    product_summary: string | null
    ops_notes: string | null
    permits_status?: string | null
    install_date?: string | null
    /** Latest project review questionnaire JSON (all fields shown in Operations Snapshot) */
    project_review?: unknown
    payment_method?: string | null
    sold_roof_squares?: number | null
  } | null
  installation_agreement?: { pdf_url: string | null; status: string; agreement_type?: string | null; agreement_name?: string } | null
  roof_report?: { id: string; pdf_generated_at: string | null } | null
  sold_scope?: JobSoldScope | null
  /** Sold scope card extras read with the job (total null without job financials). */
  sold_proposal_meta?: SoldProposalMeta | null
  /** This job gets the computed roof list (`loadJobRoofWork`). */
  roof_work?: boolean
}

/** DB/JSON may surface cents as number or numeric string — keep workflow math + enable checks reliable. */
function coerceCollectedCents(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

/** Unpaid cents on contract; prefer billing API remaining_cents (same integer math as PATCH). */
function unpaidContractBalanceCents(args: {
  paymentSummary: JobPaymentSummary | null
  contractSaleAmountCents: number
  recordedCollectedCents: number
}): number {
  const { paymentSummary, contractSaleAmountCents, recordedCollectedCents } = args
  if (paymentSummary) {
    const fromApi = coerceCollectedCents(paymentSummary.remaining_cents)
    if (fromApi !== null) {
      return Math.max(0, fromApi)
    }
  }
  if (contractSaleAmountCents <= 0) return 0
  return Math.max(0, contractSaleAmountCents - recordedCollectedCents)
}

/** First incomplete pipeline stage index (0–4), or 4 when fully done. */

type WorkflowBtnId = 'resume' | 'schedule' | 'materials' | 'startJob' | 'complete' | 'collected'

function getWorkflowPrimaryAndSecondaryIds(job: Job, materialsStep = true): { primary: WorkflowBtnId; secondary: WorkflowBtnId[] } {
  // A paused job's only next step is un-pausing it — no crews/invites while it's on hold.
  if (job.status === 'on_hold') return { primary: 'resume', secondary: [] }
  const show: Record<Exclude<WorkflowBtnId, 'resume'>, boolean> = {
    schedule: true,
    // One tap that records the order (and moves Sold → Material Ordering). The old
    // "Start Material Ordering" / "Materials Ready" pair were status flips nobody used;
    // booking a crew already moves the job to Scheduled (deriveJobSchedule).
    materials: materialsStep && (job.status === 'sold' || job.status === 'materials') && (job.materials_status || 'not_ordered') === 'not_ordered',
    startJob: job.status === 'scheduled',
    complete: job.status === 'in_progress',
    collected: job.status === 'complete',
  }
  let primary: WorkflowBtnId
  if (!job.scheduled_date) primary = 'schedule'
  else if (show.materials) primary = 'materials'
  else if (show.startJob) primary = 'startJob'
  else if (show.complete) primary = 'complete'
  else if (show.collected) primary = 'collected'
  else primary = 'schedule'

  const order: Exclude<WorkflowBtnId, 'resume'>[] = ['schedule', 'materials', 'startJob', 'complete', 'collected']
  const secondary = order.filter((id) => id !== primary && show[id])
  return { primary, secondary }
}

function renderWorkflowButton(
  job: Job,
  id: WorkflowBtnId,
  isPrimary: boolean,
    opts: {
    saving: boolean
    goToCrews: () => void
    updateStatus: (newStatus: JobStatus, extraUpdates?: Record<string, unknown>) => void | Promise<void>
    markMaterialsOrdered: () => void | Promise<void>
    /** A company that is not roofing orders through a purchase order: the button opens the Materials tab instead of recording a tap. Left out = the one tap. */
    goToMaterials?: () => void
    handleCompleteClick: () => void
    handleCollectedClick: () => void
    markCollectedDisabled: boolean
    markCollectedTitle?: string
  }
) {
  const outline =
    'min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-sm text-gray-800 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300'
  const primaryIndigo =
    'min-h-[44px] px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 text-sm font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
  const primaryGreen =
    'min-h-[44px] px-4 py-2 bg-green-700 text-white rounded-lg hover:bg-green-800 text-sm font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
  const primaryGray =
    'min-h-[44px] px-4 py-2 bg-gray-800 text-white rounded-lg hover:bg-gray-900 text-sm font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
  const pc = isPrimary ? primaryIndigo : outline
  const pcGreen = isPrimary ? primaryGreen : outline
  const pcGray = isPrimary ? primaryGray : outline
  const { saving, goToCrews, updateStatus, markMaterialsOrdered, goToMaterials, handleCompleteClick, handleCollectedClick, markCollectedDisabled, markCollectedTitle } = opts

  switch (id) {
    case 'resume': {
      const target = resumeStatusForJob(job)
      return (
        <button key={id} type="button" onClick={() => updateStatus(target)} disabled={saving} className={pc}>
          Resume job → {JOB_STATUS_CONFIG[target].label}
        </button>
      )
    }
    case 'schedule':
      return (
        <button key={id} type="button" onClick={goToCrews} className={pc}>
          {job.scheduled_date ? 'Crews & schedule' : 'Schedule crews'}
        </button>
      )
    case 'materials':
      return (
        <button
          key={id}
          type="button"
          onClick={() => (goToMaterials ? goToMaterials() : void markMaterialsOrdered())}
          disabled={saving}
          className={pc}
        >
          {goToMaterials ? 'Order materials' : 'Mark materials ordered'}
        </button>
      )
    case 'startJob':
      return (
        <button
          key={id}
          type="button"
          onClick={() => updateStatus('in_progress')}
          disabled={saving}
          className={pcGreen}
        >
          Start Job
        </button>
      )
    case 'complete':
      return (
        <button
          key={id}
          type="button"
          onClick={handleCompleteClick}
          disabled={saving}
          className={pcGreen}
        >
          Mark Job Complete
        </button>
      )
    case 'collected':
      return (
        <button
          key={id}
          type="button"
          onClick={handleCollectedClick}
          disabled={saving || markCollectedDisabled}
          title={markCollectedTitle}
          className={pcGray}
        >
          Mark as Collected
        </button>
      )
  }
}

interface JobChangeOrdersSectionProps {
  projectId: string
  projectAddress: string
  customerName: string
  customerEmail: string | null
  originalContractAmount: number
  originalContractDate: string | null
  originalContractId: string | null
  paymentMethod: string | null
  amountCollected: number
  jobId: string
  repName: string
  changeOrders: {
    id: string
    co_number: string
    signed_at: string
    customer_signed_at: string | null
    updated_total: number
    pdf_url: string | null
    pdf_storage_path?: string | null
    status: string
    signing_token: string | null
  }[]
}

interface FinancialSourceProposalOption {
  id: string
  proposal_number: string | null
  financing_lender_name: string | null
  financing_term_months: number | null
  financing_rate: number | null
  dealer_fee_percent: number | null
  dealer_fee_amount: number | null
  subtotal: number | null
}

interface JobDetailClientProps {
  /** Service plans started by this job's approved quote (not ended). Cancelling the job leaves them running. */
  quotePlanCount?: number
  /** Rendered inside the Customer File: no Nav, back link, or legacy notes card (the file's thread replaces it). */
  embedded?: boolean
  initialJob: Job
  /** Resolved server-side (project → contract → financing); null when genuinely unknown. */
  paymentMethod: string | null
  materialsCoverageOverrides?: MaterialsCoverageOverrides
  userRole: string
  canViewProfitability: boolean
  /** reports:financials: the Financials card (contract total, comp, profit, margin). Optional: defaults to hidden. */
  canViewReportFinancials?: boolean
  /** The company's own short name for "Net to …" (lib/org-brand.ts; falls back to the company name). */
  companyShortName?: string
  canDeleteProductionJob: boolean
  /** Admin or owner (lib/ops-access.ts `canCancelJob`): may cancel a sold job and undo a cancel. Optional: defaults to no. */
  canCancelJob?: boolean
  /** Ops edit access (jobs:edit): may email the run sheet. */
  canEditJobs?: boolean
  canViewJobBilling: boolean
  canEditPayrollAttribution: boolean
  canEditFinancialSource: boolean
  /** Owner flag (lib/super-admin.ts): may close a job with a balance. */
  isSuperAdmin?: boolean
  financialSourceProposalOptions: FinancialSourceProposalOption[]
  changeOrdersSection: JobChangeOrdersSectionProps | null
  /** Deep link from the route (/…/jobs/[id]/materials). */
  initialTab?: string | null
  /** The Customer File thread, used as the Notes tab on a phone. */
  notesSlot?: React.ReactNode
  /** The job's "Billing" (as sold / by the hour) card. Passed only to people with billing access; rendered in the Money tab / Financials area. */
  billingSlot?: React.ReactNode
  /** "Where this stands" (lib/job-catch-up.ts). Null/absent = the org has it off: nothing renders. */
  catchUp?: JobCatchUpResult | null
  /** Company feature switches resolved on the server (lib/org-features.ts), so a switched-off card never flashes. */
  orgFeatures?: OrgFeatures | null
  /** The company's industry profile resolved on the server (lib/org-profile.ts), so its words paint first time. */
  orgProfile?: ClientOrgProfile | null
  /** The company's own job fields card (Settings → Custom fields), built on the server. Null = the company has none. */
  detailsSlot?: React.ReactNode
  /** "Lot 14 · Oak Ridge" when the job's property is a builder's lot (property tools on). Null = nothing. */
  lotLabel?: string | null
  /** A builder's lot job (property tools on): its development agreement, PO # and where it stands. Null = not a lot job. */
  lotJob?: LotJobInfo | null
  /** The company's separate agreement on the approved quote behind this job (empty for everyone else). */
  agreementForms?: AgreementFormView[]
  /** The trade name for the type tag (other industries). undefined = the original behaviour (the raw type); null = hide the tag. */
  jobTypeLabel?: string | null
  /** The company's trades, for the chip's color. Left out = the standard trades. */
  tradeList?: ReadonlyArray<{ slug: string; label: string }>
}


interface JobNote {
  id: string
  note: string
  is_internal: boolean
  created_at: string
  user: { full_name: string } | null
}

interface OrgUser {
  id: string
  full_name: string
}

// ─── Insurance Card ────────────────────────────────────────────────────────────
const INSURANCE_STAGES: { value: string; label: string; probability: number }[] = [
  { value: 'contingency_signed',    label: CLAIM_STAGE_LABELS.contingency_signed,       probability: 35 },
  { value: 'claim_filed',           label: CLAIM_STAGE_LABELS.claim_filed,              probability: 50 }, // roofing-ok: insurance-gated
  { value: 'claim_approved',        label: CLAIM_STAGE_LABELS.claim_approved,           probability: 88 }, // roofing-ok: insurance-gated
  { value: 'acv_received',          label: CLAIM_STAGE_LABELS.acv_received,             probability: 95 },
  { value: 'job_complete',          label: CLAIM_STAGE_LABELS.job_complete,             probability: 95 },
  { value: 'depreciation_filed',    label: CLAIM_STAGE_LABELS.depreciation_filed,       probability: 82 },
  { value: 'depreciation_received', label: CLAIM_STAGE_LABELS.depreciation_received,    probability: 100 },
  { value: 'supplements_filed',     label: CLAIM_STAGE_LABELS.supplements_filed,        probability: 55 },
  { value: 'fully_collected',       label: CLAIM_STAGE_LABELS.fully_collected,          probability: 100 },
]

function InsuranceCard({ job, onUpdate }: { job: Job; onUpdate: (fields: Partial<Job>) => void }) {
  const isInsurance = job.job_source === 'insurance'
  const [open, setOpen] = useState(isInsurance)

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Job Source</h2>
        <div className="flex gap-2">
          <button
            onClick={() => { onUpdate({ job_source: 'retail', insurance_stage: null }); setOpen(false) }}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
              !isInsurance
                ? 'bg-brand-700 text-white border-brand-700'
                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            Retail
          </button>
          <button
            onClick={() => { onUpdate({ job_source: 'insurance' }); setOpen(true) }}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
              isInsurance
                ? 'bg-amber-500 text-white border-amber-500'
                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
            }`}
          >
            {/* roofing-ok: insurance-gated */}
            Insurance
          </button>
        </div>
      </div>

      {isInsurance && (
        <div className="space-y-4">
          {/* Stage */}
          <div>
            {/* roofing-ok: insurance-gated */}
            <label className="block text-xs font-medium text-gray-700 mb-1">Claim stage</label>
            <select
              value={job.insurance_stage || ''}
              onChange={e => onUpdate({ insurance_stage: e.target.value || null })}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            >
              <option value="">Select stage…</option>
              {INSURANCE_STAGES.map(s => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
            {job.insurance_stage && (
              <p className="text-xs text-gray-600 mt-1">
                Forecast probability: {INSURANCE_STAGES.find(s => s.value === job.insurance_stage)?.probability ?? 0}%
              </p>
            )}
          </div>

          {/* Claim info */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              {/* roofing-ok: insurance-gated */}
              <label className="block text-xs font-medium text-gray-700 mb-1">Claim number</label>
              <input
                type="text"
                defaultValue={job.claim_number || ''}
                onBlur={e => e.target.value !== (job.claim_number || '') && onUpdate({ claim_number: e.target.value || null })}
                placeholder="e.g. CLM-2026-001"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div>
              {/* roofing-ok: insurance-gated */}
              <label className="block text-xs font-medium text-gray-700 mb-1">Insurance company</label>
              <input
                type="text"
                defaultValue={job.insurance_company || ''}
                onBlur={e => e.target.value !== (job.insurance_company || '') && onUpdate({ insurance_company: e.target.value || null })}
                placeholder="e.g. State Farm"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
          </div>

          {/* Payment amounts */}
          <div>
            <p className="text-xs font-medium text-gray-700 mb-2">Payment amounts</p>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs text-gray-600 mb-1">ACV ($)</label>
                <input
                  type="number"
                  defaultValue={job.acv_amount ?? ''}
                  onBlur={e => onUpdate({ acv_amount: e.target.value ? Number(e.target.value) : null })}
                  placeholder="0"
                  className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">Depreciation ($)</label>
                <input
                  type="number"
                  defaultValue={job.depreciation_amount ?? ''}
                  onBlur={e => onUpdate({ depreciation_amount: e.target.value ? Number(e.target.value) : null })}
                  placeholder="0"
                  className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">Supplements ($)</label>
                <input
                  type="number"
                  defaultValue={job.supplement_amount ?? ''}
                  onBlur={e => onUpdate({ supplement_amount: e.target.value ? Number(e.target.value) : null })}
                  placeholder="0"
                  className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
            </div>
            {(job.acv_amount || job.depreciation_amount || job.supplement_amount) && (
              <p className="text-xs text-gray-700 mt-2">
                Total expected: ${(
                  (job.acv_amount || 0) +
                  (job.depreciation_amount || 0) +
                  (job.supplement_amount || 0)
                ).toLocaleString()}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
// ──────────────────────────────────────────────────────────────────────────────


/** Shown under a disabled Cancel Job for everyone but admins and owners. */
const CANCEL_JOB_NOT_ALLOWED = 'Only an admin or owner can cancel a sold job.'

export default function JobDetailClient({
  initialJob,
  paymentMethod,
  materialsCoverageOverrides,
  userRole,
  canViewProfitability,
  canViewReportFinancials = false,
  companyShortName = '',
  canDeleteProductionJob,
  canCancelJob = false,
  canEditJobs = false,
  canViewJobBilling,
  canEditPayrollAttribution,
  canEditFinancialSource,
  isSuperAdmin = false,
  financialSourceProposalOptions,
  changeOrdersSection,
  embedded = false,
  initialTab = null,
  notesSlot,
  billingSlot = null,
  catchUp = null,
  detailsSlot = null,
  orgFeatures: serverOrgFeatures = null,
  quotePlanCount = 0,
  orgProfile: serverOrgProfile = null,
  lotLabel = null,
  lotJob = null,
  agreementForms = [],
  jobTypeLabel,
  tradeList = DEFAULT_ORG_TRADES,
}: JobDetailClientProps) {
  const router = useRouter()
  const [job, setJob] = useState<Job>(initialJob)
  /** Company feature switches (Settings → Features): Insurance off hides the Job Source / claim card. */
  const orgFeatures = useOrgFeatures(serverOrgFeatures)
  // This job's materials step: the company switch AND (for a company that is not roofing) what was sold. A company with a switch on
  // that is not roofing has `needs_materials` set on every job; roofing never does, so its answer is the switch alone, as before.
  const materialsStep = orgFeatures.materialOrdering && job.needs_materials !== false
  const orderViaPurchaseOrder = job.needs_materials !== undefined
  /** The company's words (industry profile; server-resolved by JobView so the first paint is right). */
  const clientProfile = useOrgProfile(serverOrgProfile)
  /** Roofing wording, the same rule and words as the side panel's Quick links (`JobQuickLinks`). */
  const rw = useRoofingWord(serverOrgProfile)
  const resolvedProfile = clientProfile
  const orgTerms = clientProfile.terms
  const roofMaterials = profileHasRoofMaterials(clientProfile)
  // The server's page-load answer, replaced by each Supplier orders load (a crew added or removed on this page changes it).
  const [liveRoofWork, setLiveRoofWork] = useState<boolean | null>(null)
  const roofWork = liveRoofWork ?? job.roof_work ?? false
  const isRoofingProfile = roofingOr(resolvedProfile, true, false)
  /** The job cost ledger summary (`lib/job-cost-ledger.ts`), reported by the Materials card. */
  const [costSummary, setCostSummary] = useState<JobCostSummary | null>(null)
  /** What payroll paid / computes for this job's commission (undefined = loading, null = not priced yet). */
  const [jobCommission, setJobCommission] = useState<JobCommission | null | undefined>(undefined)
  /** Bumped when an owner adds or voids a payment made outside the CRM, so the commission figure is read again. */
  const [commissionVersion, setCommissionVersion] = useState(0)
  useEffect(() => {
    if (!canViewProfitability || !canViewReportFinancials) return
    let cancelled = false
    fetch(`/api/ops/jobs/${initialJob.id}/commission`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setJobCommission(d?.commission ?? null) })
      .catch(() => { if (!cancelled) setJobCommission(null) })
    return () => { cancelled = true }
  }, [initialJob.id, canViewProfitability, canViewReportFinancials, job.sale_amount, commissionVersion])
  /** Bumped when either card changes the ledger so the other card reloads. */
  const [ledgerVersion, setLedgerVersion] = useState(0)
  const bumpLedgerVersion = useCallback(() => setLedgerVersion((v) => v + 1), [])
  const [saving, setSaving] = useState(false)
  const addingNoteRef = useRef(false)
  const noteClientIdRef = useRef<string | null>(null)
  const noteClientTextRef = useRef<string | null>(null)
  /** The job's crews, reported by JobTradesCard — used to warn before completing the job with crews still open. */
  const [jobTrades, setJobTrades] = useState<JobTradeView[]>([])
  const [newNoteText, setNewNoteText] = useState('')
  const [jobNotes, setJobNotes] = useState<JobNote[]>([])
  const [loadingNotes, setLoadingNotes] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState<JobCancellationReason | ''>('')
  const [cancelNotes, setCancelNotes] = useState('')
  const [uncancelling, setUncancelling] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  // The job's unpaid invoices (draft / sent with nothing paid), read when the cancel sheet opens; null = not readable by this person.
  const [cancelOpenInvoices, setCancelOpenInvoices] = useState<string[] | null>(null)
  const [cancelVoidInvoices, setCancelVoidInvoices] = useState(true)
  const [showCompleteModal, setShowCompleteModal] = useState(false)
  const [showCollectModal, setShowCollectModal] = useState(false)
  const [paymentSummary, setPaymentSummary] = useState<JobPaymentSummary | null>(null)
  const [paymentsRefreshKey, setPaymentsRefreshKey] = useState(0)
  const [autoCollecting, setAutoCollecting] = useState(false)
  const initialFinancialSourceProposalId = initialJob.linked_proposal_id || initialJob.accepted_proposal_id || ''
  const initialFinancialSourcePaymentMethod =
    initialJob.project?.payment_method || (initialJob.financing_program_id ? 'finance' : 'cash')
  const [editingFinancialSource, setEditingFinancialSource] = useState(false)
  const [savingFinancialSource, setSavingFinancialSource] = useState(false)
  const [financialSourceDraft, setFinancialSourceDraft] = useState({
    paymentMethod: initialFinancialSourcePaymentMethod,
    proposalId: initialFinancialSourceProposalId,
  })
  const openCostAttachmentShortcutRef = useRef<(() => void) | null>(null)
  const registerOpenCostAttachmentShortcut = useCallback((openPicker: (() => void) | null) => {
    openCostAttachmentShortcutRef.current = openPicker
  }, [])
  const openAddCostShortcutRef = useRef<(() => void) | null>(null)
  const registerOpenAddCostShortcut = useCallback((openForm: (() => void) | null) => {
    openAddCostShortcutRef.current = openForm
  }, [])
  // The job page: the five tabs. Deep link wins, then the next thing that needs doing, then the last tab used.
  // One scroll: every section is on the page. `openTabs` = which are expanded; one that needs somebody opens itself, a tap on a
  // section header opens / closes it, and a shortcut or a #link opens its section.
  const [openTabs, setOpenTabs] = useState<JobTab[]>(isJobTab(initialTab) && initialTab !== 'notes' ? [initialTab] : ['crews'])
  const isOpen = (t: JobTab) => openTabs.includes(t)
  const [notesOpen, setNotesOpen] = useState(initialTab === 'notes')
  const tabChosen = useRef(isJobTab(initialTab))
  /** The one materials answer (supplier orders first, stored status as the fallback). */
  const [tradesLoaded, setTradesLoaded] = useState(false)
  const [materialsState, setMaterialsState] = useState<MaterialsState>(() =>
    deriveMaterialsState({ stored: initialJob.materials_status })
  )
  // A job with no supplier plan shows the recorded status; keep it current when ops mark it ordered.
  useEffect(() => {
    setMaterialsState((prev) => (prev.source === 'recorded' ? deriveMaterialsState({ stored: job.materials_status }) : prev))
  }, [job.materials_status])
  /** Open a section (no scrolling): a #link, which scrolls to its own element. Notes: the panel on the right / the phone sheet. */
  const openSection = useCallback((tab: JobTab) => {
    tabChosen.current = true
    if (tab === 'notes') setNotesOpen(true)
    else setOpenTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]))
  }, [])
  /** Open a section and bring it into view (a shortcut, the NEXT box). */
  const selectJobTab = useCallback((tab: JobTab) => {
    openSection(tab)
    setTimeout(() => (tab === 'notes' ? document.querySelector('[data-testid="job-side-panel"]') : document.getElementById(`job-section-${tab}`))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }, [openSection])
  // Drawings: "Make a change order?" after a new revision opens the Money section and the existing change-order form.
  const [changeOrderOpenSignal, setChangeOrderOpenSignal] = useState(0)
  const openNewChangeOrder = useCallback(() => {
    openSection('money')
    setChangeOrderOpenSignal((n) => n + 1)
  }, [openSection])
  const openFixSpot = useCallback((el: HTMLElement) => {
    const tab = el.closest('[data-job-tab]')?.getAttribute('data-job-tab')
    if (tab) openSection(tab as JobTab)
  }, [openSection])
  const toggleJobTab = useCallback((tab: JobTab) => {
    tabChosen.current = true
    setOpenTabs((prev) => (prev.includes(tab) ? prev.filter((t) => t !== tab) : [...prev, tab]))
  }, [])
  // Where a block sits in the one scroll: its section's base + its own place in it (a section header is the base itself).
  const ord = (n: number, tab: JobTab): React.CSSProperties => ({ order: JOB_SECTION_BASE[tab] + n })
  const jobTabs = useMemo<JobTab[]>(
    () => [
      'crews',
      'materials',
      'money', // the cost ledger, insurance and cost attachments are on it for everyone; money cards self-gate
      ...((!embedded || notesSlot ? ['notes'] : []) as JobTab[]),
      'files',
    ],
    [embedded, notesSlot]
  )
  /** Visibility for a block: shown only on its tab. */
  const onTab = (tab: JobTab): string | undefined => (isOpen(tab) ? undefined : 'hidden')

  // Mention/tagging state
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([])
  const [showMentionDropdown, setShowMentionDropdown] = useState(false)
  const [mentionSearch, setMentionSearch] = useState('')
  const [mentionCursorPos, setMentionCursorPos] = useState(0)
  // Ids picked from the @ dropdown. The server only uses them to tell apart two
  // people with the same name; a pick whose "@Name" was deleted from the draft is ignored.
  const [pickedMentionIds, setPickedMentionIds] = useState<string[]>([])

  useEffect(() => {
    setJob(initialJob)
    if (!editingFinancialSource) {
      setFinancialSourceDraft({
        paymentMethod: initialJob.project?.payment_method || (initialJob.financing_program_id ? 'finance' : 'cash'),
        proposalId: initialJob.linked_proposal_id || initialJob.accepted_proposal_id || '',
      })
    }
  }, [initialJob, editingFinancialSource])

  // Load payment summary for balance check
  useEffect(() => {
    if (!canViewJobBilling) {
      setPaymentSummary(null)
      return
    }

    const loadPayments = async () => {
      try {
        const response = await fetch(`/api/ops/jobs/${job.id}/payments`)
        if (response.ok) {
          const data = await response.json()
          setPaymentSummary(data)
        }
      } catch (error) {
        console.error('Error loading payments:', error)
      }
    }
    loadPayments()
  }, [job.id, canViewJobBilling, paymentsRefreshKey])

  // A deep link (#anchor) opens the tab that holds it (lib/job-tabs.ts JOB_ANCHOR_TABS, else the block containing the
  // element) and scrolls to it. selectJobTab marks the tab as chosen, so the default-tab pick never moves the person off it.
  useEffect(() => {
    const applyHash = () => {
      if (typeof window === 'undefined') return
      const hash = window.location.hash
      if (!hash) return
      const id = hash.slice(1)
      if (!id) return

      const container = document.getElementById(id)?.closest('[data-job-tab]')?.getAttribute('data-job-tab') ?? null
      const tab = jobTabForAnchor(hash, container)
      if (tab) openSection(tab)

      const scroll = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      requestAnimationFrame(scroll)
      setTimeout(scroll, 150)
    }
    applyHash()
    window.addEventListener('hashchange', applyHash)
    return () => window.removeEventListener('hashchange', applyHash)
  }, [openSection])

  const focusCompletionCertificateTools = useCallback(() => {
    selectJobTab('files')
    const scrollToCert = () =>
      document.getElementById('completion-certificate-tools')?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      })
    requestAnimationFrame(scrollToCert)
    setTimeout(scrollToCert, 220)
  }, [])

  // If a completed job is fully paid, auto-transition to "collected"
  // so status and banner stay aligned with payment state.
  useEffect(() => {
    if (!paymentSummary) return
    if (job.status !== 'complete') return
    if (autoCollecting) return

    // Only auto-collect when payments cover the sale amount (lib/job-collection.ts, $0.05 tolerance).
    // A forced close is a deliberate owner action and goes through /force-paid, not here.
    if (!paymentSummary.paid_by_payments) return

    const markCollected = async () => {
      setAutoCollecting(true)
      try {
        const response = await fetch(`/api/ops/jobs/${job.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'collected' }),
        })

        if (response.ok) {
          await reloadJob()
        }
      } catch (error) {
        console.error('Error auto-marking collected:', error)
      } finally {
        setAutoCollecting(false)
      }
    }

    markCollected()
  }, [job.id, job.status, job.sale_amount, paymentSummary, autoCollecting])

  // Load job notes
  useEffect(() => {
    const loadNotes = async () => {
      if (embedded) {
        setLoadingNotes(false)
        return
      }
      setLoadingNotes(true)
      try {
        const response = await fetch(`/api/ops/jobs/${job.id}/notes`)
        if (response.ok) {
          const data = await response.json()
          setJobNotes(data.notes || [])
        }
      } catch (error) {
        console.error('Error loading notes:', error)
      } finally {
        setLoadingNotes(false)
      }
    }
    loadNotes()
  }, [job.id, embedded])

  // Load org users for @mentions
  useEffect(() => {
    const loadOrgUsers = async () => {
      try {
        const response = await fetch('/api/users')
        if (response.ok) {
          const data = await response.json()
          setOrgUsers(data.users || [])
        }
      } catch (error) {
        console.error('Error loading org users:', error)
      }
    }
    loadOrgUsers()
  }, [])

  // Handle note text change with @mention detection
  const handleNoteChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value
    const cursorPos = e.target.selectionStart || 0
    setNewNoteText(value)
    
    // Check if we're in the middle of typing a mention
    const textBeforeCursor = value.substring(0, cursorPos)
    const mentionMatch = textBeforeCursor.match(/@(\w*)$/)
    
    if (mentionMatch) {
      setShowMentionDropdown(true)
      setMentionSearch(mentionMatch[1].toLowerCase())
      setMentionCursorPos(cursorPos)
    } else {
      setShowMentionDropdown(false)
      setMentionSearch('')
    }
  }

  // Insert mention into text
  const insertMention = (user: OrgUser) => {
    const textBeforeCursor = newNoteText.substring(0, mentionCursorPos)
    const textAfterCursor = newNoteText.substring(mentionCursorPos)
    
    // Find where the @ starts
    const atIndex = textBeforeCursor.lastIndexOf('@')
    const beforeAt = textBeforeCursor.substring(0, atIndex)
    
    // Insert the mention
    const newText = `${beforeAt}@${user.full_name} ${textAfterCursor}`
    setNewNoteText(newText)
    setPickedMentionIds((prev) => (prev.includes(user.id) ? prev : [...prev, user.id]))
    setShowMentionDropdown(false)
    setMentionSearch('')
  }

  // Filter users based on search
  const filteredUsers = orgUsers.filter(user => 
    user.full_name.toLowerCase().includes(mentionSearch)
  ).slice(0, 5)

  // Render note text with highlighted mentions (display only — recipients are resolved on the server).
  const renderNoteWithMentions = (text: string) => {
    const mentionRegex = noteMentionHighlightRegex()
    const parts: React.ReactNode[] = []
    let lastIndex = 0
    let match: RegExpExecArray | null

    while ((match = mentionRegex.exec(text)) !== null) {
      const atIndex = match.index + match[1].length
      if (atIndex > lastIndex) {
        parts.push(text.substring(lastIndex, atIndex))
      }
      parts.push(
        <span key={atIndex} className="text-brand-700 font-medium">
          @{match[2]}
        </span>
      )
      lastIndex = atIndex + 1 + match[2].length
    }

    if (lastIndex < text.length) {
      parts.push(text.substring(lastIndex))
    }

    return parts.length > 0 ? parts : text
  }

  const addNote = async () => {
    if (!newNoteText.trim() || addingNoteRef.current) return
    addingNoteRef.current = true
    // One id per note being typed: a double tap or a retry after a lost answer saves it once.
    if (noteClientTextRef.current !== newNoteText.trim()) noteClientIdRef.current = null
    noteClientTextRef.current = newNoteText.trim()
    noteClientIdRef.current ??= typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `n-${Date.now()}-${Math.random().toString(36).slice(2)}`
    setSaving(true)
    try {
      const noteText = newNoteText.trim()
      const response = await fetch(`/api/ops/jobs/${job.id}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          note: noteText,
          // Ids picked from the dropdown; the server resolves who is actually mentioned
          // (exact "@Full Name" in the text) from its own candidate list.
          mentioned_user_ids: pickedMentionIds,
          customer_name: job.customer?.name || null,
          client_id: noteClientIdRef.current,
        }),
      })
      
      if (response.ok) {
        const data = await response.json()
        setJobNotes(prev => [data.note, ...prev.filter((n) => n.id !== data.note.id)])
        setNewNoteText('')
        noteClientIdRef.current = null
        setPickedMentionIds([])
      } else {
        const err = await response.json().catch(() => null)
        toast.error(typeof err?.error === 'string' && err.error ? err.error : 'Failed to add note')
      }
    } catch (error) {
      console.error('Error adding note:', error)
      toast.error('Failed to add note')
    } finally {
      addingNoteRef.current = false
      setSaving(false)
    }
  }

  const reloadJob = async () => {
    try {
      const response = await fetch(`/api/ops/jobs/${job.id}`)
      if (!response.ok) {
        console.error('Failed to reload job')
        return
      }
      
      const { job: data } = await response.json()
      
      if (data) {
        const rawProject = Array.isArray(data.project) ? data.project[0] : data.project
        const rawCustomer = Array.isArray(data.customer) ? data.customer[0] : data.customer
        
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

        const transformedJob = {
          ...data,
          assigned_crew: Array.isArray(data.assigned_crew) ? data.assigned_crew[0] : data.assigned_crew,
          assigned_sub: Array.isArray(data.assigned_sub) ? data.assigned_sub[0] : data.assigned_sub,
          customer: customer,
          salesperson: Array.isArray(data.salesperson) ? data.salesperson[0] : data.salesperson,
          project: rawProject,
          collected_cents: job.collected_cents,
          installation_agreement: job.installation_agreement,
          /** Server job payload does not include opportunity / payroll attribution — preserve from SSR. */
          payroll_attribution: job.payroll_attribution,
          opportunity_id: job.opportunity_id,
          roof_report: job.roof_report,
          sold_scope: job.sold_scope,
          sold_proposal_meta: job.sold_proposal_meta,
          roof_work: job.roof_work,
        }
        setJob(transformedJob)
      }
    } catch (error) {
      console.error('Error reloading job:', error)
    }
  }

  // A crew change can move the job's derived date/status — refresh the header.
  const reloadJobRef = useRef(reloadJob)
  reloadJobRef.current = reloadJob
  const handleTradesChange = useCallback((trades: JobTradeView[], changed: boolean) => {
    setJobTrades(trades)
    setTradesLoaded(true)
    if (changed) {
      void reloadJobRef.current()
      dispatchMaterialOrderUpdated(job.id) // the order lists follow the crews
    }
  }, [job.id])

  /** "Order materials" for a company that is not roofing: open the Materials tab, where "Order what was sold" starts the purchase order. */
  const goToMaterials = () => {
    selectJobTab('materials')
    setTimeout(() => document.getElementById('materials-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100)
  }

  const goToCrews = () => {
    selectJobTab('crews')
    requestAnimationFrame(() =>
      document.getElementById('job-trades')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    )
  }

  const updateStatus = async (newStatus: JobStatus, extraUpdates?: Record<string, any>) => {
    setSaving(true)

    const updates: any = { status: newStatus, ...extraUpdates }
    if (newStatus === 'in_progress' && !job.started_at) {
      updates.started_at = new Date().toISOString()
    } else if (newStatus === 'complete' && !job.completed_at) {
      updates.completed_at = new Date().toISOString()
    }

    try {
      const response = await fetch(`/api/ops/jobs/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      })

      if (!response.ok) {
        let message = 'Failed to update status'
        const error = await response.json().catch(() => null)
        if (error?.error && typeof error.error === 'string') message = error.error
        console.error('Failed to update status:', error)
        toast.error(message)
      }
    } catch (error) {
      console.error('Error updating status:', error)
      toast.error('Failed to update status')
    }

    await reloadJob()
    setSaving(false)
  }

  /** Same sources as PATCH payment check: prefer billing API summary cents, fallback to SSR job sale/collected */
  const contractSaleAmountCents =
    coerceCollectedCents(paymentSummary?.sale_amount_cents) ??
    Math.round((Number(job.sale_amount) || 0) * 100)

  const recordedCollectedCents =
    coerceCollectedCents(paymentSummary?.collected_cents) ??
    coerceCollectedCents(job.collected_cents) ??
    0

  const unpaidContractCents = unpaidContractBalanceCents({
    paymentSummary,
    contractSaleAmountCents,
    recordedCollectedCents,
  })

  /** Business-day string in the org's zone, for "has the crew's last day passed". */
  const todayYmd = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), [])
  const unpaidForTabs = canViewJobBilling && paymentSummary ? unpaidContractCents : null
  const tabAttention = useMemo(
    () => tabsNeedingAttention({ jobStatus: job.status, materialsKey: materialsState.key, trades: jobTrades, todayYmd, balanceOwedCents: unpaidForTabs, materialsStep }).filter((t) => jobTabs.includes(t)),
    [job.status, materialsState.key, jobTrades, todayYmd, unpaidForTabs, jobTabs, materialsStep]
  )
  // The one NEXT box and what each closed section says about itself. Money is named only when this viewer may see money (unpaidForTabs is null otherwise).
  const nextStep = useMemo(
    () => jobNextStep({ jobStatus: job.status, materialsKey: materialsState.key, trades: jobTrades, todayYmd, balanceOwedCents: unpaidForTabs, materialsStep, allowed: jobTabs }),
    [job.status, materialsState.key, jobTrades, todayYmd, unpaidForTabs, materialsStep, jobTabs]
  )
  const sectionSummary = (tab: Exclude<JobTab, 'notes'>): string | null => {
    if (tab === 'crews') {
      const live = jobTrades.filter((t) => t.status !== 'cancelled')
      if (live.length === 0) return 'No crew yet'
      const dates = live.map((t) => t.scheduled_date).filter((d): d is string => !!d).sort()
      const when = dates[0] ? new Date(`${dates[0]}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'not scheduled'
      return `${live.length} ${live.length === 1 ? 'crew' : 'crews'} · ${when}`
    }
    if (tab === 'materials') return materialsStep ? materialsState.label : null
    if (tab === 'money') {
      if (unpaidForTabs === null) return null
      return unpaidForTabs > 0 ? `$${(unpaidForTabs / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} owed` : 'Paid in full'
    }
    return null
  }
  // Until the person opens or closes something (or arrives by a deep link), open what needs somebody, or the one next thing, as the data arrives.
  useEffect(() => {
    // Wait until the crews (and payments, when shown) have arrived, pick once, then never move the person on their own.
    if (tabChosen.current || !tradesLoaded || (canViewJobBilling && !paymentSummary)) return
    tabChosen.current = true
    const first = pickDefaultJobTab({ jobStatus: job.status, materialsKey: materialsState.key, trades: jobTrades, todayYmd, balanceOwedCents: unpaidForTabs, allowed: jobTabs.filter((t) => t !== 'notes'), lastTab: null, materialsStep })
    // Only ADD: Crews is open from first paint (no jump), and a deep link's section stays open.
    setOpenTabs((prev) => Array.from(new Set<JobTab>([...prev, ...tabAttention.filter((t) => t !== 'notes'), first])))
  }, [job.status, materialsState.key, jobTrades, tradesLoaded, canViewJobBilling, paymentSummary, todayYmd, unpaidForTabs, jobTabs, materialsStep, tabAttention])

  const handleCompleteClick = () => {
    // Warn, don't block: crews finish out one at a time, and ops may know a
    // trade is done before its row says so. 'complete' starts payroll, so ask.
    const openTrades = jobTrades.filter((t) => t.status !== 'completed')
    if (
      openTrades.length > 0 &&
      !window.confirm(
        `${openTrades.map((t) => t.label).join(', ')} ${openTrades.length === 1 ? "isn't" : "aren't"} marked done.\n\nMark the whole job complete anyway?`
      )
    ) {
      return
    }
    if (unpaidContractCents > PAID_IN_FULL_TOLERANCE_CENTS) {
      setShowCompleteModal(true)
    } else {
      updateStatus('complete')
    }
  }

  // Completing with money still owed is normal (insurance, final check). It is NOT a
  // paid-in-full override — that is owner-only, on the collect step below.
  const handleCompleteWithBalance = async () => {
    await updateStatus('complete')
    setShowCompleteModal(false)
  }

  const forcedPaidInFull = Boolean(job.allow_close_with_balance && job.close_balance_by)

  const markCollectedDisabled = false
  const markCollectedTitle =
    unpaidContractCents > 0 && !forcedPaidInFull
      ? 'Outstanding balance — only an owner can close it'
      : undefined

  const handleCollectShortConfirm = async (reason?: string) => {
    const trimmed = reason?.trim()
    if (!isSuperAdmin || !trimmed) return
    setSaving(true)
    try {
      const res = await fetch(`/api/ops/jobs/${job.id}/force-paid`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmed, mark_collected: true }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        toast.error(typeof body.error === 'string' ? body.error : 'Could not close this job')
      }
    } finally {
      await reloadJob()
      setSaving(false)
      setShowCollectModal(false)
    }
  }

  const handleCollectedClick = () => {
    if (job.status !== 'complete') return

    if (forcedPaidInFull) {
      void updateStatus('collected')
      return
    }

    /** Skip the modal only when the billing summary says paid in full (same rule the server enforces). */
    const paymentSummarySaysFullyPaid = paymentSummary?.paid_in_full === true

    if (paymentSummarySaysFullyPaid) {
      void updateStatus('collected')
      return
    }

    setShowCollectModal(true)
  }

  /** One tap: materials ordered (or undo). Server records the date and moves Sold → Material Ordering. */
  const setMaterialsOrdered = async (ordered: boolean) => {
    setSaving(true)
    try {
      const response = await fetch(`/api/ops/jobs/${job.id}/materials-ordered`, {
        method: ordered ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: ordered ? JSON.stringify({ source: 'one_tap' }) : undefined,
      })
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        console.error('Failed to save materials ordered:', error)
        toast.error(error?.error || 'Could not save. Try again.')
      }
    } catch (error) {
      console.error('Error saving materials ordered:', error)
      toast.error('Could not save. Try again.')
    }
    await reloadJob()
    setSaving(false)
  }

  const updatePermit = async (action: 'not_needed' | 'applied' | 'approved', permitNumber?: string) => {
    setSaving(true)
    try {
      const response = await fetch(`/api/ops/jobs/${job.id}/permit`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, permit_number: permitNumber }),
      })
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        toast.error(error?.error || 'Could not save. Try again.')
      }
    } catch (error) {
      console.error('Error saving permit:', error)
      toast.error('Could not save. Try again.')
    }
    await reloadJob()
    setSaving(false)
  }

  /** The sold-scope card's "Link a proposal": open the Financials source picker (the one writer of linked_proposal_id). */
  const openFinancialSourcePicker = () => {
    setFinancialSourceDraft({
      paymentMethod: job.project?.payment_method || (job.financing_program_id ? 'finance' : 'cash'),
      proposalId: job.linked_proposal_id || job.accepted_proposal_id || '',
    })
    setEditingFinancialSource(true)
    selectJobTab('money')
  }

  const saveFinancialSource = async () => {
    setSavingFinancialSource(true)

    try {
      const response = await fetch(`/api/ops/jobs/${job.id}/financial-source`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_method: financialSourceDraft.paymentMethod,
          proposal_id: financialSourceDraft.proposalId || null,
        }),
      })

      if (!response.ok) {
        const error = await response.json().catch(() => ({ error: 'Failed to update financial source' }))
        toast.error(error.error || 'Failed to update financial source')
        return
      }

      setEditingFinancialSource(false)
      router.refresh()
    } catch (error) {
      console.error('Error updating financial source:', error)
      toast.error('Failed to update financial source')
    } finally {
      setSavingFinancialSource(false)
    }
  }

  // Delete is admin-only AND needs the job paused first — two deliberate steps for a
  // permanent action. The API enforces the same rule.
  const canDeletePausedJob = canDeleteProductionJob && job.status === 'on_hold'

  const deleteJob = async () => {
    if (!(await confirmDialog({ title: `Permanently delete job ${job.job_number}? This cannot be undone.\n\nIf the deal fell through, use Cancel Job instead — it keeps the record.`, destructive: true }))) {
      return
    }

    setDeleting(true)
    try {
      const response = await fetch(`/api/ops/jobs/${job.id}`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        const error = await response.json()
        toast.error(error.error || 'Failed to delete job')
        setDeleting(false)
        return
      }

      router.push('/ops')
    } catch (error) {
      console.error('Error deleting job:', error)
      toast.error('Failed to delete job')
      setDeleting(false)
    }
  }

  const isCancelled = job.status === 'cancelled'
  // Mirrors the guards in cancel_production_job; the server is the authority. Who may cancel is `canCancelJob` (admin / owner).
  const cancellableStatus =
    !isCancelled && job.status !== 'complete' && job.status !== 'collected' && !job.payroll_sent_at

  const cancelNotesRequired = cancelReason === 'other'
  const canSubmitCancel = isJobCancellationReason(cancelReason) && (!cancelNotesRequired || cancelNotes.trim().length > 0)

  // Cancelling asks whether to void the job's unpaid invoices too (audit M6): read them when the sheet opens.
  useEffect(() => {
    if (!cancelDialogOpen) return
    let stale = false
    setCancelOpenInvoices(null)
    setCancelVoidInvoices(true)
    fetch(`/api/ops/jobs/${job.id}/invoices`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { invoices?: Array<{ invoice_number: string; status: string }> } | null) => {
        if (stale || !d?.invoices) return
        setCancelOpenInvoices(d.invoices.filter((i) => i.status === 'draft' || i.status === 'sent' || i.status === 'partially_paid').map((i) => i.invoice_number))
      })
      .catch(() => {})
    return () => { stale = true }
  }, [cancelDialogOpen, job.id])

  const cancelJob = async () => {
    if (!canSubmitCancel) return
    setCancelling(true)
    try {
      const voidInvoices = (cancelOpenInvoices?.length ?? 0) > 0 && cancelVoidInvoices
      const response = await fetch(`/api/ops/jobs/${job.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason, notes: cancelNotes.trim() || null, void_invoices: voidInvoices }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        toast.error(typeof data?.error === 'string' ? data.error : 'Failed to cancel job')
        return
      }
      setCancelDialogOpen(false)
      setCancelReason('')
      setCancelNotes('')
      if (data?.calendarWarning) {
        toast.error(`Job cancelled, but the crew's calendar invite may still be there: ${data.calendarWarning}`)
      }
      if (data?.invoiceVoidFailed) toast.error('Job cancelled, but its invoices could not be voided. Void them from the invoice list.')
      else if (Array.isArray(data?.invoicesKept) && data.invoicesKept.length > 0) toast.error(`Job cancelled. Still open (money on it or a payment in progress): ${data.invoicesKept.join(', ')}`)
      await reloadJob()
    } catch (error) {
      console.error('Error cancelling job:', error)
      toast.error('Failed to cancel job')
    } finally {
      setCancelling(false)
    }
  }

  // Admin/owner only — the same gate as deleting a job; the API enforces it.
  const soldByQuote = job.installation_agreement?.agreement_name === APPROVED_QUOTE_NAME
  const uncancelJob = async () => {
    if (!(await confirmDialog({ title: `Undo the cancellation of ${job.job_number}? The ${soldByQuote ? 'approved quote' : 'signed agreement'} will count as a sale again.`, destructive: true }))) return
    setUncancelling(true)
    try {
      const response = await fetch(`/api/ops/jobs/${job.id}/cancel`, { method: 'DELETE' })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        toast.error(typeof data?.error === 'string' ? data.error : 'Failed to undo cancellation')
        return
      }
      await reloadJob()
    } catch (error) {
      console.error('Error undoing cancellation:', error)
      toast.error('Failed to undo cancellation')
    } finally {
      setUncancelling(false)
    }
  }

  const status = jobStatusConfig(job.status)
  const taskTarget = { jobId: job.id, ...(job.customer?.id ? { customerId: job.customer.id } : {}) }
  // Every job cost comes from the one ledger (job_cost_lines) — Materials "+ Add a cost" and
  // Photos & files "+ Add a cost" write the same list. The old production_jobs.labor_cost /
  // material_cost columns are no longer read anywhere (Known Redundancy #11, closed 2026-10-21).
  const canViewFinancialTab = canViewProfitability || canViewJobBilling
  const saleAmount = job.sale_amount || 0
  const laborCost = costSummary?.labor ?? 0
  const materialCost = costSummary?.materials ?? 0
  const otherCost = costSummary?.other ?? 0
  const dealerFeeCost = job.dealer_fee_amount || 0
  const toCents = (value: number) => Math.round(value * 100)
  const formatCents = (valueInCents: number) =>
    `$${(valueInCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  const saleAmountCents = toCents(saleAmount)
  const laborCostCents = toCents(laborCost)
  const materialCostCents = toCents(materialCost)
  const otherCostCents = toCents(otherCost)
  const dealerFeeCents = toCents(dealerFeeCost)
  const directCostCents = toCents(jobDirectCost(costSummary, dealerFeeCost))
  const netToArxCents = toCents(netCommissionableFromJob(saleAmount, dealerFeeCost))
  const commissionCents = jobCommission?.cents ?? null
  const profit = jobProfitCents({ saleCents: saleAmountCents, directCostCents, commissionCents })
  const profitCents = profit?.profitCents ?? 0
  const profitPercent = profit?.percent != null ? profit.percent.toFixed(1) : '0.0'
  const loanInfoParts = [
    job.financing_lender_name?.trim() || null,
    job.financing_term_months ? `${job.financing_term_months} mo` : null,
    job.financing_rate != null ? `${job.financing_rate}% APR` : null,
  ].filter(Boolean)
  const loanInfoLabel = loanInfoParts.length > 0 ? loanInfoParts.join(' • ') : null
  const selectedFinancialSourceProposal =
    financialSourceProposalOptions.find((proposal) => proposal.id === financialSourceDraft.proposalId) || null
  const selectedFinancialSourceLoanInfo = [
    selectedFinancialSourceProposal?.financing_lender_name?.trim() || null,
    selectedFinancialSourceProposal?.financing_term_months
      ? `${selectedFinancialSourceProposal.financing_term_months} mo`
      : null,
    selectedFinancialSourceProposal?.financing_rate != null
      ? `${selectedFinancialSourceProposal.financing_rate}% APR`
      : null,
  ].filter(Boolean).join(' • ')
  const selectedFinancialSourceDealerFee =
    selectedFinancialSourceProposal
      ? (() => {
          const explicitAmount = Math.round(Number(selectedFinancialSourceProposal.dealer_fee_amount || 0) * 100) / 100
          if (explicitAmount > 0) return explicitAmount
          if (
            selectedFinancialSourceProposal.subtotal != null &&
            selectedFinancialSourceProposal.dealer_fee_percent != null &&
            Number(selectedFinancialSourceProposal.dealer_fee_percent) > 0
          ) {
            return computeFinancedContractTotal(
              Number(selectedFinancialSourceProposal.subtotal) || 0,
              selectedFinancialSourceProposal.dealer_fee_percent
            ).dealerFeeAmount
          }
          return null
        })()
      : null
  const financialSourceSaveDisabled =
    savingFinancialSource || (financialSourceDraft.paymentMethod === 'finance' && !financialSourceDraft.proposalId)

  const handleAttachReceiptInvoiceShortcut = () => {
    // Cost attachments live on the Money tab.
    selectJobTab('money')
    setTimeout(() => {
      openCostAttachmentShortcutRef.current?.()
      document.getElementById('job-files-workspace-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  }

  const handleAddCostShortcut = () => {
    selectJobTab('money')
    setTimeout(() => {
      openAddCostShortcutRef.current?.()
      document.getElementById('job-costs-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  }

  const jobMaterialsCard = (
    <JobMaterialsCard
      jobId={job.id}
      userRole={userRole}
      title="Job costs & materials"
      materialsOrderedAt={job.materials_ordered_at}
      materialsEta={job.materials_eta}
      materialsNotes={job.materials_notes}
      onLedgerChange={setCostSummary}
      ledgerVersion={ledgerVersion}
      onLedgerMutated={bumpLedgerVersion}
      onAttachReceiptInvoice={handleAttachReceiptInvoiceShortcut}
      registerOpenAddJobCost={registerOpenAddCostShortcut}
    />
  )

  const legacyNotes = (
            <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-4">Internal Notes</h2>
              
              {/* Add new note */}
              <div className="mb-4 relative">
                <AINoteSummary jobId={job.id} noteCount={jobNotes.length} />
                <textarea
                  value={newNoteText}
                  onChange={handleNoteChange}
                  rows={3}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg mb-2 text-gray-900 text-base"
                  placeholder="Add a note… Tip: type @ to mention a teammate."
                />
                
                {/* @mention dropdown */}
                {showMentionDropdown && filteredUsers.length > 0 && (
                  <div className="absolute z-10 bg-white border border-gray-200 rounded-lg shadow-lg mt-1 w-full sm:w-64 max-h-48 overflow-y-auto">
                    {filteredUsers.map(user => (
                      <button
                        key={user.id}
                        onClick={() => insertMention(user)}
                        className="w-full text-left px-3 py-3 sm:py-2 hover:bg-gray-100 text-gray-900 text-sm min-h-[44px]"
                      >
                        {user.full_name}
                      </button>
                    ))}
                  </div>
                )}
                
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                  <button
                    onClick={addNote}
                    disabled={saving || !newNoteText.trim()}
                    className="min-h-[44px] px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 text-sm disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed"
                  >
                    {saving ? 'Adding...' : 'Add Note'}
                  </button>
                </div>
              </div>

              {/* Notes list */}
              <div className="border-t pt-4">
                {loadingNotes ? (
                  <p className="text-gray-700 text-sm">Loading notes...</p>
                ) : jobNotes.length === 0 ? (
                  <p className="text-gray-700 text-sm">No notes yet</p>
                ) : (
                  <div className="space-y-4">
                    {jobNotes.map((note) => (
                      <div key={note.id} className="border-b pb-3 last:border-b-0 last:pb-0">
                        <p className="text-sm sm:text-base text-gray-900 whitespace-pre-wrap break-words">{renderNoteWithMentions(note.note)}</p>
                        <p className="text-xs text-gray-700 mt-1">
                          {note.user?.full_name || 'Unknown'} • {new Date(note.created_at).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true,
                          })}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
  )

  return (
    <div className="min-h-screen bg-gray-50 max-sm:[&_button]:min-h-[44px] max-sm:[&_select]:min-h-[44px] max-sm:[&_select]:text-base max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=file])]:min-h-[44px] max-sm:[&_input]:text-base max-sm:[&_textarea]:text-base">
      {!embedded && <Nav />}

      {/* Full-bleed, outside the container, so the stripe really does run all the way across. */}
      {/* Roofing keeps the stripe (incl. "not set"); other industries and lots show it only when a method is really known. */}
      {(isRoofingProfile && !lotJob) || normalizeJobPaymentMethod(paymentMethod) ? <JobPaymentMethodBanner paymentMethod={paymentMethod} /> : null}

      <div className="max-w-6xl mx-auto px-3 sm:px-4 py-4 sm:py-6">
        {/* Catch-up on and nobody owns the job: red banner above everything, both bodies (owner picker inside). */}
        {catchUp && <JobOwnerBanner catchUp={catchUp} canSetOwner={canEditJobs} />}
        {!embedded && (
          <div className="mb-4 sm:mb-6">
            <BackLink href="/ops" label={orgTerms.productionBoard} />
          </div>
        )}

        {/* IDENTITY BLOCK — job #, status, customer, address, badges, pipeline, primary action.
            Above every banner: who/where and what state the job is in are needed on every visit;
            the banners below are only needed occasionally. */}
        <div className="mb-4 sm:mb-6 bg-white rounded-xl shadow-sm border p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className="text-sm font-mono text-gray-900">{job.job_number}</span>
                <span className={`px-3 py-1 text-sm font-medium rounded-full ${status.pillClass} ${status.color}`}>
                  {status.label}
                </span>
                {job.priority !== 'normal' && (
                  <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                    job.priority === 'urgent' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'
                  }`}>
                    {job.priority}
                  </span>
                )}
                {canViewJobBilling && paymentSummary && (() => {
                  const saleCents = Math.round((job.sale_amount || 0) * 100)
                  if (saleCents <= 0) return null
                  const collected = paymentSummary.collected_cents
                  const full = collected >= saleCents
                  const partial = collected > 0 && !full
                  const label = full ? 'Paid in full' : partial ? 'Partially paid' : 'Unpaid'
                  const cls = full
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : partial
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-gray-50 text-gray-700 border-gray-200'
                  return (
                    <span
                      className={`px-2.5 py-1 text-xs font-medium rounded-full border ${cls}`}
                      title={
                        full
                          ? 'Recorded payments cover the contract amount'
                          : `Collected ${paymentSummary.collected_dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} of ${(job.sale_amount || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`
                      }
                    >
                      {label}
                    </span>
                  )
                })()}
              </div>
              {lotLabel ? <p className="text-base font-bold text-gray-900 break-words" data-testid="lot-label">{lotLabel}</p> : null}
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 break-words">
                {job.customer?.name || 'Customer'}
              </h1>
              {job.address_text ? (
                <a
                  href={`https://maps.google.com/?q=${encodeURIComponent(job.address_text)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 text-sm sm:text-base text-brand-700 hover:text-brand-900 break-words inline-flex items-start gap-1.5 min-h-[44px] sm:min-h-0 items-center"
                >
                  <span className="break-words">{job.address_text}</span>
                  <svg className="w-4 h-4 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                  </svg>
                </a>
              ) : (
                <p className="text-gray-700 mt-1 text-sm">No address</p>
              )}

              {/* Phone: + Task sits up here, on the first screen. Desktop has it in the action row beside History. */}
              {(orgFeatures.roofMeasure || orgFeatures.reminders) && (
              <div className={orgFeatures.roofMeasure ? 'mt-3 flex flex-wrap gap-2' : 'mt-3 flex flex-wrap gap-2 lg:hidden'}>
                {/* One of the two spots is mounted at a time, so the task list is read once. */}
                {orgFeatures.reminders && <DesktopOnly below><RemindButton target={taskTarget} /></DesktopOnly>}
                {orgFeatures.roofMeasure && (
                <Link
                  href={`/ops/jobs/${job.id}/measure`}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
                >
                  Exterior Measure
                </Link>
                )}
              </div>
              )}

              {lotJob ? <LotJobCard jobId={job.id} info={lotJob} canEdit={canEditJobs} /> : null}
              {agreementForms.map((v) => <div key={v.quoteId} className="mt-3"><AgreementFormLine view={v} showQuote={agreementForms.length > 1} /></div>)}

              {isCancelled && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2">
                  <p className="text-sm font-semibold text-rose-900">
                    Cancelled{job.cancelled_at ? ` ${new Date(job.cancelled_at).toLocaleDateString()}` : ''}
                  </p>
                  <p className="text-sm text-[#2c2c2a] mt-0.5 break-words">
                    {jobCancellationReasonLabel(job.cancellation_reason)}
                    {job.cancellation_notes ? ` — ${job.cancellation_notes}` : ''}
                  </p>
                  {canCancelJob && (
                    <button
                      type="button"
                      onClick={() => void uncancelJob()}
                      disabled={uncancelling}
                      className="mt-2 min-h-[44px] px-3 py-2 text-sm font-medium border border-rose-300 rounded-lg text-rose-900 bg-white hover:bg-rose-100 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                    >
                      {uncancelling ? 'Undoing…' : 'Undo cancellation'}
                    </button>
                  )}
                </div>
              )}

              {/** Pipeline — milestones; vertical on small screens, horizontal on lg+. Meaningless on a cancelled job. */}
              {(() => {
                if (isCancelled) return null
                // A lot job: Not started → Scheduled → In progress → Done → Invoiced → Paid, THIS job's own stage (lib/lot-stage.ts; the lot-wide line goes under it; the development agreement covers the quote and signature; no deposit).
                const pipe: { stages: readonly string[]; index: number; nowLabel?: string } | null = lotJob && lotJob.stage == null ? null : lotJob && lotJob.stageIndex != null && lotJob.stage ? { stages: LOT_STAGE_STEPS.map((s) => LOT_STAGE_LABELS[s]), index: lotJob.stageIndex, nowLabel: LOT_STAGE_LABELS[lotJob.stage] } : pipelineFor(job, { roofing: isRoofingProfile })
                if (!pipe) return null // the stage could not be read: the lot card still shows
                const stages: readonly string[] = pipe.stages
                const pipelineCurrentIdx = pipe.index
                const currentLabel = pipe.nowLabel ?? stages[pipelineCurrentIdx] ?? '—'
                return (
                  <>
                    <div className="mt-3 pt-3 border-t border-gray-100 lg:hidden">
                      <div className="flex items-baseline justify-between gap-2 mb-3">
                        <span className="text-xs font-semibold uppercase tracking-wide text-gray-700">
                          Job progress
                        </span>
                        <span className="text-sm font-semibold text-brand-800 tabular-nums shrink-0">
                          Now: {currentLabel}
                        </span>
                      </div>
                      <ol className="space-y-0" aria-label="Job pipeline steps">
                        {stages.map((label, i) => {
                          const isDone = i < pipelineCurrentIdx
                          const isCurrent = i === pipelineCurrentIdx
                          const isLast = i === stages.length - 1
                          return (
                            <li key={label} className="flex gap-3">
                              <div className="flex flex-col items-center w-7 flex-shrink-0 pt-0.5">
                                <span
                                  className={`rounded-full w-3 h-3 border-2 shrink-0 ${
                                    isDone
                                      ? 'bg-emerald-500 border-emerald-500'
                                      : isCurrent
                                        ? 'bg-brand-700 border-brand-700 shadow-[0_0_0_3px_rgba(79,70,229,0.25)]'
                                        : 'bg-white border-gray-300'
                                  }`}
                                  aria-hidden
                                />
                                {!isLast && (
                                  <span
                                    className={`w-0.5 flex-1 min-h-[14px] my-0.5 rounded-full ${
                                      pipelineCurrentIdx > i ? 'bg-emerald-400' : 'bg-gray-200'
                                    }`}
                                    aria-hidden
                                  />
                                )}
                              </div>
                              <div className={`pb-2.5 min-w-0 ${isLast ? 'pb-0' : ''}`}>
                                <span
                                  className={`text-sm leading-snug ${
                                    isCurrent
                                      ? 'font-semibold text-gray-900'
                                      : isDone
                                        ? 'text-gray-800'
                                        : 'text-gray-600'
                                  }`}
                                >
                                  {label}
                                </span>
                              </div>
                            </li>
                          )
                        })}
                      </ol>
                    </div>

                    <div className="mt-3 pt-3 border-t border-gray-100 overflow-x-auto pb-0.5 hidden lg:block">
                      <div className="flex items-center min-w-[520px]">
                        {stages.map((label, i) => (
                          <div key={label} className="flex items-center flex-1 min-w-0">
                            {i > 0 && (
                              <div
                                className={`h-1 flex-1 rounded-full mx-1 min-w-[8px] ${
                                  pipelineCurrentIdx >= i ? 'bg-emerald-400' : 'bg-gray-200'
                                }`}
                              />
                            )}
                            <div className="flex flex-col items-center shrink-0 flex-1 min-w-[4.5rem]">
                              <span
                                className={`text-[10px] uppercase tracking-wide text-center leading-tight px-0.5 ${
                                  i === pipelineCurrentIdx
                                    ? 'text-brand-900 font-semibold'
                                    : i < pipelineCurrentIdx
                                      ? 'text-gray-600'
                                      : 'text-gray-600'
                                }`}
                              >
                                {label}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    {lotJob?.lotLine ? <p className="mt-2 text-sm font-semibold text-gray-900" data-testid="lot-stage-line">{lotJob.lotLine}</p> : null}
                  </>
                )
              })()}
            </div>
            {jobTypeLabel === null ? null : (
              <div className="flex flex-wrap gap-1.5 self-start">
                {String(jobTypeLabel ?? job.job_type ?? '').split(' · ').filter(Boolean).map((label) => (
                  <TradeChip key={label} slug={tradeList.find((t) => t.label === label)?.slug ?? job.job_type} list={tradeList} data-testid="job-trade-chip" className="whitespace-nowrap">{label}</TradeChip>
                ))}
              </div>
            )}
          </div>

          {/* Desktop: one primary CTA + outlined secondaries + More (pause/delete) */}
          <div className="hidden lg:flex flex-wrap items-center gap-2 pt-4 border-t" data-fix="crews_done_job_open paid_not_marked_collected">
            {(() => {
              const { primary: primaryId, secondary: secondaryIds } = getWorkflowPrimaryAndSecondaryIds(job, materialsStep)
              const wfOpts = {
                saving,
                goToCrews,
                updateStatus,
                markMaterialsOrdered: () => setMaterialsOrdered(true),
                goToMaterials: orderViaPurchaseOrder ? goToMaterials : undefined,
                handleCompleteClick,
                handleCollectedClick,
                markCollectedDisabled,
                markCollectedTitle,
              }
              const overflowAllowed =
                (job.status !== 'on_hold' && job.status !== 'complete' && job.status !== 'collected' && !isCancelled) ||
                cancellableStatus ||
                canDeletePausedJob
              return (
                <>
                  {!isCancelled && renderWorkflowButton(job, primaryId, true, wfOpts)}
                  {!isCancelled && secondaryIds.map((id) => renderWorkflowButton(job, id, false, wfOpts))}
                  <div className="flex-1 min-w-[8px]" aria-hidden />
                  {orgFeatures.reminders && <DesktopOnly><RemindButton target={taskTarget} /></DesktopOnly>}
                  <JobHistoryButton jobId={job.id} />
                  {overflowAllowed && (
                    <details className="relative">
                      <summary className="list-none cursor-pointer min-h-[44px] px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 inline-flex items-center gap-1 select-none [&::-webkit-details-marker]:hidden">
                        More
                        <span className="text-gray-600">▾</span>
                      </summary>
                      <div className="absolute right-0 top-full mt-1 w-52 rounded-lg border border-gray-200 bg-white shadow-lg z-20 py-1">
                        {job.status !== 'on_hold' && job.status !== 'complete' && job.status !== 'collected' && !isCancelled && (
                          <button
                            type="button"
                            onClick={() => updateStatus('on_hold')}
                            disabled={saving}
                            className="w-full text-left px-3 py-2.5 text-sm text-orange-700 hover:bg-orange-50 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed disabled:hover:bg-gray-200"
                          >
                            Pause Job
                          </button>
                        )}
                        {cancellableStatus && (
                          <button
                            type="button"
                            onClick={() => setCancelDialogOpen(true)}
                            disabled={saving || !canCancelJob}
                            className="w-full text-left px-3 py-2.5 text-sm text-rose-700 hover:bg-rose-50 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed disabled:hover:bg-gray-200"
                          >
                            Cancel Job
                            {!canCancelJob && <span className="block text-xs text-[#2c2c2a]">{CANCEL_JOB_NOT_ALLOWED}</span>}
                          </button>
                        )}
                        {canDeletePausedJob && (
                          <button
                            type="button"
                            onClick={() => {
                              void deleteJob()
                            }}
                            disabled={deleting}
                            className="w-full text-left px-3 py-2.5 text-sm text-red-600 hover:bg-red-50 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed disabled:hover:bg-gray-200"
                          >
                            {deleting ? 'Deleting…' : 'Delete Job'}
                          </button>
                        )}
                      </div>
                    </details>
                  )}
                </>
              )
            })()}
          </div>
        </div>

        <FixSpotlight jobId={job.id} open={openFixSpot} />

        {/* Mobile Quick Actions — same workflow priority as desktop; kept above every banner too. */}
        <div className="lg:hidden mb-4 bg-white rounded-xl shadow-sm border p-4" data-fix="crews_done_job_open paid_not_marked_collected">
          <div className="flex flex-col gap-2">
            {(() => {
              const { primary: primaryId, secondary: secondaryIds } = getWorkflowPrimaryAndSecondaryIds(job, materialsStep)
              const wfOpts = {
                saving,
                goToCrews,
                updateStatus,
                markMaterialsOrdered: () => setMaterialsOrdered(true),
                goToMaterials: orderViaPurchaseOrder ? goToMaterials : undefined,
                handleCompleteClick,
                handleCollectedClick,
                markCollectedDisabled,
                markCollectedTitle,
              }
              const overflowAllowed =
                (job.status !== 'on_hold' && job.status !== 'complete' && job.status !== 'collected' && !isCancelled) ||
                cancellableStatus ||
                canDeletePausedJob
              return (
                <>
                  {!isCancelled && (
                    <div className="w-full [&>button]:w-full">{renderWorkflowButton(job, primaryId, true, wfOpts)}</div>
                  )}
                  {!isCancelled && secondaryIds.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 [&>button]:w-full">{secondaryIds.map((id) => renderWorkflowButton(job, id, false, wfOpts))}</div>
                  )}
                  <JobHistoryButton jobId={job.id} className="min-h-[44px] w-full" />
                  {overflowAllowed && (
                    <details className="relative">
                      <summary className="list-none cursor-pointer min-h-[44px] w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 text-center select-none [&::-webkit-details-marker]:hidden">
                        More actions ▾
                      </summary>
                      <div className="mt-1 rounded-lg border border-gray-200 bg-gray-50 py-1">
                        {job.status !== 'on_hold' && job.status !== 'complete' && job.status !== 'collected' && !isCancelled && (
                          <button
                            type="button"
                            onClick={() => updateStatus('on_hold')}
                            disabled={saving}
                            className="w-full text-left px-3 py-2.5 text-sm text-orange-700 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                          >
                            Pause Job
                          </button>
                        )}
                        {cancellableStatus && (
                          <button
                            type="button"
                            onClick={() => setCancelDialogOpen(true)}
                            disabled={saving || !canCancelJob}
                            className="w-full text-left px-3 py-2.5 text-sm text-rose-700 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                          >
                            Cancel Job
                            {!canCancelJob && <span className="block text-xs text-[#2c2c2a]">{CANCEL_JOB_NOT_ALLOWED}</span>}
                          </button>
                        )}
                        {canDeletePausedJob && (
                          <button
                            type="button"
                            onClick={() => void deleteJob()}
                            disabled={deleting}
                            className="w-full text-left px-3 py-2.5 text-sm text-red-600 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                          >
                            {deleting ? 'Deleting…' : 'Delete Job'}
                          </button>
                        )}
                      </div>
                    </details>
                  )}
                </>
              )
            })()}
          </div>

          {/* Mobile Assignment & Materials Summary */}
          <div className="mt-3 pt-3 border-t grid grid-cols-2 gap-3 text-sm">
            <div>
              <span className="text-gray-700 text-xs block">Crews</span>
              <span className="font-medium text-gray-900 truncate block">
                {jobTrades.length === 0
                  ? job.assigned_sub?.company_name || 'Not assigned'
                  : `${jobTrades.filter((t) => t.scheduled_date).length}/${jobTrades.length} scheduled`}
              </span>
            </div>
            {materialsStep && (
            <div>
              <span className="text-gray-700 text-xs block">Materials</span>
              <span className={`font-medium ${materialsState.color}`}>
                {materialsState.label}
                {materialsState.detail ? ` (${materialsState.detail})` : ''}
              </span>
            </div>
            )}
          </div>
        </div>

        {cancelDialogOpen && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50"
            onClick={() => !cancelling && setCancelDialogOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="cancel-job-title"
              className="bg-white rounded-xl shadow-xl max-w-md w-full p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 id="cancel-job-title" className="text-lg font-semibold text-[#2c2c2a]">
                Cancel job {job.job_number}?
              </h2>
              <p className="mt-1 text-sm text-[#2c2c2a]">
                The job comes off the board and the install schedule, and the {soldByQuote ? 'approved quote' : 'signed agreement'} is voided so it no
                longer counts as a sale. A new {soldByQuote ? 'approved quote' : 'signed agreement'} brings it back.
              </p>
              {quotePlanCount > 0 && (
                <p className="mt-2 text-sm font-medium text-[#2c2c2a]">
                  This sale started {quotePlanCount === 1 ? 'a recurring service plan' : `${quotePlanCount} recurring service plans`}. Cancelling the job does not end {quotePlanCount === 1 ? 'it' : 'them'}. End {quotePlanCount === 1 ? 'it' : 'them'} on the customer’s plan page if the customer is also stopping the recurring service.
                </p>
              )}
              <fieldset className="mt-4">
                <legend className="text-sm font-medium text-[#2c2c2a]">Reason (required)</legend>
                <div className="mt-2 flex flex-col gap-1">
                  {(Object.entries(JOB_CANCELLATION_REASONS) as [JobCancellationReason, string][]).map(([code, label]) => (
                    <label
                      key={code}
                      className="flex items-center gap-3 min-h-[44px] px-3 rounded-lg border border-gray-200 text-sm text-[#2c2c2a] cursor-pointer has-[:checked]:border-rose-400 has-[:checked]:bg-rose-50"
                    >
                      <input
                        type="radio"
                        name="cancel-job-reason"
                        value={code}
                        checked={cancelReason === code}
                        onChange={() => setCancelReason(code)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {cancelOpenInvoices && cancelOpenInvoices.length > 0 && (
                <label className="mt-4 flex items-start gap-3 rounded-ui border border-gray-200 p-3 text-sm text-[#2c2c2a]">
                  <Checkbox checked={cancelVoidInvoices} onChange={(e) => setCancelVoidInvoices(e.target.checked)} />
                  <span>
                    Also void {cancelOpenInvoices.length === 1 ? 'its open invoice' : `its ${cancelOpenInvoices.length} open invoices`} ({cancelOpenInvoices.join(', ')}) so the customer gets no reminders. Any with money on it stays open.
                  </span>
                </label>
              )}
              <label htmlFor="cancel-job-notes" className="block mt-4 text-sm font-medium text-[#2c2c2a]">
                Notes{cancelNotesRequired ? ' (required)' : ' (optional)'}
              </label>
              <textarea
                id="cancel-job-notes"
                value={cancelNotes}
                onChange={(e) => setCancelNotes(e.target.value)}
                maxLength={500}
                rows={3}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-[#2c2c2a]"
                placeholder="e.g. Approved, then failed on DTI"
              />
              <div className="mt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCancelDialogOpen(false)}
                  disabled={cancelling}
                  className="min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg text-sm text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                >
                  Keep job
                </button>
                <button
                  type="button"
                  onClick={() => void cancelJob()}
                  disabled={cancelling || !canSubmitCancel}
                  className="min-h-[44px] px-4 py-2 bg-rose-700 text-white rounded-lg text-sm font-medium hover:bg-rose-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {cancelling ? 'Cancelling…' : 'Cancel job'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* The catch-up box sits at the top, above the customer row. */}
        {catchUp && <JobCatchUpBox catchUp={catchUp} canSetOwner={canEditJobs} />}

        {/* The company's own job fields (absent for a company without any). */}
        {detailsSlot ? <div className="mb-4 sm:mb-6">{detailsSlot}</div> : null}

        {/* The job's category (defaults to its customer's). */}
        <JobCategory jobId={job.id} />

        <JobCustomerRow jobId={job.id} dealId={job.opportunity_id ?? null} customer={job.customer ?? null} />


        {job.payroll_settled_externally_at ? (
          <SettledExternallyCard jobId={job.id} settledAt={job.payroll_settled_externally_at} reason={job.settled_externally_reason ?? null} canUnsettle={isSuperAdmin} canManagePayments={isSuperAdmin} onPaymentsChanged={() => setCommissionVersion((v) => v + 1)} />
        ) : null}
        <JobReadyToPayBanner
          status={job.status}
          paymentSummary={paymentSummary}
          saleAmount={job.sale_amount}
          canViewBilling={canViewJobBilling}
          onMarkCollected={handleCollectedClick}
          onMarkJobComplete={handleCompleteClick}
        />


        <JobProgressNext status={job.status} materialsStep={materialsStep} next={nextStep} onNext={selectJobTab} onNotes={embedded ? undefined : () => { if (notesOpen) setNotesOpen(false); else selectJobTab('notes') }} />

        {/* The tab body, with the Notes panel on the right on desktop. Blocks are ordered with `order` inside the flex column. */}
        <div className="lg:flex lg:items-start lg:gap-6">
          <div className="flex min-w-0 flex-1 flex-col gap-4">
                    {(['crews', 'materials', 'money', 'files'] as const).filter((t) => jobTabs.includes(t)).map((t) => (
            <JobSectionHeader key={t} tab={t} open={isOpen(t)} summary={sectionSummary(t)} needsAttention={tabAttention.includes(t)} onToggle={toggleJobTab} />
          ))}
          <div data-job-tab="crews" className={onTab('crews')} style={ord(1, 'crews')}>
            <JobRunSheetRow jobId={job.id} canEdit={canEditJobs} />
          </div>
          {canShowCompletionCertificateBoardLink(job.status) && (
            <div data-job-tab="crews" style={ord(4, 'crews')} className={`${isOpen('crews') ? '' : 'hidden'} flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3 shadow-sm`}>
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-semibold text-[#2c2c2a]">Finish up</p>
                <p className="text-xs text-[#2c2c2a]">Certificate of completion: make the PDF, email it to the customer.</p>
              </div>
              <button
                type="button"
                onClick={focusCompletionCertificateTools}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50"
              >
                Certificate tools
              </button>
            </div>
          )}
          <div className="contents">
            {/* MATERIALS TAB — what was sold */}
            <div data-job-tab="materials" className={onTab('materials')} style={ord(3, 'materials')}>
              <OperationsSnapshotCard
                project={job.project}
                headerAction={
                  job.project_id ? (
                    <Link
                      href={`/projects/${job.project_id}`}
                      className="inline-flex min-h-[44px] items-center text-sm font-medium text-brand-800 hover:text-brand-900 shrink-0"
                    >
                      View project →
                    </Link>
                  ) : undefined
                }
              />


              {/* Sold Scope + Job Packet - What was sold (from accepted proposal) */}
              <SoldScopeCard
                scope={job.sold_scope ?? null}
                proposalMeta={job.sold_proposal_meta ?? null}
                jobId={job.id}
                orgId={job.org_id}
                showJobPacketButton={true}
                canSeePrices={canViewProfitability}
                onPickProposal={canEditFinancialSource && canViewProfitability && canViewReportFinancials ? openFinancialSourcePicker : undefined}
              />
            </div>

            {/* MATERIALS TAB */}
            <div data-job-tab="materials" id="materials-section" className={onTab('materials')} style={ord(1, 'materials')}>
              {!materialsStep && orgFeatures.materialOrdering && (
                <div className="mb-3 rounded-xl border bg-white p-3 shadow-sm" data-testid="materials-not-needed">
                  <p className="text-sm font-medium uppercase tracking-wide text-[#2c2c2a]">Materials</p>
                  <p className="text-base font-semibold text-[#2c2c2a]">Nothing sold on this job needs ordering</p>
                  <p className="mt-1 text-sm text-[#2c2c2a]">If you do order something for it, add a purchase order below and the job picks up its materials step.</p>
                </div>
              )}
              {materialsStep && (
                <div className="mb-3 rounded-xl border bg-white p-3 shadow-sm" data-testid="materials-status" data-fix="materials_not_ordered materials_to_order">
                  <p className="text-sm font-medium uppercase tracking-wide text-[#2c2c2a]">Materials</p>
                  <p className={`text-xl font-bold ${materialsState.color}`}>
                    {materialsState.label}
                    {materialsState.detail ? ` (${materialsState.detail})` : ''}
                  </p>
                  {materialsState.source === 'recorded' && (
                    <div className="mt-1 flex flex-wrap items-center gap-3">
                      <p className="text-sm text-[#2c2c2a]">{orderViaPurchaseOrder ? 'Order it with a purchase order below, or record that it was ordered another way.' : 'Recorded on the job. No supplier orders are on file for it.'}</p>
                      {job.status !== 'cancelled' && materialsState.key === 'not_ordered' && (
                        <button type="button" disabled={saving} onClick={() => void setMaterialsOrdered(true)} className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-[#2c2c2a] disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
                          {saving ? 'Saving…' : 'Mark materials ordered'}
                        </button>
                      )}
                      {job.status !== 'cancelled' && job.materials_status === 'ordered' && (
                        <button type="button" disabled={saving} onClick={() => void setMaterialsOrdered(false)} className="inline-flex min-h-[44px] items-center px-2 text-sm font-semibold text-[#2c2c2a] underline underline-offset-2 disabled:no-underline disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed">
                          {saving ? 'Saving…' : 'Undo'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {job.sold_scope && roofMaterials ? (
                <MaterialsOrderCard
                  roofWork={roofWork}
                  scope={job.sold_scope}
                  jobId={job.id}
                  coverageOverrides={materialsCoverageOverrides ?? null}
                />
              ) : null}
              {/* The computed roofing order list (and its supplier cards) exists only for a company priced by the roof. */}
              {roofMaterials && <SupplierOrdersCard jobId={job.id} onRoofWork={setLiveRoofWork} onState={setMaterialsState} onChanged={() => void reloadJob()} />}
              <PurchaseOrdersCard jobId={job.id} onChanged={() => void reloadJob()} />
            </div>

            {/* FILES TAB — photos and documents (cost attachments are on the Money tab) */}
            <div data-job-tab="files" id="job-files-section" className={onTab('files')} style={ord(1, 'files')}>
              <JobFileWorkspaceCard
                jobId={job.id}
                userRole={userRole}
                canSeeJobFinancialAmounts={canViewProfitability}
                jobStatus={job.status}
                customerEmail={job.customer?.email || null}
                dealerFeeAmount={job.dealer_fee_amount ?? null}
                ledgerVersion={ledgerVersion}
                onLedgerMutated={bumpLedgerVersion}
                sections={['photos', 'documents']}
                claimEvidence={job.job_source === 'insurance'}
                compact
                onMakeChangeOrder={changeOrdersSection ? openNewChangeOrder : undefined}
              />
            </div>
          </div>

          <div className="contents">
            {/* CREWS TAB — Schedule & Crews: one row per trade (roofing, gutters, siding…) */}
            <div data-job-tab="crews" className={onTab('crews')} style={ord(2, 'crews')} data-fix="no_install_date install_past_due crew_past_due crew_not_done trade_done_no_photos">
              <JobTradesCard
                jobId={job.id}
                jobLabel={`${job.job_number} • ${job.customer?.name || job.address_text}`}
                onTradesChange={handleTradesChange}
                canAddCost={canViewJobBilling}
                canSeeAmounts={canViewProfitability}
                onCostAdded={bumpLedgerVersion}
              />
            </div>{/* end overview tab wrapper */}

            {/* Labor — who was on the job and for how long (time clock job taps); dollars only for reports:financials (server-decided) */}
            {orgFeatures.timeTracking && (
              <div data-job-tab="crews" className={onTab('crews')} style={ord(2, 'crews')}>
                <JobLaborCard jobId={job.id} />
              </div>
            )}

            {/* Final photos — Crews tab */}
            <div data-job-tab="crews" className={onTab('crews')} style={ord(3, 'crews')}>
              <FinalPhotosCard jobId={job.id} trades={jobTrades} claimEvidence={job.job_source === 'insurance'} roofing={roofMaterials} roofWork={roofWork} />
            </div>

            {/* MONEY TAB — balance, Financials, payments, invoices, costs, change orders */}
            <div className="contents">
            {canViewFinancialTab && (
              <div data-job-tab="money" className={`${isOpen('money') ? '' : 'hidden'} flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3 shadow-sm`} style={ord(1, 'money')} data-testid="money-head">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="text-xs font-medium uppercase tracking-wide text-[#2c2c2a]">Balance owed</p>
                  <p className="text-2xl font-bold tabular-nums text-[#2c2c2a]">
                    {canViewJobBilling && paymentSummary ? formatCents(unpaidContractCents) : '—'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddCostShortcut}
                  className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50"
                >
                  + Add a cost
                </button>
              </div>
            )}
            {canViewProfitability && canViewReportFinancials && (
              <div data-job-tab="money" className={`bg-white rounded-xl shadow-sm border p-4 sm:p-6 ${isOpen('money') ? '' : 'hidden'}`} style={ord(5, 'money')} data-fix="no_signed_contract missing_commission_base commission_base_mismatch sale_amount_mismatch no_deal_linked">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-1">Financials</h2>
                    <p className="text-xs text-gray-700">
                      Total contract minus the commission payroll pays on it, every job cost (Materials tab and Photos &amp; files are one list), and any lender dealer fee — admin &amp; owner only.
                    </p>
                  </div>
                  {canEditFinancialSource && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFinancialSource((current) => {
                          if (current) {
                            setFinancialSourceDraft({
                              paymentMethod: job.project?.payment_method || (job.financing_program_id ? 'finance' : 'cash'),
                              proposalId: job.linked_proposal_id || job.accepted_proposal_id || '',
                            })
                          }
                          return !current
                        })
                      }}
                      className="min-h-[40px] rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                    >
                      {editingFinancialSource ? 'Cancel' : 'Edit source'}
                    </button>
                  )}
                </div>
                {canEditFinancialSource && editingFinancialSource && (
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-gray-700">
                          Payment method
                        </span>
                        <select
                          value={financialSourceDraft.paymentMethod}
                          onChange={(e) => setFinancialSourceDraft((current) => ({
                            ...current,
                            paymentMethod: e.target.value,
                          }))}
                          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900"
                        >
                          <option value="cash">Cash</option>
                          <option value="finance">Finance</option>
                          {/* roofing-ok: insurance-gated */}
                          {(orgFeatures.insurance || financialSourceDraft.paymentMethod === 'insurance') && <option value="insurance">Insurance</option>}
                          <option value="other">Other</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-gray-700">
                          Proposal source
                        </span>
                        <select
                          value={financialSourceDraft.proposalId}
                          onChange={(e) => setFinancialSourceDraft((current) => ({
                            ...current,
                            proposalId: e.target.value,
                          }))}
                          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900"
                        >
                          <option value="">No linked proposal</option>
                          {financialSourceProposalOptions.map((proposal) => (
                            <option key={proposal.id} value={proposal.id}>
                              {proposal.proposal_number || proposal.id}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="mt-3 space-y-1 text-xs text-gray-600">
                      {financialSourceDraft.paymentMethod === 'finance' ? (
                        <>
                          <p>
                            Finance jobs pull lender and dealer-fee values from the selected proposal.
                          </p>
                          <p>
                            {selectedFinancialSourceLoanInfo
                              ? `Loan preview: ${selectedFinancialSourceLoanInfo}`
                              : 'Loan preview: no lender / term / APR found on that proposal yet.'}
                          </p>
                          <p>
                            Dealer fee preview:{' '}
                            {selectedFinancialSourceDealerFee != null && selectedFinancialSourceDealerFee > 0
                              ? formatCents(toCents(selectedFinancialSourceDealerFee))
                              : 'None on selected proposal'}
                          </p>
                        </>
                      ) : (
                        <p>
                          Cash keeps the contract total and any existing dealer fee on the job for profitability.
                          Lender fields clear; commission base uses the full pre-tax amount (dealer fee not subtracted).
                        </p>
                      )}
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={saveFinancialSource}
                        disabled={financialSourceSaveDisabled}
                        className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                      >
                        {savingFinancialSource ? 'Saving…' : 'Save financial source'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFinancialSource(false)
                          setFinancialSourceDraft({
                            paymentMethod: job.project?.payment_method || (job.financing_program_id ? 'finance' : 'cash'),
                            proposalId: job.linked_proposal_id || job.accepted_proposal_id || '',
                          })
                        }}
                        disabled={savingFinancialSource}
                        className="min-h-[40px] rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}
                <div className="space-y-3 text-sm sm:text-base">
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-700">Total contract</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {job.sale_amount !== null ? formatCents(saleAmountCents) : '—'}
                    </span>
                  </div>
                  {(loanInfoLabel || job.financing_program_id) && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-700">Loan info</span>
                      <span className="font-medium text-gray-900 text-right">
                        {loanInfoLabel || 'Financed'}
                      </span>
                    </div>
                  )}
                  {dealerFeeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-700">Dealer fee</span>
                      <span className="font-medium text-amber-900 tabular-nums">
                        {formatCents(dealerFeeCents)}
                      </span>
                    </div>
                  )}
                  {dealerFeeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-700">Net to {companyShortName || 'the company'}</span>
                      <span className="font-medium text-gray-900 tabular-nums">
                        {formatCents(netToArxCents)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-700">Commission{jobCommission ? ` (${COMMISSION_SOURCE_LABEL[jobCommission.source]})` : ''}</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {commissionCents != null ? formatCents(commissionCents) : jobCommission === undefined ? '…' : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-700">Labor</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {costSummary ? formatCents(laborCostCents) : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-700">Materials</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {costSummary ? formatCents(materialCostCents) : '—'}
                    </span>
                  </div>
                  {otherCostCents !== 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-700">Other job costs</span>
                      <span className="font-medium text-gray-900 tabular-nums">
                        {formatCents(otherCostCents)}
                      </span>
                    </div>
                  )}
                  {costSummary?.hasUnreviewed && (
                    <p className="text-xs" style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}>
                      Includes a job cost an admin hasn&apos;t reviewed yet.
                    </p>
                  )}
                  <div className="border-t border-gray-200 pt-3 flex justify-between gap-4">
                    <span className="text-gray-900 font-medium">Est. profit</span>
                    <span className={`font-semibold tabular-nums ${job.sale_amount !== null ? 'text-green-600' : 'text-gray-900'}`}>
                      {job.sale_amount !== null && costSummary && profit ? formatCents(profitCents) : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-700">Margin</span>
                    <span className="font-semibold text-gray-900 tabular-nums">
                      {job.sale_amount !== null && costSummary && profit ? `${profitPercent}%` : '—'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {job.payroll_attribution && (canViewJobBilling || canEditPayrollAttribution) && (
              <div data-job-tab="money" id="payroll-attribution-section" className={`scroll-mt-20 ${!isOpen('money') ? 'hidden' : ''}`} style={ord(6, 'money')} data-fix="no_closer no_setter self_gen_setter_conflict">
                <PayrollAttributionEditor
                  opportunityId={job.payroll_attribution.opportunity_id}
                  initial={job.payroll_attribution}
                  canEdit={canEditPayrollAttribution}
                  onSaved={(next) => {
                    setJob((j) => ({ ...j, payroll_attribution: next }))
                  }}
                />
              </div>
            )}

            {billingSlot ? (
              <div data-job-tab="money" id="billing-setup-section" className={onTab('money')} style={ord(2, 'money')}>
                {billingSlot}
              </div>
            ) : null}

            <div data-job-tab="money" id="payments-section" className={`scroll-mt-20 ${!isOpen('money') ? 'hidden' : ''}`} style={ord(3, 'money')} data-fix="awaiting_payment collected_but_short">
              {canViewJobBilling ? (
                <JobPaymentsCard
                  jobId={job.id}
                  saleAmount={job.sale_amount}
                  onPaymentChange={() => setPaymentsRefreshKey(k => k + 1)}
                />
              ) : (
                <div className="bg-white rounded-xl shadow-sm border border-amber-200 p-4 sm:p-6">
                  <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-2">Payments</h2>
                  <p className="text-sm text-gray-700">
                    Recording deposits and job payments is limited to admin, owner, operations, and finance roles.
                    Ask operations or an admin to record the deposit, or request billing access if your role should
                    include it.
                  </p>
                </div>
              )}
            </div>

            {canViewJobBilling && (
              <div data-job-tab="money" id="invoices-section" className={onTab('money')} style={ord(4, 'money')} data-fix="invoice_overdue">
                <JobInvoicesCard
                  jobId={job.id}
                  saleAmount={job.sale_amount}
                  jobSource={job.job_source ?? null}
                  customerEmail={job.customer?.email}
                  onInvoiceChange={() => setPaymentsRefreshKey(k => k + 1)}
                />
              </div>
            )}

            <div data-job-tab="crews" className={onTab('crews')} style={ord(6, 'crews')}>
              <JobWorkOrdersCard jobId={job.id} projectId={job.project_id} />
            </div>

            {orgFeatures.projectTools && (
              <div data-job-tab="crews" className={onTab('crews')} style={ord(6, 'crews')}>
                <JobProjectTools part="crews" jobId={job.id} canEdit={canEditJobs} isOwner={isSuperAdmin} />
              </div>
            )}

            <div data-job-tab="money" id="job-costs-ledger" className={onTab('money')} style={ord(7, 'money')} data-fix="completed_no_costs">
              {jobMaterialsCard}
            </div>
            <div data-job-tab="money" id="job-files-workspace-section" className={onTab('money')} style={ord(8, 'money')}>
              <JobFileWorkspaceCard
                jobId={job.id}
                userRole={userRole}
                canSeeJobFinancialAmounts={canViewProfitability}
                jobStatus={job.status}
                customerEmail={job.customer?.email || null}
                registerOpenCostAttachmentShortcut={registerOpenCostAttachmentShortcut}
                dealerFeeAmount={job.dealer_fee_amount ?? null}
                ledgerVersion={ledgerVersion}
                onLedgerMutated={bumpLedgerVersion}
                sections={['costs']}
                compact
              />
            </div>

            {changeOrdersSection && (
              <div data-job-tab="money" className={onTab('money')} style={ord(9, 'money')}>
              <ChangeOrdersSection
                variant="ops"
                projectId={changeOrdersSection.projectId}
                projectAddress={changeOrdersSection.projectAddress}
                customerName={changeOrdersSection.customerName}
                customerEmail={changeOrdersSection.customerEmail}
                originalContractAmount={changeOrdersSection.originalContractAmount}
                originalContractDate={changeOrdersSection.originalContractDate}
                originalContractId={changeOrdersSection.originalContractId}
                paymentMethod={changeOrdersSection.paymentMethod}
                amountCollected={changeOrdersSection.amountCollected}
                jobId={changeOrdersSection.jobId}
                repName={changeOrdersSection.repName}
                changeOrders={changeOrdersSection.changeOrders}
                openSignal={changeOrderOpenSignal}
              />
              </div>
            )}
            {orgFeatures.projectTools && (
              <div data-job-tab="money" className={onTab('money')} style={ord(9, 'money')}>
                <JobProjectTools part="money" jobId={job.id} canEdit={canEditJobs} isOwner={isSuperAdmin} onLedgerMutated={bumpLedgerVersion} />
              </div>
            )}
            </div>{/* end costs tab wrapper */}

            {/* Insurance (Money), Permit (Crews), Related (Files) */}
            <div className="contents">

            {orgFeatures.insurance && (
            <div data-job-tab="money" className={onTab('money')} style={ord(10, 'money')}>
            <InsuranceCard job={job} onUpdate={(fields) => {
              setJob(j => ({ ...j, ...fields }))
              fetch(`/api/ops/jobs/${job.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(fields),
              })
            }} />
            {job.job_source === 'insurance' && <div className="mt-4" data-fix={`claim:${job.id}`}><InsuranceClaimCard jobId={job.id} stage={job.insurance_stage ?? null} canEdit={canEditJobs} /></div>}
            </div>
            )}

            {/* Permit — recorded with one tap at each real step (needs one → applied → approved).
                Before this the status had no way to be set, so every job said "Not needed". */}
            <div data-job-tab="crews" className={`bg-white rounded-xl shadow-sm border p-4 sm:p-6 ${!isOpen('crews') ? 'hidden' : ''}`} style={ord(5, 'crews')} data-fix="permit_pending">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-2">Permit</h2>
              <p className="text-sm text-[#2c2c2a] mb-3">
                {!job.permit_required
                  ? 'No permit on file.'
                  : job.permit_status === 'approved'
                    ? `Permit approved${job.permit_number ? ` · #${job.permit_number}` : ''}`
                    : job.permit_status === 'denied'
                      ? 'Permit denied'
                      : `Permit applied for${job.permit_number ? ` · #${job.permit_number}` : ''} — waiting on approval`}
              </p>
              {job.status !== 'cancelled' && (
                <div className="flex flex-wrap gap-2">
                  {!job.permit_required && (
                    <button
                      type="button"
                      onClick={() => void updatePermit('applied')}
                      disabled={saving}
                      className="min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                    >
                      We applied for a permit
                    </button>
                  )}
                  {job.permit_required && job.permit_status !== 'approved' && (
                    <button
                      type="button"
                      onClick={() => {
                        const number = window.prompt('Permit number (optional)', job.permit_number || '')
                        if (number === null) return
                        void updatePermit('approved', number)
                      }}
                      disabled={saving}
                      className="min-h-[44px] px-4 py-2 bg-green-700 text-white rounded-lg text-sm font-medium hover:bg-green-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                    >
                      Permit approved
                    </button>
                  )}
                  {job.permit_required && (
                    <button
                      type="button"
                      onClick={() => void updatePermit('not_needed')}
                      disabled={saving}
                      className="min-h-[44px] px-4 py-2 text-sm font-medium text-[#2c2c2a] underline underline-offset-2 disabled:no-underline disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                    >
                      {saving ? 'Saving…' : 'No permit needed'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div data-job-tab="files" className={`bg-white rounded-xl shadow-sm border p-4 sm:p-6 ${!isOpen('files') ? 'hidden' : ''}`} style={ord(2, 'files')}>
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-4">Related</h2>
              <div className="space-y-1">
                {/* Sale agreement - from order_form_contracts */}
                {job.installation_agreement && job.installation_agreement.status === 'completed' && (
                  job.installation_agreement.pdf_url ? (
                    <a
                      href={filesDocHref(null, job.installation_agreement.pdf_url) ?? undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] flex items-center gap-2 px-3 py-2 bg-green-700 text-white text-sm font-medium rounded-lg hover:bg-green-800 mb-3"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                      </svg>
                      View {agreementTitle(job.installation_agreement.agreement_type, job.installation_agreement.agreement_name)}
                    </a>
                  ) : (
                    <div className="min-h-[44px] flex items-center gap-2 text-sm text-gray-700 mb-3">
                      <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                      PDF generating...
                    </div>
                  )
                )}
                {/* The inspection report (it was on the old page's documents banner): here too, so the Customer File and phones reach it
                    without the desktop side panel. */}
                {job.roof_report?.pdf_generated_at && (
                  <a
                    href={`/api/inspection-reports/${job.roof_report.id}/pdf?redirect=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] flex items-center text-sm font-medium text-[#2c2c2a] underline underline-offset-2"
                  >
                    {rw('Roof report', 'Report')}
                  </a>
                )}
                {/* "View Project →" lives on the Operations Snapshot header now — one link, not two.
                    "View Accepted Proposal →" lives inside the Sold Scope card, which can point at a
                    different proposal than job.accepted_proposal_id — one source of truth, not two.
                    The Job Run Sheet link duplicated the Job documents banner at the top of the page. */}
                {job.salesperson && (
                  <p className="text-sm text-gray-900 py-2">
                    Sold by: {job.salesperson.full_name}
                  </p>
                )}
                {job.sale_date && (
                  <p className="text-sm text-gray-900 py-2">
                    Sale date: {new Date(job.sale_date + 'T12:00:00').toLocaleDateString('en-US', { timeZone: 'America/New_York' })}
                  </p>
                )}
              </div>
            </div>
            </div>{/* end insurance / permit / related */}

          </div>
          </div>
          <aside data-job-tab="notes" className={`${notesOpen || embedded ? '' : 'hidden'} lg:sticky lg:top-4 lg:block lg:w-[340px] lg:shrink-0 ${embedded ? 'lg:hidden' : ''}`} data-testid="job-side-panel">
              {embedded ? notesSlot : (
                <div className="space-y-3">
                  <JobQuickLinks job={{ ...job, roof_work: roofWork }} orgProfile={serverOrgProfile} />
                  {legacyNotes}
                </div>
              )}
          </aside>
        </div>
        {!embedded && <div className="h-28 md:hidden" aria-hidden="true" />}
        {!embedded && (
          <JobPhoneBar
            next={nextStep}
            onNext={selectJobTab}
            onNotes={() => {
              if (notesOpen) setNotesOpen(false)
              else selectJobTab('notes')
            }}
          />
        )}
      </div>

      {showCompleteModal && (
        <CompleteJobModal
          jobId={job.id}
          remainingCents={unpaidContractCents}
          onClose={() => setShowCompleteModal(false)}
          onConfirm={handleCompleteWithBalance}
        />
      )}

      {showCollectModal && (
        <CompleteJobModal
          variant="collect"
          jobId={job.id}
          remainingCents={unpaidContractCents}
          canForce={isSuperAdmin}
          onClose={() => setShowCollectModal(false)}
          onConfirm={handleCollectShortConfirm}
        />
      )}
    </div>
  )
}
