'use client'

import { MapPin, StickyNote } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { boardColumnStatuses, JOB_STATUS_CONFIG, type JobStatus } from '@/lib/job-status'
import { JOB_SECTION_BASE, JOB_SECTION_TITLES, type JobNext, type JobTab } from '@/lib/job-tabs'

/** The job page is one scroll. A section header: its title, one line about it while closed, a dot + word when it needs somebody. */
export function JobSectionHeader({
  tab,
  open,
  summary,
  needsAttention,
  onToggle,
  joined = false,
}: {
  tab: Exclude<JobTab, 'notes'>
  open: boolean
  summary: string | null
  needsAttention: boolean
  onToggle: (tab: JobTab) => void
  /** The open section's first card continues this header as one card. */
  joined?: boolean
}) {
  return (
    <div id={`job-section-${tab}`} style={{ order: JOB_SECTION_BASE[tab] }} className="scroll-mt-20">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(tab)}
        className={`flex min-h-[44px] w-full items-center gap-3 border bg-white px-4 py-2 text-left shadow-sm ${open && joined ? 'rounded-t-xl border-b-0' : 'rounded-ui'}`}
      >
        <span className="text-lg font-semibold text-[#2c2c2a]">{JOB_SECTION_TITLES[tab]}</span>
        {needsAttention ? <Badge tone="warning" className="font-semibold">Needs you</Badge> : null}
        {!open && summary ? <span className="min-w-0 flex-1 truncate text-base text-[#2c2c2a]">{summary}</span> : <span className="flex-1" />}
        <span aria-hidden="true" className="text-lg text-[#2c2c2a]">{open ? '−' : '+'}</span>
      </button>
    </div>
  )
}

/**
 * The ONE stage control and the ONE next step, inside the job's header card. The stages are the board's statuses (same words,
 * same order); a builder's lot passes its own lot stages. `action` is the next step's button.
 */
export function JobProgressNext({
  status,
  materialsStep,
  stages,
  next,
  action,
  onNotes,
}: {
  /** The status the strip stands at (a paused job: where it paused). */
  status: string
  materialsStep: boolean
  /** Lot jobs: the lot stage names and which one this job is in. Left out = the board's statuses. */
  stages?: { labels: readonly string[]; index: number } | null
  next: JobNext
  action?: React.ReactNode
  /** Between a phone and a wide desktop there is no bottom bar and no side panel: Notes opens from here. */
  onNotes?: () => void
}) {
  const steps = [...boardColumnStatuses(materialsStep), 'collected'] as JobStatus[]
  const raw = steps.indexOf(status as JobStatus)
  // A job marked materials while that step is off waits in Sold, like on the board.
  const labels = stages?.labels ?? steps.map((s) => JOB_STATUS_CONFIG[s]?.label ?? s)
  const at = stages ? stages.index : raw >= 0 ? raw : status === 'materials' ? 0 : -1
  return (
    <div className="flex flex-col gap-4">
      {at >= 0 ? (
        <div data-testid="job-progress">
          <ol className="flex gap-1.5" aria-label="Job progress">
            {labels.map((label, i) => (
              <li key={label} aria-current={i === at ? 'step' : undefined} className="min-w-0 flex-1">
                <span aria-hidden="true" className={`block h-2 rounded-full ${i < at ? 'bg-green-700' : i === at ? 'bg-brand-700' : 'bg-surface-line'}`} />
                <span className={`mt-1.5 hidden truncate text-center text-ui-sm sm:block ${i === at ? 'font-semibold text-ink' : i < at ? 'text-ink' : 'text-ink-muted'}`}>
                  {label}
                </span>
                <span className="sr-only sm:hidden">{label}</span>
                {i < at ? <span className="sr-only"> (done)</span> : i === at ? <span className="sr-only"> (now)</span> : null}
              </li>
            ))}
          </ol>
          <p className="mt-1.5 text-ui-sm font-medium text-ink sm:hidden" aria-hidden="true">
            Step {at + 1} of {labels.length}: {labels[at]}
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" data-testid="job-next">
        <p className="min-w-0 flex-1 basis-56 text-ui-base text-ink">
          <span className="mr-1.5 font-semibold">Next:</span>
          {next.text}
        </p>
        {action}
        {onNotes ? (
          <Button type="button" variant="secondary" onClick={onNotes} className="hidden md:inline-flex lg:hidden">
            Notes
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** Phone only: call, text, the map, the next step and Notes stay in reach at the bottom (above the app's own bottom bar). */
export function JobPhoneBar({
  contact,
  mapHref,
  action,
  onNotes,
}: {
  /** The logging Call / Text buttons (`ContactActions`). */
  contact?: React.ReactNode
  mapHref: string | null
  action?: React.ReactNode
  onNotes: () => void
}) {
  return (
    <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-2 border-t border-surface-line bg-surface p-2 md:hidden" data-testid="job-phone-bar">
      {contact}
      {mapHref ? (
        <a href={mapHref} target="_blank" rel="noopener noreferrer" aria-label="Map" className={buttonVariants({ variant: 'secondary', size: 'icon' })}>
          <MapPin aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
        </a>
      ) : null}
      <div className="flex min-w-0 flex-1 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:whitespace-normal [&>*]:px-2 [&>*]:leading-tight">{action}</div>
      <Button type="button" variant="secondary" size="icon" aria-label="Notes" onClick={onNotes}>
        <StickyNote aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
      </Button>
    </div>
  )
}
