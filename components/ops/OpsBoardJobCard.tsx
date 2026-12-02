'use client'

import { useOrgProfile, useRoofingWord } from '@/hooks/useOrgFeatures'
import { t } from '@/lib/org-profile'
import Link from 'next/link'
import { memo } from 'react'
import { handoffPreviewForJobBoard } from '@/lib/project-review'
import { hasOperationsSnapshotData } from '@/components/ops/OperationsSnapshotCard'
import {
  canShowCompletionCertificateBoardLink,
  opsJobCompletionCertificateHref,
} from '@/lib/ops-completion-cert-link'
import type { JobStatus, OpsBoardJob } from '@/lib/ops-board-types'
import { JOB_STATUS_CONFIG, isJobPastDue, paymentStatusChip, resumeStatusForJob } from '@/lib/job-status'
import { computeRoofSquaresEquation, formatSqPart } from '@/lib/roof-squares-equation'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'

const priorityConfig: Record<string, { icon: string; color: string }> = {
  urgent: { icon: '🔴', color: 'text-red-600' },
  high: { icon: '🟠', color: 'text-orange-600' },
  normal: { icon: '', color: 'text-gray-600' },
}

export interface OpsBoardJobCardProps {
  job: OpsBoardJob
  onNavigateToJob: (jobId: string) => void
  onOpenSnapshot: (job: OpsBoardJob) => void
  /** Opens the job's crews (each trade is scheduled on the job page). */
  onSchedule: (job: OpsBoardJob) => void
  onStartMaterials: (jobId: string) => void
  onMarkOrdered: (jobId: string) => void
  onJobStatus: (jobId: string, status: JobStatus) => void
  /** The company's squaresPricing switch, read once by the board (roof squares are a roofing idea). */
  squaresOn?: boolean
  /** The company's materialOrdering switch: off = no Start Materials / Mark Ordered buttons. */
  materialsOn?: boolean
}

function OpsBoardJobCardInner({
  job,
  onNavigateToJob,
  onOpenSnapshot,
  onSchedule,
  onStartMaterials,
  onMarkOrdered,
  onJobStatus,
  squaresOn = true,
  materialsOn = true,
}: OpsBoardJobCardProps) {
  const rw = useRoofingWord()
  const orgProfile = useOrgProfile()
  const priority = priorityConfig[job.priority] || priorityConfig.normal
  const handoffPreview = handoffPreviewForJobBoard(job.project ?? null)
  const hasOpsSnapshot = hasOperationsSnapshotData(job.project ?? null)
  const payChip = paymentStatusChip(job)
  const positiveNum = (v: unknown): number | null => {
    const n = typeof v === 'string' ? Number(v) : Number(v)
    return Number.isFinite(n) && n > 0 ? n : null
  }
  const enrichedTotal = positiveNum(job.sold_squares)
  const projectLegacyTotal = positiveNum(job.project?.sold_roof_squares)
  const displayTotal = enrichedTotal ?? projectLegacyTotal
  // Roof squares are a roofing-company idea: off (lawn, cleaning) the card never shows a roof-squares block, whatever the job_type says.
  const roofSoldSquaresTotal = squaresOn && job.job_type === 'roofing' ? displayTotal : null
  const measuredSquares = positiveNum(job.measured_squares)
  const soldWastePercent = positiveNum(job.sold_waste_percent)
  const soldSquaresFromMeasure = job.sold_squares_from_measure === true

  // Use proposal-enriched measure + waste whenever present, even when the visible total comes from
  // `project.sold_roof_squares` (enriched sold_squares can be unset while line-item inference fills measure/waste).
  const boardEquation =
    roofSoldSquaresTotal != null
      ? computeRoofSquaresEquation({
          totalSquares: roofSoldSquaresTotal,
          measuredSquares,
          wastePercent: soldWastePercent,
        })
      : null

  const showBoardNoWasteFlag =
    job.job_type === 'roofing' &&
    roofSoldSquaresTotal != null &&
    soldWastePercent == null &&
    (enrichedTotal != null || measuredSquares != null)

  // The chip follows the step: switch off, or a job that sold nothing needing an order, shows no "Materials needed" (OpsClient passes both in materialsOn).
  const needsMaterials = materialsOn && job.materials_status === 'not_ordered'
  // Scheduled but nobody is going: installs go to subcontractors now, not crews.
  const needsAssignee = job.scheduled_date && !job.assigned_crew && !job.assigned_sub
  const isPastDue = isJobPastDue(job)

  return (
    <div
      data-job-id={job.id}
      className="bg-white rounded-lg border shadow-sm p-3.5 hover:shadow-md cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_200px]"
      onClick={() => onNavigateToJob(job.id)}
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5">
          {priority.icon && <span className="text-sm">{priority.icon}</span>}
          <span className="text-xs font-mono text-gray-600">{job.job_number}</span>
        </div>
        <span
          className={`text-xs px-2 py-0.5 rounded-full ${
            job.job_type === 'roofing'
              ? 'bg-blue-100 text-blue-700'
              : job.job_type === 'siding'
                ? 'bg-green-100 text-green-700'
                : job.job_type === 'windows'
                  ? 'bg-purple-100 text-purple-700'
                  : 'bg-gray-100 text-gray-700'
          }`}
        >
          {job.job_type}
        </span>
      </div>

      <div className="mb-2.5">
        {job.customer?.name && <div className="font-semibold text-gray-900 truncate">{job.customer.name}</div>}
        <div className="text-xs text-gray-700 truncate">{job.address_text}</div>
      </div>

      {job.catch_up && <JobCatchUpLine catchUp={job.catch_up} className="mb-2.5" />}

      {boardEquation != null && (
        <div className="mb-2.5 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-2">
          <div className="text-[11px] font-medium uppercase tracking-wide text-sky-700">{rw('Sold roof squares', 'Sold quantity')}</div>
          <p className="text-sm text-sky-900 leading-snug tabular-nums mt-0.5">
            <span className="text-[11px] font-normal text-sky-700">Measure </span>
            <span className="font-semibold">{formatSqPart(boardEquation.measure)}</span>
            <span className="text-[11px] font-normal text-sky-700"> sq + </span>
            {soldWastePercent != null ? (
              <>
                <span className="font-semibold tabular-nums">{soldWastePercent.toFixed(1)}</span>
                <span className="text-[11px] font-normal text-sky-700">% waste </span>
              </>
            ) : (
              <span className="text-[11px] font-normal text-sky-700">waste </span>
            )}
            <span className="font-semibold">{formatSqPart(boardEquation.waste)}</span>
            <span className="text-[11px] font-normal text-sky-700"> sq = </span>
            <span className="font-semibold">{boardEquation.total.toFixed(1)}</span>
            <span className="text-[11px] font-normal text-sky-700"> sq</span>
          </p>
          {showBoardNoWasteFlag && (
            <div className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-[10px] font-medium text-amber-950">
              No waste % on file — confirm before materials.
            </div>
          )}
          {soldSquaresFromMeasure && (
            <div className="text-[10px] text-sky-700 mt-1">{rw('Sold total from roof measure', 'Sold total from measurement')}</div>
          )}
          {!soldSquaresFromMeasure && enrichedTotal == null && projectLegacyTotal != null && (
            <div className="text-[10px] text-sky-700 mt-1">From project record</div>
          )}
        </div>
      )}

      {payChip && (
        <div className="mb-2.5">
          <span className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${payChip.className}`}>{payChip.label}</span>
        </div>
      )}

      {(needsMaterials || needsAssignee || isPastDue) && (
        <div className="flex flex-wrap gap-1 mb-2.5">
          {isPastDue && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-orange-50 text-orange-700 font-medium">Overdue</span>
          )}
          {needsMaterials && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-50 text-red-600 font-medium">Materials needed</span>
          )}
          {needsAssignee && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-yellow-50 text-yellow-700 font-medium">No sub</span>
          )}
        </div>
      )}

      {(handoffPreview || hasOpsSnapshot) && (
        <div className="mb-2.5 rounded-md border border-brand-100 bg-brand-50/80 px-2.5 py-2">
          {handoffPreview && <p className="text-xs text-gray-700 line-clamp-2 leading-snug">{handoffPreview}</p>}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenSnapshot(job)
            }}
            className={`inline-flex min-h-[44px] items-center text-xs font-medium text-brand-800 hover:text-brand-900 underline ${handoffPreview ? 'mt-1 flex w-fit' : ''}`}
          >
            Operations snapshot
          </button>
        </div>
      )}

      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {job.assigned_crew && (
            <span
              className="text-xs px-2 py-0.5 rounded-full truncate max-w-[120px]"
              style={{ backgroundColor: `${job.assigned_crew.color}20`, color: job.assigned_crew.color }}
            >
              {job.assigned_crew.name}
            </span>
          )}
          {job.assigned_sub && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 truncate max-w-[120px]">
              {t(orgProfile, 'subLabel')}: {job.assigned_sub.company_name}
            </span>
          )}
          {!job.assigned_crew && !job.assigned_sub && <span className="text-xs text-gray-700">Not assigned</span>}
        </div>
        {job.sale_amount && (
          <span className="text-xs font-semibold text-gray-700 shrink-0 ml-2">${job.sale_amount.toLocaleString()}</span>
        )}
      </div>

      {job.scheduled_date && (
        <div className={`text-xs font-medium mb-2.5 ${isPastDue ? 'text-orange-600' : 'text-brand-700'}`}>
          📅{' '}
          {new Date(job.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            timeZone: 'America/New_York',
          })}
          {isPastDue && ' · overdue'}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 pt-3 border-t" onClick={(e) => e.stopPropagation()}>
        {materialsOn && job.status === 'sold' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onStartMaterials(job.id)
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-amber-50 text-amber-700 rounded-lg font-medium hover:bg-amber-100 border border-amber-200"
          >
            Start Materials
          </button>
        )}
        {materialsOn && needsMaterials && job.status === 'materials' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onMarkOrdered(job.id)
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-red-50 text-red-700 rounded-lg font-medium hover:bg-red-100 border border-red-200"
          >
            Mark Ordered
          </button>
        )}
        {job.status === 'on_hold' ? (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onJobStatus(job.id, resumeStatusForJob(job))
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-orange-50 text-orange-800 rounded-lg font-medium hover:bg-orange-100 border border-orange-200"
          >
            Resume → {JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}
          </button>
        ) : (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onSchedule(job)
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-brand-50 text-brand-800 rounded-lg font-medium hover:bg-brand-100 border border-brand-200"
          >
            {job.scheduled_date ? 'Crews' : 'Schedule'}
          </button>
        )}
        {job.status === 'scheduled' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onJobStatus(job.id, 'in_progress')
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-green-50 text-green-700 rounded-lg font-medium hover:bg-green-100 border border-green-200"
          >
            Start Job
          </button>
        )}
        {job.status === 'in_progress' && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onJobStatus(job.id, 'complete')
            }}
            className="flex-1 min-h-[44px] text-xs py-2 px-2 bg-green-50 text-green-700 rounded-lg font-medium hover:bg-green-100 border border-green-200"
          >
            Mark Complete
          </button>
        )}
      </div>

      {canShowCompletionCertificateBoardLink(job.status) && (
        <div className="mt-2 pt-2 border-t border-gray-100" onClick={(e) => e.stopPropagation()}>
          <Link
            href={opsJobCompletionCertificateHref(job.id)}
            prefetch={false}
            className="flex min-h-[44px] w-full items-center justify-center text-center text-xs font-medium text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg py-2 px-2"
          >
            Completion certificate — email customer
          </Link>
        </div>
      )}
    </div>
  )
}

export const OpsBoardJobCard = memo(OpsBoardJobCardInner)
