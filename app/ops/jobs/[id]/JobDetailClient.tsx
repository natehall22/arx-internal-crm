'use client'

import { createPortal } from 'react-dom'
import type { Next as FileHeaderNext } from '@/lib/customer-file/job-next'
import { setJobHeader, useHeaderSlot, useJobHeader } from '@/lib/customer-file/job-header'
import { fireInvoicesChanged, JOB_ACTION_EVENT, takeJobAction, useInvoicesChanged, useQuickAction, type JobAction } from '@/lib/customer-file/quick-events'
import { JobPanel, JobRow, JobTabBar, JumpRow, openRowsAround, useJobTabs } from '@/components/job/JobTabs'
import { BuildOverview, NeedsList, RecentActivity, RecordTiles, type TileValue } from '@/components/job/JobOverview'
import { ok, recentLines, useJobOverview, type ActivityLine, type Read } from '@/components/job/useJobOverview'
import {
  approvedChangeCents, changeOrderStatus, countAtLeast, ROUTE_LIMITS, crewStatus, crewsThisWeek, invoiceStatus, jobNeeds, overviewTiles, phaseState,
  purchaseOrderStatus, type OverviewTileKey,
} from '@/lib/job-overview'
import { crewLastDay } from '@/lib/job-trades'
import JobPagePhotoQueue from '@/components/job/JobPagePhotoQueue'
import { holdInView } from '@/lib/client/hold-in-view'
import { useTimeClockQueue } from '@/lib/time-clock-queue'
import { ChevronDown, Ellipsis, Info, ExternalLink, ChevronRight } from 'lucide-react'
import ContactActions from '@/components/customer/ContactActions'
import { Badge, StatusPill } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PanelFact } from '@/components/ui/side-panel'
import { formatDate, formatDateShort, formatDateTime, formatMoney } from '@/lib/format'
import { TradeChip } from '@/components/ui/trade-chip'
import { DEFAULT_ORG_TRADES, tradeLabel } from '@/lib/org-trades'
import JobHistoryList from '@/components/ops/JobHistoryList'
import BackLink from '@/components/BackLink'
import {
  JOB_STATUS_CONFIG,
  resumeStatusForJob,
  JOB_CANCELLATION_REASONS,
  isJobCancellationReason,
  jobCancellationReasonLabel,
  type JobCancellationReason,
  type JobStatus,
} from '@/lib/job-status'
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import Link from 'next/link'
import FixSpotlight from '@/components/needs-you/FixSpotlight'
import JobTradesCard, { type JobTradeView } from '@/components/ops/JobTradesCard'
import MoveHistory from '@/components/schedule/MoveHistory'
import RollButton, { postRoll } from '@/components/schedule/RollButton'
import { formatDateWeekday } from '@/lib/format'
import { jobAllowsAutoRoll } from '@/lib/work-order-rolls'
import JobPaymentsCard from '@/components/ops/JobPaymentsCard'
import { summaryOutstandingCents } from '@/lib/job-payments'
import JobInvoicesCard from '@/components/ops/JobInvoicesCard'
import FundingCard from '@/components/funding/FundingCard'
import CompleteJobModal from '@/components/ops/CompleteJobModal'
import { PAID_IN_FULL_TOLERANCE_CENTS } from '@/lib/job-collection'
import JobPaymentMethodBanner, { normalizeJobPaymentMethod } from '@/components/ops/JobPaymentMethodBanner'
import JobCustomerRow from '@/components/job/JobCustomerRow'
import RemindButton from '@/components/reminders/RemindButton'
import JobCategory from '@/components/categories/JobCategory'
import { JobProgressNext, JobPhoneBar } from '@/components/job/JobSections'
import JobRunSheetRow from '@/components/job/JobRunSheetRow'
import JobQuickLinks from '@/components/job/JobQuickLinks'
import { deriveMaterialsState, type MaterialsState } from '@/lib/job-materials-state'
import { JobCatchUpBox, JobOwnerBanner } from '@/components/ops/JobCatchUp'
import type { JobCatchUpResult } from '@/lib/job-catch-up'
import { isJobTab, jobNextStep, JOB_TAB_LABELS, tabsNeedingAttention, type JobTab } from '@/lib/job-tabs'
import JobReadyToPayBanner from '@/components/ops/JobReadyToPayBanner'
import SettledExternallyCard from '@/components/ops/SettledExternallyCard'
import AINoteSummary from '@/components/jobs/AINoteSummary'
import JobWorkOrdersCard from '@/components/ops/JobWorkOrdersCard'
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
import JobPermitsCard from '@/components/ops/JobPermitsCard'
import { permitNeeds } from '@/lib/job-permits'
import JobProjectTools from '@/components/project-tools/JobProjectTools'
import PayrollAttributionEditor from '@/components/payroll/PayrollAttributionEditor'
import { JobPaymentSummary } from '@/lib/types/job-payments'
import { moneyWasRecorded, shortfallLossCents } from '@/lib/job-collection'
import { COST_STATE_LABEL, costsEntered, hasProfit, jobCostState, profitLabel } from '@/lib/job-cost-state'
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
  installation_agreement?: { pdf_url: string | null; status: string; agreement_type?: string | null; agreement_name?: string; filed_doc_ids?: string[] } | null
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
  if (paymentSummary && coerceCollectedCents(paymentSummary.remaining_cents) !== null) {
    return summaryOutstandingCents(paymentSummary)
  }
  if (contractSaleAmountCents <= 0) return 0
  return Math.max(0, contractSaleAmountCents - recordedCollectedCents)
}

/** First incomplete pipeline stage index (0–4), or 4 when fully done. */

type WorkflowBtnId = 'resume' | 'schedule' | 'materials' | 'startJob' | 'complete' | 'collected'

/** Below `md`: the header keeps its less-used tools in "…". Server render and first paint say false. */
function usePhoneWidth(): boolean {
  const [phone, setPhone] = useState(false)
  useLayoutEffect(() => {
    const q = window.matchMedia?.('(max-width: 767px)')
    if (!q) return
    const sync = () => setPhone(q.matches)
    sync()
    q.addEventListener?.('change', sync)
    return () => q.removeEventListener?.('change', sync)
  }, [])
  return phone
}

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

/** The money strip on a phone: one figure a row. */
const MONEY_ROWS = 'max-sm:grid-cols-1 max-sm:gap-1 max-sm:[&_.panel-tile]:flex-row max-sm:[&_.panel-tile]:items-center max-sm:[&_.panel-tile]:justify-between max-sm:[&_.panel-tile>div]:!mt-0'
/** In the file header's card a phone is short of height: side by side, a figure too long for its third taking its own line. */
const MONEY_ACROSS = 'max-sm:flex max-sm:flex-wrap max-sm:gap-1 max-sm:[&_.panel-tile]:flex-auto max-sm:[&_.panel-tile]:!min-w-fit max-sm:[&_.panel-tile]:whitespace-nowrap max-sm:[&_.panel-tile]:px-2'

function renderWorkflowButton(
  job: Job,
  id: WorkflowBtnId,
  isPrimary: boolean,
    opts: {
    saving: boolean
    goToCrews: () => void
    /** "Schedule crews" opens the dialog itself. */
    scheduleCrew?: () => void
    updateStatus: (newStatus: JobStatus, extraUpdates?: Record<string, unknown>) => void | Promise<void>
    markMaterialsOrdered: () => void | Promise<void>
    /** A company that is not roofing orders through a purchase order: the button opens the Materials tab instead of recording a tap. Left out = the one tap. */
    goToMaterials?: () => void
    handleCompleteClick: () => void
    /** The payments are being read before the job is marked complete. */
    completeReading?: boolean
    handleCollectedClick: () => void | Promise<void>
    markCollectedDisabled: boolean
    markCollectedTitle?: string
  }
) {
  const pc = buttonVariants({ variant: isPrimary ? 'primary' : 'secondary' })
  const { saving, goToCrews, scheduleCrew, updateStatus, markMaterialsOrdered, goToMaterials, handleCompleteClick, handleCollectedClick, markCollectedDisabled, markCollectedTitle, completeReading } = opts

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
        <button key={id} type="button" onClick={job.scheduled_date ? goToCrews : (scheduleCrew ?? goToCrews)} className={pc}>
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
          className={pc}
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
          disabled={saving || completeReading}
          aria-busy={completeReading}
          className={pc}
        >
          {completeReading ? 'Checking…' : 'Mark Job Complete'}
        </button>
      )
    case 'collected':
      return (
        <button
          key={id}
          type="button"
          onClick={handleCollectedClick}
          disabled={saving || completeReading || markCollectedDisabled}
          title={markCollectedTitle}
          className={pc}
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
  amountCollected: number | null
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
  /** May attach receipts and bills to a cost line (lib/cost-file-access.ts). */
  canAttachCostFiles?: boolean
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
  moneySlot?: React.ReactNode
  filesSlot?: React.ReactNode
  /** In the Customer File: what needs doing on this record (top of Overview) and the rest of the file (bottom of Overview). */
  /** The file's quick actions: on every tab. */
  quickSlot?: React.ReactNode
  overviewSlot?: React.ReactNode
  overviewEndSlot?: React.ReactNode
  /** The customer file's header card is this job's header: draw into it. `next` = its own next-step button, if it has one. */
  fileHeader?: { next: FileHeaderNext | null }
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

/** The claim behind one line; a retail job shows the source buttons as they are. */
function ClaimFold({ folded, line, children }: { folded: boolean; line: Array<string | null>; children: React.ReactNode }) {
  if (!folded) return <>{children}</>
  return (
    <details className="group">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 text-base text-ink [&::-webkit-details-marker]:hidden" data-testid="claim-fold">
        <span className="min-w-0 flex-1 break-words">
          <span className="font-semibold">Claim</span> {line.filter(Boolean).join(' · ')} {/* roofing-ok: insurance-gated */}
        </span>
        <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 group-open:rotate-90" strokeWidth={1.75} />
      </summary>
      {children}
    </details>
  )
}

function InsuranceCard({ job, onUpdate }: { job: Job; onUpdate: (fields: Partial<Job>) => void }) {
  const isInsurance = job.job_source === 'insurance'
  const [open, setOpen] = useState(isInsurance)

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
      <div className={`flex items-center justify-between ${isInsurance ? 'mb-4' : ''}`}>
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Job Source</h2>
        <div className="flex gap-2">
          <button
            onClick={() => { onUpdate({ job_source: 'retail', insurance_stage: null }); setOpen(false) }}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
              !isInsurance
                ? 'bg-gray-100 text-gray-900 border-gray-900 font-semibold'
                : 'bg-white text-gray-900 border-gray-300 hover:bg-gray-50'
            }`}
          >
            Retail
          </button>
          <button
            onClick={() => { onUpdate({ job_source: 'insurance' }); setOpen(true) }}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
              isInsurance
                ? 'bg-gray-100 text-gray-900 border-gray-900 font-semibold'
                : 'bg-white text-gray-900 border-gray-300 hover:bg-gray-50'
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
            <label className="block text-sm font-medium text-gray-900 mb-1">Claim stage</label>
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
              <p className="text-sm text-gray-900 mt-1">
                Forecast probability: {INSURANCE_STAGES.find(s => s.value === job.insurance_stage)?.probability ?? 0}%
              </p>
            )}
          </div>

          {/* Claim info */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              {/* roofing-ok: insurance-gated */}
              <label className="block text-sm font-medium text-gray-900 mb-1">Claim number</label>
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
              <label className="block text-sm font-medium text-gray-900 mb-1">Insurance company</label>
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
            <p className="text-sm font-medium text-gray-900 mb-2">Payment amounts</p>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-sm text-gray-900 mb-1">ACV ($)</label>
                <input
                  type="number"
                  defaultValue={job.acv_amount ?? ''}
                  onBlur={e => onUpdate({ acv_amount: e.target.value ? Number(e.target.value) : null })}
                  placeholder="0"
                  className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-900 mb-1">Depreciation ($)</label>
                <input
                  type="number"
                  defaultValue={job.depreciation_amount ?? ''}
                  onBlur={e => onUpdate({ depreciation_amount: e.target.value ? Number(e.target.value) : null })}
                  placeholder="0"
                  className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-900 mb-1">Supplements ($)</label>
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
              <p className="text-sm text-gray-900 mt-2">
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

/** Phone tap sizes for every control on the job. Kept as one plain string so Tailwind sees each class whole. */
const PHONE_TAPS = 'max-sm:[&_button]:min-h-[44px] max-sm:[&_select]:min-h-[44px] max-sm:[&_select]:text-base max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=file])]:min-h-[44px] max-sm:[&_input]:text-base max-sm:[&_textarea]:text-base'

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
  canAttachCostFiles = canViewJobBilling,
  canEditPayrollAttribution,
  canEditFinancialSource,
  isSuperAdmin = false,
  financialSourceProposalOptions,
  changeOrdersSection,
  embedded = false,
  initialTab = null,
  notesSlot,
  moneySlot,
  filesSlot,
  quickSlot,
  overviewSlot,
  overviewEndSlot,
  fileHeader,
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
  const orderViaPurchaseOrder = orgFeatures.jobCosts && job.needs_materials !== undefined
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
  /** What the job sold for or has billed (lib/job-invoice-tax.ts jobRevenueDollars), read with the commission; null = not read yet. */
  const [jobPrice, setJobPrice] = useState<number | null>(null)
  /** Money given up on this job once an owner closed it short (lib/job-collection.ts notCollectedCents), read with the price. */
  const [notCollected, setNotCollected] = useState(0)
  /** Closed short with nothing recorded: the loss is unknown, so none is counted and the card says so. */
  const [noPayments, setNoPayments] = useState(false)
  const [paymentSummary, setPaymentSummary] = useState<JobPaymentSummary | null>(null)
  /** The last read of the payments failed: the close sheet must not read that as "none recorded". */
  const [paymentsFailed, setPaymentsFailed] = useState(false)
  // On a job closed short a payment that arrives later shrinks the loss, so the figures are read again when it does.
  const closedShortCollected = job.status === 'collected' && job.close_balance_by ? paymentSummary?.collected_cents : undefined
  /** Bumped when an owner adds or voids a payment made outside the CRM, so the commission figure is read again. */
  const [commissionVersion, setCommissionVersion] = useState(0)
  useEffect(() => {
    if (!canViewProfitability || !canViewReportFinancials || !(orgFeatures.payroll || orgFeatures.jobCosts)) return
    let cancelled = false
    fetch(`/api/ops/jobs/${initialJob.id}/commission`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) { setJobCommission(d?.commission ?? null); setJobPrice(typeof d?.price === 'number' ? d.price : null); setNotCollected(Number(d?.notCollectedCents) || 0); setNoPayments(d?.noPayments === true) } })
      .catch(() => { if (!cancelled) { setJobCommission(null); setJobPrice(null) } })
    return () => { cancelled = true }
  }, [initialJob.id, canViewProfitability, canViewReportFinancials, orgFeatures.payroll, orgFeatures.jobCosts, job.sale_amount, job.status, job.close_balance_by, closedShortCollected, commissionVersion])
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
  const [paymentsRefreshKey, setPaymentsRefreshKey] = useState(0)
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
  // The tabs (components/job/JobTabs.tsx): Overview first; a deep link, ?tab= or "Fix it" opens its own.
  const jobRoute = useJobTabs(isJobTab(initialTab) ? initialTab : null)
  const { tab: activeTab, select: selectJobTab, show: showJobTab } = jobRoute
  const seen = (t: JobTab) => jobRoute.seen.includes(t)
  const isPhone = usePhoneWidth()
  const [phoneMore, setPhoneMore] = useState(false)
  /** The one materials answer (supplier orders first, stored status as the fallback). */
  const [tradesLoaded, setTradesLoaded] = useState(false)
  const [tradesFailed, setTradesFailed] = useState(false)
  /** "Rolled N×" for the whole job (0 = none, or the company has no rolls). */
  const [jobRolls, setJobRolls] = useState(0)
  /** Where the header's "Rolled N×" opens its history: below the address, the full width. */
  const [rollPanel, setRollPanel] = useState<HTMLDivElement | null>(null)
  /** Bumped after the header rolled a crew: the crews card reads again, and the page follows it. */
  const [reloadTradesAsk, setReloadTradesAsk] = useState(0)
  const [materialsState, setMaterialsState] = useState<MaterialsState>(() =>
    deriveMaterialsState({ stored: initialJob.materials_status })
  )
  // A job with no supplier plan shows the recorded status; keep it current when ops mark it ordered.
  useEffect(() => {
    setMaterialsState((prev) => (prev.source === 'recorded' ? deriveMaterialsState({ stored: job.materials_status }) : prev))
  }, [job.materials_status])
  // On the customer file a booked job with materials still to order stands at the Materials step: it is not done yet.
  const materialsWaiting = embedded && materialsStep && job.status === 'scheduled' && (materialsState.key === 'not_ordered' || materialsState.key === 'partial')
  // Drawings: "Make a change order?" after a new revision opens the Money tab and the existing change-order form.
  const [changeOrderOpenSignal, setChangeOrderOpenSignal] = useState(0)
  const openNewChangeOrder = useCallback(() => {
    selectJobTab('money', 'change-orders-section')
    setChangeOrderOpenSignal((n) => n + 1)
  }, [selectJobTab])
  const [claimNext, setClaimNext] = useState<string | null>(null)
  const openFixSpot = useCallback((el: HTMLElement) => {
    const tab = el.closest('[data-job-tab]')?.getAttribute('data-job-tab')
    if (tab) showJobTab(tab as JobTab)
    openRowsAround(el)
  }, [showJobTab])
  const materialsShown = materialsStep || roofMaterials
  /** Short lines the Production rows show while closed, told by the cards themselves (no second read). */
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({})
  const noteRow = useCallback((key: string, text: string) => setRowNotes((n) => (n[key] === text ? n : { ...n, [key]: text })), [])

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
        setPaymentsFailed(!response.ok)
      } catch (error) {
        setPaymentsFailed(true)
        console.error('Error loading payments:', error)
      }
    }
    loadPayments()
  }, [job.id, canViewJobBilling, paymentsRefreshKey])

  // Money taken outside this page's own cards (the file header's invoice window): the strip, the needs and the tiles read again.
  useInvoicesChanged(() => setPaymentsRefreshKey((k) => k + 1))

  const focusCompletionCertificateTools = useCallback(() => selectJobTab('files', 'completion-certificate-tools'), [selectJobTab])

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
    // Inside the customer file the header (stage, steps, next step, owed) and the records list are drawn by the server:
    // every change made down here re-reads them. Open sections and typed text stay.
    if (embedded) router.refresh()
  }

  // A crew change can move the job's derived date/status — refresh the header.
  const reloadJobRef = useRef(reloadJob)
  reloadJobRef.current = reloadJob
  const handleTradesChange = useCallback((trades: JobTradeView[], changed: boolean) => {
    setJobTrades(trades)
    setTradesLoaded(true)
    setTradesFailed(false)
    if (changed) {
      void reloadJobRef.current()
      dispatchMaterialOrderUpdated(job.id) // the order lists follow the crews
    }
  }, [job.id])

  const handleTradesFailed = useCallback(() => setTradesFailed(true), [])

  /** "Order materials" for a company that is not roofing: the Materials tab, where "Order what was sold" starts the purchase order. */
  const goToMaterials = () => selectJobTab('materials', 'materials-section')


  const goToCrews = () => selectJobTab('crews', 'job-trades')

  /** Counts "open the schedule dialog" asks for the crews card (it opens it only when exactly one crew has no day). */
  const [scheduleAsk, setScheduleAsk] = useState(0)
  const scheduleCrew = () => {
    goToCrews()
    setScheduleAsk((n) => n + 1)
  }
  // The customer file header's next step (components/customer-file/JobActionLink.tsx): done here, by this page's own buttons.
  const [headerAsk, setHeaderAsk] = useState<JobAction | null>(null)
  useEffect(() => {
    const take = () => {
      const action = takeJobAction(initialJob.id)
      if (action) setHeaderAsk(action)
    }
    take()
    window.addEventListener(JOB_ACTION_EVENT, take)
    return () => window.removeEventListener(JOB_ACTION_EVENT, take)
  }, [initialJob.id])

  // Clock taps waiting on this phone send while the job is open. The clock card mounts only with Overview, and the queue
  // does nothing until something on the page loads it.
  useEffect(() => { void useTimeClockQueue.getState().flush() }, [])

  // "Add note" (Overview): on a computer the note box is on Activity. A phone opens the file header's Notes sheet instead.
  useQuickAction('open_notes', useCallback(() => {
    if (!window.matchMedia?.('(min-width: 1024px)').matches) return
    selectJobTab('notes')
    let done = false
    const stop = holdInView(() => {
      const box = document.querySelector<HTMLElement>('#job-panel-notes textarea[aria-label="Message"], #job-panel-notes [data-add-note]')
      // A note box already drawn on a tab that is still hidden cannot take focus: wait for the tab to show.
      if (!box || box.closest('#job-panel-notes.hidden')) return null
      if (!done) {
        done = true
        if (box instanceof HTMLTextAreaElement) box.focus({ preventScroll: true })
        else box.click()
        window.setTimeout(() => stop(), 0)
      }
      return box
    })
  }, [selectJobTab]))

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

  const couldNotLoad = (what: string) => toast.error(`Could not load this job's ${what}. Reload the page and try again.`)

  /** Business-day string in the org's zone, for "has the crew's last day passed". */
  const todayYmd = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), [])
  const unpaidForTabs = canViewJobBilling && paymentSummary ? unpaidContractCents : null
  // The overview reads each record from its own card's route (components/job/useJobOverview.ts).
  const overview = useJobOverview({ version: paymentsRefreshKey, jobId: initialJob.id, active: activeTab === 'overview', billing: canViewJobBilling, costs: canViewProfitability, jobCosts: orgFeatures.jobCosts, projectTools: !!orgFeatures.projectTools, customerId: fileHeader ? initialJob.customer?.id ?? null : null, threadDealId: embedded && notesSlot ? initialJob.opportunity_id ?? null : null })
  // Left out when there is nothing for it to hold: no materials step, no roofing order list, and no purchase orders (the plan's
  // or this person's).
  const jobTabs: JobTab[] = [
    'overview',
    'crews',
    ...((materialsStep || (roofMaterials && (orgFeatures.jobCosts || !!job.sold_scope)) || (orgFeatures.jobCosts && overview.orders !== null) ? ['materials'] : []) as JobTab[]),
    'money', // always holds something: the payments card or its "limited" notice
    'files',
    ...((!embedded || notesSlot ? ['notes'] : []) as JobTab[]),
  ]
  const tabAttention = tabsNeedingAttention({ jobStatus: job.status, materialsKey: materialsState.key, trades: jobTrades, todayYmd, balanceOwedCents: unpaidForTabs, materialsStep }).filter((t) => jobTabs.includes(t))
  // The one NEXT box. Money is named only when this viewer may see money (unpaidForTabs is null otherwise).
  const nextStep = jobNextStep({ jobStatus: job.status, materialsKey: materialsState.key, trades: jobTrades, todayYmd, balanceOwedCents: unpaidForTabs, paidInFull: paymentSummary?.paid_in_full, materialsStep, allowed: jobTabs })
  // A link or address naming a tab this job does not have opens Overview, never an empty panel.
  const tabGone = !jobTabs.includes(activeTab)
  useEffect(() => { if (tabGone) showJobTab('overview') }, [tabGone, showJobTab])
  const liveTrades = jobTrades.filter((t) => t.status !== 'cancelled')
  const doneTrades = liveTrades.filter((t) => t.status === 'completed').length
  // Roll in the header: one late crew rolls right here, more than one opens the crews. The server says who may and to which day.
  const lateCrews = jobAllowsAutoRoll(job) ? liveTrades.filter((t) => t.roll_late) : []
  const oneLate = lateCrews.length === 1 && lateCrews[0].can_roll && lateCrews[0].roll_to ? lateCrews[0] : null
  const headerRoll = oneLate ? (
    <RollButton
      key={oneLate.id}
      label={`Roll to ${formatDateWeekday(oneLate.roll_to!)}`}
      days={oneLate.roll_days}
      onRoll={async (reason, daysLeft) => {
        const out = await postRoll(oneLate, reason, daysLeft)
        if (out.ok) {
          toast.success(`${oneLate.label} rolled to ${formatDateWeekday(out.to)}`)
          setReloadTradesAsk((n) => n + 1)
        }
        return out
      }}
    />
  ) : lateCrews.length > 1 && lateCrews.some((t) => t.can_roll) ? (
    <Button type="button" variant="secondary" onClick={() => goToCrews()}>Roll</Button>
  ) : null

  // Every "mark complete" and "mark collected" (the job's buttons, the paid banner, the file header) comes through the two
  // below. The payments are read again first: a figure from before a payment (or an undone one) would open the wrong window.
  // One at a time.
  const closeBusy = useRef(false)
  const [completeReading, setCompleteReading] = useState(false)
  /** Null = they could not be read, and the person has been told. */
  const readPaymentsNow = async (): Promise<JobPaymentSummary | null> => {
    setCompleteReading(true)
    const response = await fetch(`/api/ops/jobs/${job.id}/payments`, { cache: 'no-store' }).catch(() => null)
    const fresh = response?.ok ? ((await response.json().catch(() => null)) as JobPaymentSummary | null) : null
    setCompleteReading(false)
    if (!fresh) {
      couldNotLoad('payments')
      return null
    }
    setPaymentSummary(fresh)
    setPaymentsFailed(false)
    return fresh
  }
  const handleCompleteClick = async () => {
    if (closeBusy.current) return
    closeBusy.current = true
    try {
      let owedCents = unpaidContractCents
      if (canViewJobBilling) {
        const fresh = await readPaymentsNow()
        if (!fresh) return
        owedCents = unpaidContractBalanceCents({ paymentSummary: fresh, contractSaleAmountCents, recordedCollectedCents })
      }
      // Warn, don't block: crews finish out one at a time, and ops may know a
      // trade is done before its row says so. 'complete' starts payroll, so ask.
      const openTrades = jobTrades.filter((t) => t.status !== 'completed')
      if (
        openTrades.length > 0 &&
        !(await confirmDialog({
          title: `${openTrades.map((t) => t.label).join(', ')} ${openTrades.length === 1 ? "isn't" : "aren't"} marked done.\n\nMark the whole job complete anyway?`,
          confirmLabel: 'Mark complete',
        }))
      ) {
        return
      }
      if (owedCents > PAID_IN_FULL_TOLERANCE_CENTS) {
        setShowCompleteModal(true)
      } else {
        await updateStatus('complete')
      }
    } finally {
      closeBusy.current = false
    }
  }

  // One header action at a time: a second tap while the first is still saving is dropped.
  const headerBusy = useRef(false)
  // The file header's ask waits for the crews. A read that failed says so and drops the ask, so it never runs later on its own.
  useEffect(() => {
    if (!headerAsk) return
    if (tradesFailed) {
      setHeaderAsk(null)
      couldNotLoad('crews')
      return
    }
    if (!tradesLoaded) return
    setHeaderAsk(null)
    if (headerBusy.current) return
    headerBusy.current = true
    const run = async () => {
      if (headerAsk === 'schedule') return scheduleCrew()
      if (headerAsk === 'resume') return job.status === 'on_hold' ? updateStatus(resumeStatusForJob(job)) : undefined
      if (headerAsk === 'collect') return handleCollectedClick()
      if (!['sold', 'materials', 'scheduled', 'in_progress'].includes(job.status)) return goToCrews()
      return handleCompleteClick()
    }
    void run().finally(() => { headerBusy.current = false })
  }, [headerAsk, tradesLoaded, tradesFailed]) // eslint-disable-line react-hooks/exhaustive-deps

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

  const handleCollectedClick = async () => {
    if (job.status !== 'complete' || closeBusy.current) return
    closeBusy.current = true
    try {
      if (forcedPaidInFull) return await updateStatus('collected')
      let summary = paymentSummary
      if (canViewJobBilling) {
        summary = await readPaymentsNow()
        if (!summary) return
      }
      /** Skip the modal only when the billing summary says paid in full (same rule the server enforces). */
      if (summary?.paid_in_full === true) return await updateStatus('collected')
      setShowCollectModal(true)
    } finally {
      closeBusy.current = false
    }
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

  /** The sold-scope card's "Link a proposal": open the Financials source picker (the one writer of linked_proposal_id). */
  const openFinancialSourcePicker = () => {
    setFinancialSourceDraft({
      paymentMethod: job.project?.payment_method || (job.financing_program_id ? 'finance' : 'cash'),
      proposalId: job.linked_proposal_id || job.accepted_proposal_id || '',
    })
    setEditingFinancialSource(true)
    selectJobTab('money', 'job-financials')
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

  // Narrow (a phone, or inside the customer file): the header's tools sit behind "...".
  const compact = isPhone || embedded
  // A phone outside the customer file calls and texts from the bottom bar.
  const rowInMenu = isPhone && !embedded && !!job.customer
  const taskTarget = { jobId: job.id, ...(job.customer?.id ? { customerId: job.customer.id } : {}) }
  // Every job cost comes from the one ledger (job_cost_lines) — Materials "+ Add a cost" and
  // Photos & files "+ Add a cost" write the same list. The old production_jobs.labor_cost /
  // material_cost columns are no longer read anywhere (Known Redundancy #11, closed 2026-10-21).
  const saleAmount = job.sale_amount || 0
  const laborCost = costSummary?.labor ?? 0
  const materialCost = costSummary?.materials ?? 0
  const otherCost = costSummary?.other ?? 0
  const dealerFeeCost = job.dealer_fee_amount || 0
  const toCents = (value: number) => Math.round(value * 100)
  const formatCents = (valueInCents: number) =>
    `${valueInCents < 0 ? '-' : ''}$${(Math.abs(valueInCents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  const saleAmountCents = toCents(saleAmount)
  const laborCostCents = toCents(laborCost)
  const materialCostCents = toCents(materialCost)
  const otherCostCents = toCents(otherCost)
  const dealerFeeCents = toCents(dealerFeeCost)
  const directCostCents = toCents(jobDirectCost(costSummary, dealerFeeCost))
  const netToArxCents = toCents(netCommissionableFromJob(saleAmount, dealerFeeCost))
  const commissionCents = jobCommission?.cents ?? null
  // A job with no costs entered has no profit to show, and unfinished work shows profit so far (lib/job-cost-state.ts).
  // The price is what was billed on an hourly job or a lot with extras; until it is read only "Costs not entered" can be said.
  const costState = costSummary && (jobPrice !== null || !costsEntered(costSummary.total)) ? jobCostState({ status: job.status, costs: costSummary.total, price: jobPrice }) : null
  const profit = costState && hasProfit(costState) ? jobProfitCents({ saleCents: toCents(jobPrice ?? 0), directCostCents, commissionCents, notCollectedCents: notCollected }) : null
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

  const mapHref = job.address_text ? `https://maps.google.com/?q=${encodeURIComponent(job.address_text)}` : null
  const liveLotStage = lotJob && lotJob.stage != null && lotJob.stageIndex != null ? { stage: lotJob.stage, index: lotJob.stageIndex } : null
  const lotStages = liveLotStage && !isCancelled ? { labels: LOT_STAGE_STEPS.map((s) => LOT_STAGE_LABELS[s]), index: liveLotStage.index } : null
  // ONE next step: the gold button does what the "Next" words say. Every other available action sits quietly beside it.
  const workflow = getWorkflowPrimaryAndSecondaryIds(job, materialsStep)
  const workflowIds = isCancelled ? [] : [workflow.primary, ...workflow.secondary]
  const lead: WorkflowBtnId | { tab: JobTab; label: string } | null =
    isCancelled || job.status === 'collected' ? null
    : job.status === 'on_hold' ? 'resume'
    : job.status === 'complete' ? ((unpaidForTabs ?? 0) > 0 ? { tab: 'money', label: 'Collect payment' } : unpaidForTabs !== null && paymentSummary?.paid_in_full === false ? { tab: 'money', label: 'Open money' } : 'collected')
    : nextStep.tab === 'materials' ? (workflowIds.includes('materials') ? 'materials' : { tab: 'materials', label: 'Open materials' })
    : tabAttention.includes('crews') ? { tab: 'crews', label: 'Open crews' }
    : workflow.primary
  const workflowOptions = {
    saving,
    goToCrews,
    scheduleCrew,
    updateStatus,
    markMaterialsOrdered: () => setMaterialsOrdered(true),
    goToMaterials: orderViaPurchaseOrder ? goToMaterials : undefined,
    handleCompleteClick,
    handleCollectedClick,
    markCollectedDisabled,
    markCollectedTitle,
    completeReading,
  }
  const openPayments = () => selectJobTab('money', 'payments-section')

  // Closed short by an owner: the balance reads $0, so the money strip says where the difference went. The lender's fee is
  // already a cost of the job, so "not collected" is what is short beyond it (the same rule as the file header and profit).
  const closedShortLine = (() => {
    if (!canViewJobBilling || !forcedPaidInFull || !paymentSummary) return null
    const short = paymentSummary.remaining_cents
    if (short <= PAID_IN_FULL_TOLERANCE_CENTS) return null
    const moneyRecorded = moneyWasRecorded(paymentSummary.payments ?? [])
    if (!moneyRecorded) return 'Closed with no payments recorded'
    const lost = shortfallLossCents({ remainingCents: short, moneyRecorded }, job.dealer_fee_amount)
    if (lost === 0) return `The ${formatCents(short)} difference is the lender’s fee`
    return `Closed with ${formatCents(lost)} not collected${lost < short ? ` (plus ${formatCents(short - lost)} lender’s fee)` : ''}`
  })()
  // In the customer file the header's next step is the gold one: ours are plain, and one that does the same thing is left out.
  const headerNext = fileHeader?.next ?? null
  const headerGold = !!headerNext && !headerNext.href
  const sameAsHeader = (id: WorkflowBtnId): boolean =>
    !headerNext ? false
    : headerNext.act ? id === (headerNext.act === 'collect' ? 'collected' : headerNext.act)
    // "Order materials" goes where this button goes only for a company that orders by purchase order; else it records the order.
    : id === 'materials' && headerNext.jobTab === 'materials' && orderViaPurchaseOrder
  // "Fix it" from Today: the header marks its gold button when that button does the thing; the rest is marked here.
  const boxFixSpots = [
    headerNext?.act === 'complete' ? null : 'crews_done_job_open',
    headerNext?.act === 'collect' ? null : 'paid_not_marked_collected',
  ].filter(Boolean).join(' ') || undefined
  const headerOpens = (tab: JobTab): boolean => !!headerNext && !headerNext.act && (headerNext.tab === 'money' ? tab === 'money' : headerNext.jobTab === tab)
  const leadButton =
    lead === null ? null
    : typeof lead === 'string' ? (sameAsHeader(lead) ? null : renderWorkflowButton(job, lead, !headerGold, workflowOptions))
    : headerOpens(lead.tab) ? null
    : <Button type="button" variant={headerGold ? 'secondary' : 'primary'} onClick={() => (lead.tab === 'money' ? openPayments() : lead.tab === 'crews' ? goToCrews() : goToMaterials())}>{lead.label}</Button>
  const otherButtons = workflowIds.filter((id) => id !== lead && id !== 'schedule' && !sameAsHeader(id)).map((id) => renderWorkflowButton(job, id, false, workflowOptions))
  const canPause = job.status !== 'on_hold' && job.status !== 'complete' && job.status !== 'collected' && !isCancelled
  const overflowAllowed = canPause || cancellableStatus || canDeletePausedJob
  const menuRow = 'w-full min-h-tap px-3 py-2.5 text-left text-ui-base hover:bg-inset disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink'
  // Beside a gold "Start Job", say when the crew is due instead of "Nothing is waiting on you".
  const shownNext = lead === 'startJob' && nextStep.tab === null && job.scheduled_date
    ? { ...nextStep, text: job.scheduled_date === todayYmd ? 'Crew starts today' : `Crew ${job.scheduled_date > todayYmd ? 'starts' : 'was due'} ${new Date(`${job.scheduled_date.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` }
    : lead === 'schedule' && !job.scheduled_date && (nextStep.tab !== 'crews' || job.status === 'in_progress') ? { text: 'No crew date is set. Schedule the crew.', tab: 'crews' as const, done: false }
    : nextStep
  const measureLink = orgFeatures.roofMeasure ? (
    <Link href={`/ops/jobs/${job.id}/measure`} className={buttonVariants({ variant: 'secondary' })}>
      Exterior Measure
    </Link>
  ) : null
  const methodAndTrade = (
    <>
      {/* Roofing keeps the pill (incl. "not set"); other industries and lots show it only when a method is really known. */}
      {(isRoofingProfile && !lotJob) || normalizeJobPaymentMethod(paymentMethod) ? <JobPaymentMethodBanner paymentMethod={paymentMethod} /> : null}
      {jobTypeLabel === null
        ? null
        : String(jobTypeLabel ?? job.job_type ?? '').split(' · ').filter(Boolean).map((label) => (
            <TradeChip key={label} slug={tradeList.find((t) => t.label === label)?.slug ?? job.job_type} list={tradeList} data-testid="job-trade-chip" className="whitespace-nowrap">{tradeLabel(label, tradeList)}</TradeChip>
          ))}
    </>
  )
  const overflowItems = (
    <>
      {canPause && (
        <button type="button" onClick={() => updateStatus('on_hold')} disabled={saving} className={`${menuRow} text-ink`}>
          Pause Job
        </button>
      )}
      {cancellableStatus && (
        <button type="button" onClick={() => setCancelDialogOpen(true)} disabled={saving || !canCancelJob} className={`${menuRow} text-danger`}>
          Cancel Job
          {!canCancelJob && <span className="block text-ui-sm text-ink">{CANCEL_JOB_NOT_ALLOWED}</span>}
        </button>
      )}
      {canDeletePausedJob && (
        <button type="button" onClick={() => void deleteJob()} disabled={deleting} className={`${menuRow} text-danger`}>
          {deleting ? 'Deleting…' : 'Delete Job'}
        </button>
      )}
    </>
  )
  const openNotes = () => selectJobTab('notes')

  // The file header's slots and More menu (lib/customer-file/job-header.ts).
  const chipsSlot = useHeaderSlot('chips', !!fileHeader)
  const actionsSlot = useHeaderSlot('actions', !!fileHeader)
  const jobSlot = useHeaderSlot('job', !!fileHeader)
  const measureHref = orgFeatures.roofMeasure ? `/ops/jobs/${job.id}/measure` : null
  const menuActions = useRef({ pause: () => {}, cancel: () => {}, remove: () => {} })
  menuActions.current = { pause: () => void updateStatus('on_hold'), cancel: () => setCancelDialogOpen(true), remove: () => void deleteJob() }
  const inFile = !!fileHeader
  useEffect(() => {
    if (!inFile) return
    setJobHeader({ items: [
      ...(measureHref ? [{ key: 'measure', label: 'Exterior Measure', href: measureHref }] : []),
      ...(canPause ? [{ key: 'pause', label: 'Pause Job', disabled: saving, onSelect: () => menuActions.current.pause() }] : []),
      ...(cancellableStatus ? [{ key: 'cancel', label: canCancelJob ? 'Cancel Job' : `Cancel Job. ${CANCEL_JOB_NOT_ALLOWED}`, disabled: saving || !canCancelJob, onSelect: () => menuActions.current.cancel() }] : []),
      ...(canDeletePausedJob ? [{ key: 'delete-job', label: deleting ? 'Deleting…' : 'Delete Job', disabled: deleting, onSelect: () => menuActions.current.remove() }] : []),
    ] })
    return () => setJobHeader({ items: [] })
  }, [inFile, measureHref, canPause, cancellableStatus, canCancelJob, canDeletePausedJob, saving, deleting])
  // Balance is said once: while the strip shows the header's own figure, the header's Owed button stands down.
  const owedInHeader = useJobHeader('owed')
  const stripCents = inFile && jobSlot && canViewJobBilling && paymentSummary ? (isCancelled ? 0 : unpaidContractCents) : null
  useEffect(() => {
    setJobHeader({ stripCents })
    return () => setJobHeader({ stripCents: null })
  }, [stripCents])
  const balanceCovers = stripCents !== null && owedInHeader?.cents === stripCents ? owedInHeader : null

  const handleAttachReceiptInvoiceShortcut = () => {
    // Cost receipts live on the Money tab, where this button is.
    selectJobTab('money', 'job-files-workspace-section')
    setTimeout(() => openCostAttachmentShortcutRef.current?.(), 100)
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
      onAttachReceiptInvoice={canAttachCostFiles ? handleAttachReceiptInvoiceShortcut : undefined}
    />
  )

  const shown = <T,>(r: Read<T>, to: (v: T) => TileValue): TileValue | undefined => (r === null ? undefined : r === undefined ? { count: null, status: 'Loading…' } : r === 'failed' ? { count: null, status: 'Couldn’t load' } : to(r))
  const changeOrders = changeOrdersSection?.changeOrders ?? []
  const crewTile = crewStatus(jobTrades, formatDateShort, { recordCrew: job.assigned_sub?.company_name, finished: job.status === 'complete' || job.status === 'collected' })
  const agreementSigned = job.installation_agreement?.status === 'completed'
  const tileValues: Partial<Record<OverviewTileKey, TileValue>> = {
    purchaseOrders: orgFeatures.jobCosts ? shown(overview.orders, purchaseOrderStatus) : undefined,
    crews: tradesLoaded ? crewTile : { count: null, status: tradesFailed ? 'Couldn’t load' : 'Loading…' },
    invoices: canViewJobBilling ? shown(overview.invoices, (v) => invoiceStatus(v.invoices, v.owed)) : undefined,
    changeOrders: changeOrdersSection ? changeOrderStatus(changeOrders) : undefined,
    costs: canViewProfitability && orgFeatures.jobCosts ? shown(overview.costs, (v) => ({ count: v.total === null ? v.lines : formatMoney(v.total, { whole: true }), status: v.lines === 0 ? 'None entered' : `${v.lines} ${v.lines === 1 ? 'line' : 'lines'}` })) : undefined,
    documents: shown(overview.documents, (n) => {
      // What Files shows: the job's documents, and in the customer file the customer's papers and the Related links.
      if (fileHeader && initialJob.customer?.id && overview.customerDocs === undefined) return { count: null, status: 'Loading…' }
      if (overview.customerDocs === 'failed') return { count: null, status: 'Couldn’t load' }
      const theirs = ok(overview.customerDocs) ? overview.customerDocs : null
      // This job's agreement is counted once: not again when its filed copy is among the customer's papers.
      const filed = !!theirs && (job.installation_agreement?.filed_doc_ids ?? []).some((id) => theirs.ids.includes(id))
      const links = fileHeader ? (agreementSigned && job.installation_agreement?.pdf_url && !filed ? 1 : 0) + (job.roof_report?.pdf_generated_at ? 1 : 0) : 0
      const all = n + (theirs?.count ?? 0) + links
      return { count: countAtLeast(all, ROUTE_LIMITS.documents + (all - n)), status: agreementSigned ? 'Agreement signed' : all === 0 ? 'None yet' : 'On file' }
    }),
    photos: shown(overview.photos, (n) => ({ count: countAtLeast(n, ROUTE_LIMITS.photos), status: n === 0 ? 'None yet' : 'On file' })),
  }
  const tiles = overviewTiles(clientProfile.id, Object.fromEntries(Object.entries(tileValues).map(([k, v]) => [k, !!v])))
  const stages = ok(overview.stages) ? overview.stages : []
  const invoicesOverdue = ok(overview.invoices)
    ? overview.invoices.invoices.filter((i) => !['draft', 'void', 'paid'].includes(i.status) && !!i.due_at && i.due_at.slice(0, 10) < todayYmd && (overview.invoices as { owed: Record<string, number> }).owed[i.id] > 0).length
    : 0
  const needs = isCancelled ? [] : jobNeeds({
    attention: tabAttention,
    todayYmd,
    orders: ok(overview.orders) ? overview.orders : null,
    changeOrders,
    invoicesOverdue,
    permit: !job.permit_required || job.permit_status === 'approved' || job.status === 'complete' || job.status === 'collected' ? null : job.permit_status === 'denied' ? 'denied' : 'waiting',
    permitNeeds: ok(overview.permits) && overview.permits.permits.length > 0 ? permitNeeds(overview.permits.permits, overview.permits.todayYmd, job.status, overview.permits.stages) : [],
    materialsLabel: materialsState.label,
    closed: job.status === 'collected',
    latePhases: job.status === 'complete' || job.status === 'collected' ? 0 : stages.filter((x) => phaseState(x, todayYmd) === 'late').length,
  })
  // A home under construction: only a job that has a schedule or a budget. A small job sees none of this.
  const isBuild = stages.length > 0 || (ok(overview.budget) && overview.budget.totalBudget > 0)
  const approved = isBuild && canViewJobBilling ? approvedChangeCents(changeOrders) : null
  const signedChanges = changeOrders.filter((c) => c.status === 'completed').length
  const noteLines: ActivityLine[] = jobNotes.map((n) => ({ id: `n-${n.id}`, at: n.created_at, who: n.user?.full_name || 'Unknown', text: n.note }))
  const recent = recentLines(overview.history, embedded ? overview.thread : noteLines)

  const legacyNotes = (
            <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-3">Internal notes</h2>
              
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
                    className={buttonVariants({ variant: 'secondary' })}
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
                  <p className="text-gray-900 text-sm">No notes yet</p>
                ) : (
                  <div className="space-y-4">
                    {jobNotes.map((note) => (
                      <div key={note.id} className="border-b pb-3 last:border-b-0 last:pb-0">
                        <p className="text-sm sm:text-base text-gray-900 whitespace-pre-wrap break-words">{renderNoteWithMentions(note.note)}</p>
                        <p className="text-sm text-gray-700 mt-1">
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

  const statusChips = (
    <>
                {jobRolls > 0 ? <MoveHistory key={jobRolls} jobId={job.id} rolls={jobRolls} panel={rollPanel} late={orgFeatures.lateRolls} /> : null}
                {materialsWaiting && materialsState.key === 'not_ordered' ? <Badge tone="warning">Materials not ordered</Badge> : null}
                {job.priority && job.priority !== 'normal' && (
                  <Badge tone={job.priority === 'urgent' ? 'danger' : 'warning'} className="capitalize">{job.priority}</Badge>
                )}
                {canViewJobBilling && paymentSummary && (() => {
                  const requiredCents = paymentSummary.sale_amount_cents
                  if (requiredCents <= 0) return null
                  // A cancelled job's card says nothing is owed: no "Unpaid" beside it.
                  if (fileHeader && isCancelled && paymentSummary.paid_in_full !== true) return null
                  const collected = paymentSummary.collected_cents
                  const full = paymentSummary.paid_in_full === true
                  const partial = collected > 0 && !full
                  return (
                    <Badge
                      tone={full ? 'success' : partial ? 'info' : 'neutral'}
                      title={
                        full
                          ? forcedPaidInFull ? 'Closed with the rest written off' : 'Recorded payments cover the contract amount'
                          : `Collected ${paymentSummary.collected_dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} of ${paymentSummary.sale_amount_dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`
                      }
                    >
                      {full ? 'Paid in full' : partial ? <><span className="sm:hidden">Part paid</span><span className="max-sm:hidden">Partially paid</span></> : 'Unpaid'}
                    </Badge>
                  )
                })()}
    </>
  )
  const cancelledBox = (
    <>
          {isCancelled && (
            <div className="rounded-box border border-rose-300 bg-surface px-4 py-3">
              <p className="text-ui-base font-semibold text-danger">
                Cancelled{job.cancelled_at ? ` ${new Date(job.cancelled_at).toLocaleDateString()}` : ''}
              </p>
              <p className="mt-0.5 break-words text-ui-base text-ink">
                {jobCancellationReasonLabel(job.cancellation_reason)}
                {job.cancellation_notes ? ` — ${job.cancellation_notes}` : ''}
              </p>
              {canCancelJob && (
                <Button type="button" variant="secondary" className="mt-2" onClick={() => void uncancelJob()} disabled={uncancelling}>
                  {uncancelling ? 'Undoing…' : 'Undo cancellation'}
                </Button>
              )}
            </div>
          )}
    </>
  )
  const lotLines = (
    <>
            {liveLotStage && !isCancelled && LOT_STAGE_LABELS[liveLotStage.stage] !== LOT_STAGE_LABELS[LOT_STAGE_STEPS[liveLotStage.index]] ? (
              <p className="mt-2 text-ui-base font-semibold text-ink">Now: {LOT_STAGE_LABELS[liveLotStage.stage]}</p>
            ) : null}
            {/* Said once, but only an exact repeat is hidden ("3 of 4 crews done" is news): the pill says it on a phone, the strip's labels say it from `sm`. */}
            {lotJob?.lotLine && !isCancelled ? <p className={`mt-2 text-ui-base font-semibold text-ink ${lotJob.lotLine === `Lot: ${JOB_STATUS_CONFIG[job.status as JobStatus]?.label}` ? 'max-sm:hidden' : ''} ${liveLotStage && lotJob.lotLine === `Lot: ${LOT_STAGE_LABELS[LOT_STAGE_STEPS[liveLotStage.index]]}` ? 'sm:hidden' : ''}`} data-testid="lot-stage-line">{lotJob.lotLine.replace(/^Lot:/, 'Whole lot:')}</p> : null}
    </>
  )
  const readyBanner = (
    <>
          <div className="empty:hidden max-md:order-3">
          <JobReadyToPayBanner
            status={job.status}
            paymentSummary={paymentSummary}
            saleAmount={job.sale_amount}
            canViewBilling={canViewJobBilling}
            onMarkJobComplete={handleCompleteClick}
            busy={completeReading}
            onOpenPayments={openPayments}
          />
          </div>
    </>
  )
  const moneyStrip = (
    <>
          {/* The money, for the people who may see it. Each opens the payments. A read that has not come back shows a dash. */}
          {canViewJobBilling ? (
            <div data-testid="job-money" className={`grid grid-cols-3 gap-2 max-md:order-4 sm:gap-3 ${fileHeader ? MONEY_ACROSS : MONEY_ROWS} lg:[&_.panel-tile]:py-1.5 lg:[&_.panel-tile]:flex-row lg:[&_.panel-tile]:items-center lg:[&_.panel-tile]:justify-between lg:[&_.panel-tile>div]:!mt-0 [&_.panel-tile>div]:!text-ink`}>
              <PanelFact label="Contract" onSelect={openPayments}>
                <span className="tabular-nums">{paymentSummary ? formatCents(paymentSummary.sale_amount_cents) : '—'}</span>
              </PanelFact>
              <PanelFact label="Collected" onSelect={openPayments} tint={paymentSummary?.collected_cents ? undefined : 'stone'}>
                <span className="tabular-nums">{paymentSummary ? formatCents(paymentSummary.collected_cents) : '—'}</span>
              </PanelFact>
              <PanelFact label={balanceCovers?.due ? `Balance · ${balanceCovers.due}` : 'Balance'} onSelect={balanceCovers?.open ?? openPayments} tint={isCancelled || !paymentSummary || unpaidContractCents <= 0 ? 'stone' : undefined}>
                <span className="tabular-nums">{inFile && isCancelled ? 'Not owed' : paymentSummary ? formatCents(unpaidContractCents) : '—'}</span>
              </PanelFact>
            </div>
          ) : null}
          {orgFeatures.payroll && job.payroll_settled_externally_at ? (
            <p className="-mt-2 text-ui-base font-semibold text-ink max-md:order-4 max-md:mt-0" data-testid="job-settled-outside">Settled outside the CRM</p>
          ) : null}
          {closedShortLine ? (
            <p className="-mt-2 text-ui-base font-semibold text-ink max-md:order-4 max-md:mt-0" data-testid="job-closed-short">{closedShortLine}</p>
          ) : null}
    </>
  )

  return (
    <div className={embedded ? PHONE_TAPS : `min-h-screen bg-surface-subtle ${PHONE_TAPS}`}>
      {!embedded && <Nav />}

      {/* Inside the Customer File the cards sit on the file's own page: no second ground, width or padding. */}
      <div className={embedded ? 'flex flex-col gap-4' : 'mx-auto flex max-w-7xl flex-col gap-4 px-3 py-3 sm:px-6 sm:py-6 lg:px-8'}>
        {/* Catch-up on and nobody owns the job: red banner above everything, both bodies (owner picker inside). */}
        {catchUp && <JobOwnerBanner catchUp={catchUp} canSetOwner={canEditJobs} />}
        {!embedded && (
          <div className="-mb-2">
            <BackLink href="/ops" label={orgTerms.jobs} />
          </div>
        )}

        {/* THE header (in the customer file: drawn into the file's own header card, so there is one): who and where, how the job stands, the one next step, the facts. */}
        {fileHeader ? (
          <>
            <FixSpotlight jobId={job.id} open={openFixSpot} />
            {chipsSlot ? createPortal(<>{statusChips}{methodAndTrade}</>, chipsSlot) : null}
            {actionsSlot ? createPortal(<div className="flex flex-wrap items-center gap-2 empty:hidden lg:justify-end" data-fix={boxFixSpots}>{leadButton}{otherButtons}{headerRoll}</div>, actionsSlot) : null}
            {jobSlot ? createPortal(
              <>
                {lotLabel ? <p className="break-words text-ui-base font-semibold text-ink" data-testid="lot-label">{lotLabel}</p> : null}
                {job.customer ? null : <JobCustomerRow jobId={job.id} dealId={job.opportunity_id ?? null} customer={null} inCustomerFile />}
                {orgFeatures.lateRolls ? <div ref={setRollPanel} className="empty:hidden" /> : null}
                {cancelledBox}
                {lotStages ? <JobProgressNext status={job.status} materialsStep={materialsStep} stages={lotStages} next={null} shortLabels /> : null}
                {lotLines}
                <div className="empty:hidden">{readyBanner}</div>
                {moneyStrip}
              </>,
              jobSlot,
            ) : null}
          </>
        ) : (
        <Card className="flex flex-col gap-4 p-3 max-md:gap-2 sm:p-5" data-testid="job-header">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
            <div className="min-w-0 flex-1">
              <div className="mb-2 flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-sm:gap-x-1.5 max-sm:[&>span:not(:first-child)]:px-2">
                {embedded ? null : <>
                <span className="text-ui-sm tabular-nums text-ink">{job.job_number}</span>
                <StatusPill domain="job" value={job.status} className={job.status === 'materials' ? 'plain-dot' : undefined} />
                </>}
                {statusChips}
                {isPhone ? null : <span className="contents max-md:hidden">{methodAndTrade}</span>}
              </div>
                {compact ? (
                  <div className="relative shrink-0">
                    <Button type="button" variant="secondary" size="icon" aria-label="More" data-testid="job-phone-more-toggle" aria-expanded={phoneMore} onClick={() => setPhoneMore((o) => !o)}>
                      <Ellipsis aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                    </Button>
                    {phoneMore && (
                      /* Above the phone's bottom bars (z-40), under every dialog it opens (z-50). */
                      <div className="absolute right-0 top-full z-[45] mt-1 flex w-64 flex-col items-stretch gap-1 rounded-box border border-surface-line bg-surface p-2 shadow-lg" data-testid="job-phone-more">
                        {isPhone ? <div className="flex flex-wrap items-center gap-2 px-3 pb-1">{methodAndTrade}</div> : null}
                        <div className="job-menu">
                        {measureLink}
                        {rowInMenu && job.customer ? (
                          <>
                            <ContactActions dealId={job.opportunity_id ?? null} phone={null} email={job.customer.email} surface="job" />
                            <Link href={`/customers/${job.customer.id}`} className={buttonVariants({ variant: 'secondary' })}>View customer</Link>
                          </>
                        ) : null}
                        {overflowAllowed ? <div className="border-t border-surface-line pt-1" onClick={() => setPhoneMore(false)}>{overflowItems}</div> : null}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
              {lotLabel ? <p className="break-words text-ui-base font-semibold text-ink" data-testid="lot-label">{lotLabel}</p> : null}
              {embedded ? null : <>
              <div className="flex items-center gap-2">
                <h1 className="look-h1 min-w-0 flex-1 break-words text-ui-title text-ink max-md:truncate">{job.customer?.name || 'Customer'}</h1>
                {compact && !embedded && orgFeatures.reminders ? <RemindButton target={taskTarget} /> : null}
              </div>
              {isPhone && !embedded && job.address_text ? (
                <p className="truncate text-ui-base leading-6 text-ink">{job.address_text}</p>
              ) : mapHref ? (
                <a href={mapHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center gap-1.5 break-words text-ui-base text-ink underline underline-offset-2 sm:min-h-0">
                  <span className="min-w-0 break-words max-md:line-clamp-1">{job.address_text}</span>
                  <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                </a>
              ) : (
                <p className="text-ui-base text-ink">No address</p>
              )}
              </>}
              {orgFeatures.lateRolls ? <div ref={setRollPanel} className="empty:hidden" /> : null}
            </div>
            {compact ? null : (
              <div className="flex flex-wrap items-center gap-2 max-md:hidden lg:justify-end">
                {orgFeatures.reminders && <RemindButton target={taskTarget} />}
                {measureLink}
                {overflowAllowed && (
                  <details className="relative">
                    <summary className={`${buttonVariants({ variant: 'secondary' })} cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden`}>
                      More
                      <ChevronDown aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
                    </summary>
                    <div className="absolute left-0 top-full z-20 mt-1 w-56 rounded-box border border-surface-line bg-surface py-1 shadow-lg lg:left-auto lg:right-0">{overflowItems}</div>
                  </details>
                )}
              </div>
            )}
          </div>

          <FixSpotlight jobId={job.id} open={openFixSpot} />
          {rowInMenu || (embedded && job.customer) ? null : (
            <div className={job.customer ? (embedded ? undefined : 'max-md:hidden') : 'max-md:order-2'}>
              <JobCustomerRow jobId={job.id} dealId={job.opportunity_id ?? null} customer={job.customer ?? null} barCallsOnPhone={!embedded} inCustomerFile={embedded} />
            </div>
          )}

          {cancelledBox}

          <div className={`max-md:order-1 ${isCancelled ? 'empty:hidden max-md:hidden lg:hidden' : 'md:border-t md:border-surface-line md:pt-4'}`}>
            <JobProgressNext
              data-fix="crews_done_job_open paid_not_marked_collected"
              status={materialsWaiting ? 'materials' : job.status === 'on_hold' ? resumeStatusForJob(job) : job.status}
              materialsStep={materialsStep}
              stages={lotStages}
              hideStrip={embedded && !lotStages}
              next={isCancelled || embedded ? null : shownNext}
              action={
                <>
                  {leadButton}
                  {otherButtons}
                  {headerRoll}
                </>
              }
              shortLabels={embedded}
            />
            {lotLines}
          </div>

          {readyBanner}

          {moneyStrip}

        </Card>
        )}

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

        <JobTabBar tabs={jobTabs} active={activeTab} attention={tabAttention} labels={materialsShown ? undefined : { materials: 'Purchase orders' }} onSelect={(t) => selectJobTab(t)} />

        {/* Outside the tabs: waiting photos send whichever tab is open. */}
        {quickSlot}
        <JobPagePhotoQueue jobId={job.id} show={activeTab === 'overview'} />

        <JobPanel tab="overview" active={activeTab === 'overview'} mounted={seen('overview')} plain>
          {overviewSlot}
          <NeedsList needs={needs} onGo={selectJobTab} />
          {catchUp && <JobCatchUpBox catchUp={catchUp} canSetOwner={canEditJobs} />}
          {lotJob ? <LotJobCard jobId={job.id} info={lotJob} canEdit={canEditJobs} collapsed /> : null}
          {isBuild && !isCancelled ? (
            <BuildOverview costsOn={orgFeatures.jobCosts} stages={stages} budget={overview.budget} crews={crewsThisWeek(liveTrades.map((x) => ({ ...x, name: x.sub?.company_name ?? x.label })), todayYmd, crewLastDay)} approved={approved !== null && signedChanges > 0 ? `${approved >= 0 ? '+' : '−'}${formatCents(Math.abs(approved))} (${signedChanges} signed)` : null} todayYmd={todayYmd} onGo={selectJobTab} />
          ) : null}
          <RecordTiles tiles={tiles} values={tileValues} onGo={selectJobTab} />
          <RecentActivity lines={recent} format={formatDateTime} onAll={openNotes} />
          {agreementForms.map((v) => <AgreementFormLine key={v.quoteId} view={v} showQuote={agreementForms.length > 1} />)}
          {/* The company's own job fields and the time clock (absent for a company without any), then the job's category. */}
          <div className="flex flex-col gap-4 empty:hidden [&_[data-testid=job-category]]:!mb-0">
            {detailsSlot}
            <JobCategory jobId={job.id} />
          </div>
          {overviewEndSlot}
        </JobPanel>

        {/* Production. The crews card is always on the page: the header's next step is worked out from it. */}
        <JobPanel tab="crews" active={activeTab === 'crews'} mounted>
            <div data-job-tab="crews">
              <JobTradesCard
              scheduleAsk={scheduleAsk}
                reloadAsk={reloadTradesAsk}
                onJobRolls={setJobRolls}
                data-fix="no_install_date install_past_due crew_past_due crew_not_done trade_done_no_photos"
                jobId={job.id}
                jobLabel={`${job.job_number} • ${job.customer?.name || job.address_text}`}
                onTradesChange={handleTradesChange}
                onLoadFailed={handleTradesFailed}
                canAddCost={canViewJobBilling && orgFeatures.jobCosts}
                canSeeAmounts={canViewProfitability}
                onCostAdded={bumpLedgerVersion}
                recordCrew={job.assigned_sub?.company_name ?? null}
              />
            </div>
          {seen('crews') && (
            <>
              <JobRow tab="crews" title="Scope of work" summary={job.sold_scope?.line_items?.length ? `${job.sold_scope.line_items.length} sold ${job.sold_scope.line_items.length === 1 ? 'item' : 'items'}` : 'No sold items on file'}>
                <SoldScopeCard
                  scope={job.sold_scope ?? null}
                  proposalMeta={job.sold_proposal_meta ?? null}
                  jobId={job.id}
                  orgId={job.org_id}
                  showJobPacketButton={true}
                  canSeePrices={canViewProfitability}
                  onPickProposal={canEditFinancialSource && canViewProfitability && canViewReportFinancials ? openFinancialSourcePicker : undefined}
                />
              </JobRow>
              <JobRow tab="crews" title="Job details from sales" summary={job.project_id ? undefined : 'No project linked'}>
                <OperationsSnapshotCard
                  project={job.project}
                  headerAction={
                    job.project_id ? (
                      <Link href={`/projects/${job.project_id}`} className="inline-flex min-h-[44px] shrink-0 items-center text-sm font-medium text-brand-800 hover:text-brand-900">
                        View project →
                      </Link>
                    ) : undefined
                  }
                />
              </JobRow>
              <div data-job-tab="crews">
                <JobRunSheetRow jobId={job.id} canEdit={canEditJobs} />
              </div>
              {orgFeatures.timeTracking && orgFeatures.jobCosts && (
                <JobRow tab="crews" title="Labor" summary={rowNotes.labor}>
                  <JobLaborCard jobId={job.id} onSummary={(x) => noteRow('labor', x)} />
                </JobRow>
              )}
              <JobRow tab="crews" title="Work orders" summary={rowNotes.workOrders}>
                <JobWorkOrdersCard jobId={job.id} projectId={job.project_id} onSummary={(x) => noteRow('workOrders', x)} />
              </JobRow>
              <JobPermitsCard jobId={job.id} jobStatus={job.status} old={job} builder={orgFeatures.projectTools} onChanged={reloadJob} onCostAdded={bumpLedgerVersion} />
              <JobRow tab="crews" title="Final photos" summary={rowNotes.photos}>
                <FinalPhotosCard jobId={job.id} trades={jobTrades} claimEvidence={job.job_source === 'insurance'} roofing={roofMaterials} roofWork={roofWork} onSummary={(x) => noteRow('photos', x)} />
              </JobRow>
          {canShowCompletionCertificateBoardLink(job.status) && (
            <div data-job-tab="crews" className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3 shadow-sm">
              <div className="min-w-0 flex-1 basis-48 max-sm:contents">
                <p className="text-sm font-semibold text-[#2c2c2a] max-sm:flex-1">Finish up</p>
                <p className="text-sm text-[#2c2c2a] max-sm:order-last max-sm:basis-full">Certificate of completion: make the PDF, email it to the customer.</p>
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

              {orgFeatures.projectTools && (
                <JobRow tab="crews" id="job-schedule" title="Schedule & daily log" summary={stages.length ? `${stages.filter((x) => x.doneAt).length} of ${stages.length} phases done` : undefined}>
                  <JobProjectTools part="crews" features={orgFeatures} jobId={job.id} canEdit={canEditJobs} isOwner={isSuperAdmin} />
                </JobRow>
              )}
            </>
          )}
        </JobPanel>

        {/* Materials & POs. The supplier orders card is always on the page for a company priced by the roof: the next step reads it. */}
        <JobPanel tab="materials" active={activeTab === 'materials'} mounted={seen('materials') || roofMaterials}>
            <div data-job-tab="materials" id="materials-section" className="job-group">
              {!materialsStep && orgFeatures.materialOrdering && (
                <div className="mb-3 rounded-xl border bg-white p-3 shadow-sm" data-testid="materials-not-needed">
                  <p className="text-sm font-medium text-[#2c2c2a]">Materials</p>
                  <p className="text-base font-semibold text-[#2c2c2a]">Nothing sold on this job needs ordering</p>
                  {orgFeatures.jobCosts && <p className="mt-1 text-sm text-[#2c2c2a]">If you do order something for it, add a purchase order below and the job picks up its materials step.</p>}
                </div>
              )}
              {materialsStep && (
                <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-white px-4 py-2 shadow-sm" data-testid="materials-status" data-fix="materials_not_ordered materials_to_order">
                  <h2 className="text-base font-semibold text-[#2c2c2a] sm:text-lg">Materials</h2>
                  <p className={`text-base font-semibold ${materialsState.color}`}>
                    {materialsState.label}
                    {materialsState.detail ? ` (${materialsState.detail})` : ''}
                  </p>
                  {materialsState.source === 'recorded' && (
                    <div className="flex flex-wrap items-center gap-3">
                      <p className="text-sm text-[#2c2c2a]">{orderViaPurchaseOrder ? 'Order it with a purchase order below, or record that it was ordered another way.' : 'Recorded on the job. No supplier orders are on file for it.'}</p>
                      {job.status !== 'cancelled' && materialsState.key === 'not_ordered' && lead !== 'materials' && (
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
              {orgFeatures.jobCosts && seen('materials') && (
                <div data-job-tab="materials" id="purchase-orders-section" className="scroll-mt-32 lg:scroll-mt-20">
                  <PurchaseOrdersCard jobId={job.id} onChanged={() => { void reloadJob(); if (orgFeatures.tradeBills) bumpLedgerVersion() }} />
                </div>
              )}
              {/* The computed roofing order list (and its supplier cards) exists only for a company priced by the roof. */}
              {roofMaterials && orgFeatures.jobCosts && <SupplierOrdersCard jobId={job.id} onRoofWork={setLiveRoofWork} onState={setMaterialsState} onChanged={() => void reloadJob()} />}
              {seen('materials') && job.sold_scope && roofMaterials ? (
                <MaterialsOrderCard
                  roofWork={roofWork}
                  scope={job.sold_scope}
                  jobId={job.id}
                  coverageOverrides={materialsCoverageOverrides ?? null}
                />
              ) : null}
            </div>
        </JobPanel>

        <JobPanel tab="money" active={activeTab === 'money'} mounted={seen('money')}>
            <div className="border-b border-surface-line px-4 py-2 print:hidden">
              <JumpRow onGo={(a) => selectJobTab('money', a)} parts={[
                ...(canViewJobBilling && orgFeatures.fundingPlan ? [{ label: 'Funding', anchor: 'funding-section' }] : []),
                ...(canViewJobBilling ? [{ label: 'Payments', anchor: 'payments-section' }, { label: 'Invoices', anchor: 'invoices-section' }] : []),
                ...(orgFeatures.jobCosts ? [{ label: 'Job costs', anchor: 'job-costs-ledger' }] : []),
                ...(orgFeatures.tradeBills && canViewJobBilling ? [{ label: 'Bills', anchor: 'job-bills' }] : []),
                ...(changeOrdersSection ? [{ label: 'Change orders', anchor: 'change-orders-section' }] : []),
                ...(orgFeatures.projectTools && canViewProfitability ? [{ label: 'Budget', anchor: 'job-budget' }] : []),
                ...(canViewProfitability && canViewReportFinancials ? [{ label: 'Financials', anchor: 'job-financials' }] : []),
                ...(job.payroll_attribution && (canViewJobBilling || canEditPayrollAttribution) ? [{ label: orgFeatures.payroll ? 'Payroll attribution' : 'Sale credit', anchor: 'payroll-attribution-section' }] : []),
              ]} />
            </div>
            {orgFeatures.payroll && job.payroll_settled_externally_at ? (
              <div data-job-tab="money">
                <SettledExternallyCard jobId={job.id} settledAt={job.payroll_settled_externally_at} reason={job.settled_externally_reason ?? null} canUnsettle={isSuperAdmin} canManagePayments={isSuperAdmin} onPaymentsChanged={() => setCommissionVersion((v) => v + 1)} />
              </div>
            ) : null}
            {/* MONEY TAB */}
            {billingSlot ? (
              <div data-job-tab="money" id="billing-setup-section">
                {billingSlot}
              </div>
            ) : null}
            {canViewJobBilling && orgFeatures.fundingPlan ? (
              <div data-job-tab="money" id="funding-section" className="scroll-mt-32 lg:scroll-mt-20 [&:not(:has(section))]:hidden">
                <FundingCard jobId={job.id} customerEmail={job.customer?.email} refreshKey={paymentsRefreshKey} onChanged={() => { fireInvoicesChanged(); void reloadJob() }} />
              </div>
            ) : null}
            <div data-job-tab="money" id="payments-section" className="scroll-mt-32 lg:scroll-mt-20" data-fix="awaiting_payment collected_but_short">
              {canViewJobBilling ? (
                <JobPaymentsCard
                  jobId={job.id}
                  saleAmount={job.sale_amount}
                  onPaymentChange={() => { setPaymentsRefreshKey(k => k + 1); void reloadJob() }}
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
              <div data-job-tab="money" id="invoices-section" data-fix="invoice_overdue">
                <JobInvoicesCard
                  jobId={job.id}
                  saleAmount={job.sale_amount}
                  jobSource={job.job_source ?? null}
                  customerEmail={job.customer?.email}
                  onInvoiceChange={() => { setPaymentsRefreshKey(k => k + 1); void reloadJob() }}
                />
              </div>
            )}
            {/* Costs, purchase orders and profit are one part of the plan (jobCosts); payments and invoices above are not. */}
            {orgFeatures.jobCosts && <>
            <div data-job-tab="money" id="job-costs-ledger" data-fix="completed_no_costs">
              <span id="job-files-workspace-section" data-job-tab="money" className="block scroll-mt-20" />
              {jobMaterialsCard}
            </div>
            <div data-job-tab="money" className="has-[#job-costs-section.hidden]:!hidden">
              <JobFileWorkspaceCard
                jobId={job.id}
                userRole={userRole}
                canSeeJobFinancialAmounts={canViewProfitability}
                canAddCostFiles={canAttachCostFiles}
                jobStatus={job.status}
                customerEmail={job.customer?.email || null}
                registerOpenCostAttachmentShortcut={registerOpenCostAttachmentShortcut}
                dealerFeeAmount={job.dealer_fee_amount ?? null}
                ledgerVersion={ledgerVersion}
                onLedgerMutated={bumpLedgerVersion}
                sections={['costs']}
                compact
                ledgerElsewhere
              />
            </div>
            </>}
            {changeOrdersSection && (
              <div data-job-tab="money" id="change-orders-section" className="scroll-mt-32 lg:scroll-mt-20">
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
            {(orgFeatures.projectTools || orgFeatures.tradeBills) && (
              <div data-job-tab="money" id="job-budget" className={`scroll-mt-32 lg:scroll-mt-20 ${orgFeatures.projectTools ? '' : '[&:not(:has(section))]:hidden'}`}>
                <JobProjectTools part="money" features={orgFeatures} jobId={job.id} canEdit={canEditJobs} isOwner={isSuperAdmin} ledgerVersion={ledgerVersion} onLedgerMutated={bumpLedgerVersion} />
              </div>
            )}
            {canViewProfitability && canViewReportFinancials && (
              <div data-job-tab="money" id="job-financials" className="scroll-mt-32 rounded-xl border bg-white p-4 shadow-sm sm:p-6 lg:scroll-mt-20" data-fix="no_signed_contract missing_commission_base commission_base_mismatch sale_amount_mismatch no_deal_linked">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <details>
                      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden" aria-label="Financials: how this is worked out">
                        <h2 className="text-base font-semibold text-gray-900">Financials</h2>
                        <Info aria-hidden="true" className="h-4 w-4 text-gray-900" strokeWidth={1.75} />
                      </summary>
                      <p className="text-sm text-gray-900">
                        {!orgFeatures.jobCosts ? 'The contract, the financing and any lender dealer fee — admin & owner only.' : <>Total contract minus the commission payroll pays on it, every job cost (Materials tab and Photos &amp; files are one list), and any lender dealer fee — admin &amp; owner only.</>}
                      </p>
                    </details>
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
                      className="min-h-[40px] rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50"
                    >
                      {editingFinancialSource ? 'Cancel' : 'Edit source'}
                    </button>
                  )}
                </div>
                {canEditFinancialSource && editingFinancialSource && (
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-sm font-medium text-gray-900">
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
                        <span className="mb-1 block text-sm font-medium text-gray-900">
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
                    <div className="mt-3 space-y-1 text-sm text-gray-900">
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
                        className="min-h-[40px] rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-x-8 gap-y-1 text-sm sm:grid-cols-2 sm:text-base">
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-900">Total contract</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {job.sale_amount !== null ? formatCents(saleAmountCents) : '—'}
                    </span>
                  </div>
                  {/* Billed by the hour, or extra lot work on top: the figure the profit below is worked from. */}
                  {orgFeatures.jobCosts && jobPrice !== null && toCents(jobPrice) !== saleAmountCents && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Price used for profit</span>
                      <span className="font-medium text-gray-900 tabular-nums">{formatCents(toCents(jobPrice))}</span>
                    </div>
                  )}
                  {/* Closed short by an owner: the contract stays as signed, the rest comes off the profit below. */}
                  {orgFeatures.jobCosts && (notCollected > 0 || noPayments) && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Not collected</span>
                      <span className="font-medium text-gray-900 tabular-nums">{noPayments ? 'No payments recorded' : formatCents(notCollected)}</span>
                    </div>
                  )}
                  {(loanInfoLabel || job.financing_program_id) && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Loan info</span>
                      <span className="font-medium text-gray-900 text-right">
                        {loanInfoLabel || 'Financed'}
                      </span>
                    </div>
                  )}
                  {dealerFeeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Dealer fee</span>
                      <span className="font-medium text-amber-900 tabular-nums">
                        {formatCents(dealerFeeCents)}
                      </span>
                    </div>
                  )}
                  {dealerFeeCents > 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Net to {companyShortName || 'the company'}</span>
                      <span className="font-medium text-gray-900 tabular-nums">
                        {formatCents(netToArxCents)}
                      </span>
                    </div>
                  )}
                  {(orgFeatures.payroll || orgFeatures.jobCosts) && <div className="flex justify-between gap-4">
                    <span className="text-gray-900">Commission{jobCommission ? ` (${COMMISSION_SOURCE_LABEL[jobCommission.source]})` : ''}</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {commissionCents != null ? formatCents(commissionCents) : jobCommission === undefined ? '…' : '—'}
                    </span>
                  </div>}
                  {orgFeatures.jobCosts && <>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-900">Labor</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {costSummary ? formatCents(laborCostCents) : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-900">Materials</span>
                    <span className="font-medium text-gray-900 tabular-nums">
                      {costSummary ? formatCents(materialCostCents) : '—'}
                    </span>
                  </div>
                  {otherCostCents !== 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-900">Other job costs</span>
                      <span className="font-medium text-gray-900 tabular-nums">
                        {formatCents(otherCostCents)}
                      </span>
                    </div>
                  )}
                  {costSummary?.hasUnreviewed && (
                    <p className="text-sm" style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}>
                      Includes a job cost an admin hasn&apos;t reviewed yet.
                    </p>
                  )}
                  <div className="flex justify-between gap-4 border-t border-gray-200 pt-2 sm:col-span-1">
                    <span className="text-gray-900 font-medium">{costState ? profitLabel(costState) : 'Profit'}</span>
                    <span className={`text-right font-semibold tabular-nums ${profit && profitCents >= 0 ? 'text-green-700' : 'text-gray-900'}`}>
                      {profit ? formatCents(profitCents) : costState && !hasProfit(costState) ? COST_STATE_LABEL[costState] : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-900">Margin</span>
                    <span className="font-semibold text-gray-900 tabular-nums">
                      {profit ? `${profitPercent}%` : '—'}
                    </span>
                  </div>
                  </>}
                </div>
              </div>
            )}
            {job.payroll_attribution && (canViewJobBilling || canEditPayrollAttribution) && (
              <div data-job-tab="money" id="payroll-attribution-section" className="scroll-mt-32 lg:scroll-mt-20" data-fix="no_closer no_setter self_gen_setter_conflict">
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
            {orgFeatures.insurance && (
            <div data-job-tab="money" className="job-group">
            {/* An insurance job's claim is one line until opened: number, stage, next step. */}
            <ClaimFold folded={job.job_source === 'insurance'} line={[job.claim_number || 'No claim number', INSURANCE_STAGES.find((x) => x.value === job.insurance_stage)?.label ?? 'No stage yet', claimNext]}> {/* roofing-ok: insurance-gated */}
            <InsuranceCard job={job} onUpdate={(fields) => {
              setJob(j => ({ ...j, ...fields }))
              fetch(`/api/ops/jobs/${job.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(fields),
              })
            }} />
            {job.job_source === 'insurance' && <div className="mt-4" data-fix={`claim:${job.id}`}><InsuranceClaimCard jobId={job.id} stage={job.insurance_stage ?? null} canEdit={canEditJobs} onNextStep={setClaimNext} /></div>}
            </ClaimFold>
            </div>
            )}
            {moneySlot}
        </JobPanel>

        <JobPanel tab="files" active={activeTab === 'files'} mounted={seen('files')}>
            {/* The signed agreement and reports first: the papers people come here for. */}
            <div data-job-tab="files" id="job-related-section" className="scroll-mt-32 lg:scroll-mt-20">
              <JobQuickLinks job={{ ...job, roof_work: roofWork }} orgProfile={serverOrgProfile}>
                {job.salesperson && <p className="px-3 py-2 text-sm text-ink">Sold by: {job.salesperson.full_name}</p>}
                {job.sale_date && <p className="px-3 py-2 text-sm text-ink">Sale date: {new Date(job.sale_date + 'T12:00:00').toLocaleDateString('en-US', { timeZone: 'America/New_York' })}</p>}
              </JobQuickLinks>
            </div>
            {filesSlot}
            <div data-job-tab="files" id="job-files-section" className="scroll-mt-32 lg:scroll-mt-20">
              <JobFileWorkspaceCard
                jobId={job.id}
                userRole={userRole}
                canSeeJobFinancialAmounts={canViewProfitability}
                canAddCostFiles={canAttachCostFiles}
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
        </JobPanel>

        <JobPanel tab="notes" active={activeTab === 'notes'} mounted={seen('notes')} plain>
          <div data-job-tab="notes" data-testid="job-side-panel" className="flex flex-col gap-4">
            {embedded ? notesSlot : legacyNotes}
            <Card role="region" aria-label="History" className="p-4 text-ink">
              <h2 className="mb-2 text-ui-section font-semibold">History</h2>
              <JobHistoryList jobId={job.id} />
            </Card>
          </div>
        </JobPanel>
        {!embedded && <div className="h-28 md:hidden" aria-hidden="true" />}
        {!embedded && (
          <JobPhoneBar
            contact={job.customer?.phone ? <ContactActions dealId={job.opportunity_id ?? null} phone={job.customer.phone} email={null} surface="job" showLog={false} iconOnly /> : null}
            mapHref={mapHref}
            action={
              !isCancelled && shownNext.tab ? (
                <Button type="button" variant="secondary" onClick={() => selectJobTab(shownNext.tab as JobTab)}>
                  {`Open ${shownNext.tab === 'materials' ? 'materials' : JOB_TAB_LABELS[shownNext.tab].toLowerCase()}`}
                </Button>
              ) : null
            }
            onNotes={openNotes}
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
          payments={paymentsFailed ? 'failed' : paymentSummary ? 'ready' : 'loading'}
          moneyRecorded={moneyWasRecorded(paymentSummary?.payments ?? [])}
          dealerFee={job.dealer_fee_amount}
          onClose={() => setShowCollectModal(false)}
          onConfirm={handleCollectShortConfirm}
        />
      )}
    </div>
  )
}
