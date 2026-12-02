'use client'

import { Badge } from '@/components/ui/badge'
import { boardColumnStatuses, JOB_STATUS_CONFIG, type JobStatus } from '@/lib/job-status'
import { JOB_SECTION_BASE, JOB_SECTION_TITLES, type JobNext, type JobTab } from '@/lib/job-tabs'

/** The job page is one scroll. A section header: its title, one line about it while closed, a dot + word when it needs somebody. */
export function JobSectionHeader({
  tab,
  open,
  summary,
  needsAttention,
  onToggle,
}: {
  tab: Exclude<JobTab, 'notes'>
  open: boolean
  summary: string | null
  needsAttention: boolean
  onToggle: (tab: JobTab) => void
}) {
  return (
    <div id={`job-section-${tab}`} style={{ order: JOB_SECTION_BASE[tab] }} className="scroll-mt-20">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(tab)}
        className="flex min-h-[44px] w-full items-center gap-3 rounded-ui border bg-white px-4 py-2 text-left shadow-sm"
      >
        <span className="text-lg font-semibold text-[#2c2c2a]">{JOB_SECTION_TITLES[tab]}</span>
        {needsAttention ? <Badge tone="warning" className="font-semibold">Needs you</Badge> : null}
        {!open && summary ? <span className="min-w-0 flex-1 truncate text-base text-[#2c2c2a]">{summary}</span> : <span className="flex-1" />}
        <span aria-hidden="true" className="text-lg text-[#2c2c2a]">{open ? '−' : '+'}</span>
      </button>
    </div>
  )
}

/** Progress bar (where the job is) and the one NEXT box under the header. */
export function JobProgressNext({
  status,
  materialsStep,
  next,
  onNext,
  onNotes,
}: {
  status: string
  materialsStep: boolean
  next: JobNext
  onNext: (tab: JobTab) => void
  /** Between a phone and a wide desktop there is no bottom bar and no side panel: Notes opens from here. */
  onNotes?: () => void
}) {
  const steps = [...boardColumnStatuses(materialsStep), 'collected'] as JobStatus[]
  const raw = steps.indexOf(status as JobStatus)
  // A job marked materials while that step is off waits in Sold, like on the board.
  const at = raw >= 0 ? raw : status === 'materials' ? 0 : -1
  return (
    <div className="mb-4 space-y-3" data-testid="job-progress">
      {at >= 0 ? (
        <ol className="flex gap-1" aria-label="Job progress">
          {steps.map((s, i) => (
            <li
              key={s}
              aria-current={i === at ? 'step' : undefined}
              className={`min-w-0 flex-1 rounded-ui border px-1 py-1.5 text-center text-sm leading-tight ${
                i < at
                  ? 'border-brand-700 bg-brand-700 text-white'
                  : i === at
                    ? 'border-brand-800 bg-white font-semibold text-[#2c2c2a] ring-2 ring-brand-700'
                    : 'border-gray-400 bg-white text-[#2c2c2a]'
              }`}
            >
              <span className="block truncate">{JOB_STATUS_CONFIG[s]?.label ?? s}</span>
              {i < at ? <span className="sr-only"> (done)</span> : i === at ? <span className="sr-only"> (now)</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 rounded-ui border-2 border-brand-700 bg-white p-3 shadow-sm" data-testid="job-next">
        <p className="min-w-0 flex-1 basis-56 text-base text-[#2c2c2a]">
          <span className="mr-2 font-bold uppercase tracking-wide">Next:</span>
          {next.text}
        </p>
        {next.tab ? (
          <button
            type="button"
            onClick={() => onNext(next.tab as JobTab)}
            className="inline-flex min-h-[44px] items-center rounded-ui bg-brand-700 px-4 text-base font-semibold text-white hover:bg-brand-800"
          >
            Open
          </button>
        ) : null}
        {onNotes ? (
          <button type="button" onClick={onNotes} className="hidden min-h-[44px] items-center rounded-ui border border-gray-400 bg-white px-4 text-base font-semibold text-[#2c2c2a] md:inline-flex lg:hidden">
            Notes
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** Phone only: Notes and the main action stay in reach at the bottom (above the app's own bottom bar). */
export function JobPhoneBar({ next, onNext, onNotes }: { next: JobNext; onNext: (tab: JobTab) => void; onNotes: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex gap-2 border-t bg-white p-2 md:hidden" data-testid="job-phone-bar">
      <button type="button" onClick={onNotes} className="min-h-[44px] flex-1 rounded-ui border border-gray-400 bg-white px-3 text-base font-semibold text-[#2c2c2a]">
        Notes
      </button>
      {next.tab ? (
        <button type="button" onClick={() => onNext(next.tab as JobTab)} className="min-h-[44px] flex-[2] truncate rounded-ui bg-brand-700 px-3 text-base font-semibold text-white">
          {next.text}
        </button>
      ) : null}
    </div>
  )
}
